// Timesheet domain logic: weeks, validation, saving and submitting to Halo.
const crypto = require('crypto');

const MAX_HOURS_PER_DAY = 24;

/** Monday (YYYY-MM-DD) of the week containing `dateStr`. */
function weekStartOf(dateStr) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw httpError(400, `Invalid date: ${dateStr}`);
  const dow = (d.getUTCDay() + 6) % 7; // Mon=0
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

function weekDates(weekStart) {
  const d = new Date(`${weekStart}T00:00:00Z`);
  return Array.from({ length: 7 }, (_, i) => {
    const x = new Date(d);
    x.setUTCDate(d.getUTCDate() + i);
    return x.toISOString().slice(0, 10);
  });
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function emptySheet(agentId, weekStart) {
  return { agentId, weekStart, status: 'draft', rows: [], updatedAt: null, updatedBy: null, submittedAt: null, submittedBy: null };
}

const isSynced = (cell) => !!(cell && cell.haloActionId);

/**
 * Validate and apply an edit of `rows` to `sheet`. Cells already pushed to Halo are immutable.
 * `allowedProjects` is the list of projects the editor may log to for this agent.
 */
function applyRows(sheet, incomingRows, allowedProjects) {
  if (sheet.status === 'submitted') throw httpError(409, 'This timesheet has been submitted and is read-only.');
  if (!Array.isArray(incomingRows)) throw httpError(400, 'rows must be an array');

  const dates = new Set(weekDates(sheet.weekStart));
  const projectMap = new Map(allowedProjects.map((p) => [p.id, p]));
  const oldRows = new Map(sheet.rows.map((r) => [r.id, r]));
  const seen = new Set();

  const rows = incomingRows.map((r) => {
    const id = r.id || crypto.randomUUID();
    const old = oldRows.get(id);
    const projectId = r.projectId == null ? null : Number(r.projectId);
    const taskId = r.taskId == null || r.taskId === '' ? null : Number(r.taskId);

    if (projectId !== null) {
      const project = projectMap.get(projectId);
      const lockedToOld = old && old.projectId === projectId && old.taskId === taskId && Object.values(old.cells).some(isSynced);
      if (!project && !lockedToOld) throw httpError(403, `Project ${projectId} is not available for this user.`);
      // Time is only entered against a task (a Halo ticket under the project), never the project itself.
      if (taskId === null) throw httpError(400, 'Choose a task. Time is entered against a project task, not the project as a whole.');
      if (project && !project.tasks.some((t) => t.id === taskId) && !lockedToOld) {
        throw httpError(400, `Task ${taskId} is not one of your assigned tasks on project ${projectId}.`);
      }
      const dupKey = `${projectId}:${taskId}`;
      if (seen.has(dupKey)) throw httpError(400, 'The same project/task appears on more than one row.');
      seen.add(dupKey);
    }

    const cells = {};
    for (const [date, c] of Object.entries(r.cells || {})) {
      if (!dates.has(date)) throw httpError(400, `Date ${date} is outside week ${sheet.weekStart}.`);
      const hours = Math.round(Number(c.hours || 0) * 100) / 100;
      if (!(hours >= 0 && hours <= MAX_HOURS_PER_DAY)) throw httpError(400, `Invalid hours on ${date}.`);
      const note = String(c.note || '').trim().slice(0, 4000);
      if (hours > 0 && !note) throw httpError(400, `A note is required for time entered on ${date}.`);
      if (hours > 0 || note) cells[date] = { hours, note };
    }

    // Preserve synced cells exactly as they were.
    if (old) {
      for (const [date, c] of Object.entries(old.cells)) {
        if (!isSynced(c)) continue;
        const n = cells[date];
        if (projectId !== old.projectId || taskId !== old.taskId || !n || n.hours !== c.hours || n.note !== c.note) {
          throw httpError(409, `Time on ${date} has already been sent to Halo and can't be changed here.`);
        }
        cells[date] = c;
      }
    }
    return { id, projectId, taskId, cells };
  });

  // Rows with synced cells can't be removed.
  for (const old of sheet.rows) {
    if (!rows.some((r) => r.id === old.id) && Object.values(old.cells).some(isSynced)) {
      throw httpError(409, 'A row with time already sent to Halo cannot be removed.');
    }
  }

  const dayTotals = {};
  for (const r of rows) for (const [d, c] of Object.entries(r.cells)) dayTotals[d] = (dayTotals[d] || 0) + c.hours;
  for (const [d, total] of Object.entries(dayTotals)) {
    if (total > MAX_HOURS_PER_DAY) throw httpError(400, `More than ${MAX_HOURS_PER_DAY} hours on ${d}.`);
  }

  sheet.rows = rows;
  return sheet;
}

/**
 * Push every unsynced entry to Halo. Each entry is posted individually so a single failure
 * doesn't block the rest; failures stay editable and can be retried by submitting again.
 */
async function submitSheet(sheet, { halo, actor, agent }) {
  if (sheet.status === 'submitted') throw httpError(409, 'Already submitted.');
  const pending = [];
  for (const row of sheet.rows) {
    for (const [date, cell] of Object.entries(row.cells)) {
      if (cell.hours > 0 && !isSynced(cell)) {
        if (!row.projectId || !row.taskId) throw httpError(400, 'Every row with time needs a task.');
        if (!String(cell.note || '').trim()) throw httpError(400, `A note is required for time entered on ${date}.`);
        pending.push({ row, date, cell });
      }
    }
  }
  const hasSynced = sheet.rows.some((r) => Object.values(r.cells).some(isSynced));
  if (!pending.length && !hasSynced) throw httpError(400, 'There is no time to submit.');

  let failures = 0;
  for (const { row, date, cell } of pending) {
    try {
      cell.haloActionId = await halo.pushTimeEntry({
        ticketId: row.taskId,
        agentId: agent.id,
        agentName: agent.name,
        date,
        hours: cell.hours,
        note: cell.note,
        enteredBy: actor,
      });
      cell.syncedAt = new Date().toISOString();
      delete cell.syncError;
    } catch (err) {
      failures++;
      cell.syncError = err.message;
    }
  }

  sheet.submittedBy = { id: actor.id, name: actor.name };
  sheet.submittedAt = new Date().toISOString();
  sheet.status = failures ? 'error' : 'submitted';
  return { sheet, pushed: pending.length - failures, failed: failures };
}

module.exports = { weekStartOf, weekDates, emptySheet, applyRows, submitSheet, httpError, isSynced };
