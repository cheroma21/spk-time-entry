// Sparkhound Time: weekly timesheet UI (vanilla JS, no build step).
const $ = (sel) => document.querySelector(sel);
const PALETTE = ['#81BE41', '#156b5e', '#6AC5D6', '#003830', '#B8D37E'];

const state = {
  me: null,          // { agent, canProxy, haloMode, authMode }
  targetId: null,    // agent whose timesheet is shown
  weekStart: null,
  dates: [],
  sheet: null,
  projects: [],
  saving: false,
  saveQueued: false,
  saveTimer: null,
};

// ---------- helpers ----------
async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) { location.href = '/login'; throw new Error('Signed out'); }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

/** "8" "1:30" "1.5" "90m" "1h 15m" -> hours (number), '' -> 0, invalid -> null */
export function parseDuration(input) {
  const s = String(input || '').trim().toLowerCase();
  if (!s) return 0;
  let mins = null;
  let m;
  if ((m = s.match(/^(\d{1,2}):(\d{1,2})$/))) mins = Number(m[1]) * 60 + Number(m[2]);
  else if ((m = s.match(/^(\d*\.?\d+)$/))) mins = Number(m[1]) * 60;
  else if ((m = s.match(/^(?:(\d*\.?\d+)\s*h(?:rs?|ours?)?)?\s*(?:(\d+)\s*m(?:in(?:s|utes?)?)?)?$/)) && (m[1] || m[2])) {
    mins = Number(m[1] || 0) * 60 + Number(m[2] || 0);
  }
  if (mins === null || !Number.isFinite(mins) || mins < 0 || mins > 24 * 60) return null;
  return Math.round(Math.round(mins) / 60 * 100) / 100;
}

export function formatDuration(h, { blank = true } = {}) {
  if (!h && blank) return '';
  const mins = Math.round((h || 0) * 60);
  return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (iso, opts) => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, opts);
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const todayIso = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now());
const initials = (n) => n.split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();

function toast(msg, type = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast ' + type;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, type === 'error' ? 6000 : 3000);
}

function confirmDialog(title, html, okLabel = 'OK') {
  const d = $('#confirmDialog');
  $('#confirmTitle').textContent = title;
  $('#confirmBody').innerHTML = html;
  $('#confirmOk').textContent = okLabel;
  d.showModal();
  return new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue === 'ok'), { once: true }));
}

const projectById = (id) => state.projects.find((p) => p.id === id);
const projectColor = (id) => PALETTE[Math.max(0, state.projects.findIndex((p) => p.id === id)) % PALETTE.length];
const sheetLocked = () => state.sheet.status === 'submitted';
const isSynced = (cell) => !!(cell && cell.haloActionId);
const rowHasSynced = (row) => Object.values(row.cells).some(isSynced);

// ---------- loading ----------
async function init() {
  state.me = await api('/me');
  const { person } = state.me;
  state.targetId = person.id;
  $('#userAvatar').textContent = initials(person.name);
  $('#userName').textContent = person.name;
  $('#userEmail').textContent = person.type === 'contractor' ? `${person.email} · Contractor` : person.email;
  if (state.me.haloMode === 'mock') {
    $('#modeBadge').hidden = false;
    $('#modeBadge').textContent = 'Halo: mock';
    $('#outboxNav').hidden = false;
  }
  if (state.me.canProxy) {
    const people = await api('/people');
    const sel = $('#teammateSelect');
    sel.innerHTML = people.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}${p.type === 'contractor' ? ' (contractor)' : ''}${p.isMe ? ' (me)' : ''}</option>`).join('');
    sel.value = person.id;
    $('#teammateWrap').hidden = false;
  }
  // Always open on the current week.
  await loadWeek(todayIso());
  route();
}

async function loadWeek(dateIso) {
  await flushSave();
  const data = await api(`/timesheets?personId=${encodeURIComponent(state.targetId)}&week=${dateIso}`);
  state.sheet = data.sheet;
  state.dates = data.dates;
  state.weekStart = data.sheet.weekStart;
  state.projects = data.projects;
  // Clockify starts a fresh week with one empty row ready to fill.
  if (!state.sheet.rows.length && !sheetLocked()) state.sheet.rows.push(newRow());
  render();
}

const newRow = (projectId = null, taskId = null) => ({ id: uuid(), projectId, taskId, cells: {} });

// ---------- saving ----------
function queueSave() {
  setSaveState('Saving…');
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(saveNow, 600);
}

async function saveNow() {
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  if (state.saving) { state.saveQueued = true; return state.savePromise; }
  state.saving = true;
  const { targetId, weekStart } = state;
  state.savePromise = (async () => {
    try {
      const res = await api('/timesheets', { method: 'PUT', body: { personId: targetId, weekStart, rows: state.sheet.rows } });
      if (state.weekStart === weekStart && state.targetId === targetId) {
        state.sheet.updatedAt = res.sheet.updatedAt;
        state.sheet.status = res.sheet.status;
      }
      setSaveState('All changes saved');
    } catch (e) {
      setSaveState('Not saved: ' + e.message, true);
      toast(e.message, 'error');
    } finally {
      state.saving = false;
    }
    if (state.saveQueued) { state.saveQueued = false; await saveNow(); }
  })();
  return state.savePromise;
}

async function flushSave() {
  if (state.saveTimer) await saveNow();
  else if (state.saving) await state.savePromise;
}

function setSaveState(text, err = false) {
  const el = $('#saveState');
  el.textContent = text;
  el.classList.toggle('err', err);
}

// ---------- rendering ----------
function render() {
  renderToolbar();
  renderHead();
  renderBody();
  renderTotals();
  renderBanners();
}

function renderToolbar() {
  const [s, e] = [state.dates[0], state.dates[6]];
  const thisWeek = state.dates.includes(todayIso());
  const lastWeek = state.dates.includes(addDays(todayIso(), -7));
  const range = `${fmtDate(s, { month: 'short', day: 'numeric' })} – ${fmtDate(e, { month: 'short', day: 'numeric', year: 'numeric' })}`;
  $('#weekLabel').textContent = thisWeek ? `This week · ${range}` : lastWeek ? `Last week · ${range}` : range;
  $('#weekInput').value = state.weekStart;

  const locked = sheetLocked();
  $('#addRow').disabled = locked;
  $('#copyLastWeek').disabled = locked;
  const submit = $('#submitBtn');
  submit.disabled = locked;
  submit.textContent = state.sheet.status === 'error' ? 'Retry submit' : locked ? 'Submitted' : 'Submit for approval';
  setSaveState(state.sheet.updatedAt ? `Last saved ${new Date(state.sheet.updatedAt).toLocaleString()}` : '');
}

function renderHead() {
  const today = todayIso();
  $('#sheetHead').innerHTML = `<tr>
    <th class="project-col">Projects</th>
    ${state.dates.map((d) => `<th class="day-col ${d === today ? 'today' : ''}"><span class="dow">${fmtDate(d, { weekday: 'short' })}</span>${fmtDate(d, { month: 'short', day: 'numeric' })}</th>`).join('')}
    <th class="total-col">Total</th><th class="del-col"></th></tr>`;
}

function renderBody() {
  const body = $('#sheetBody');
  const rows = state.sheet.rows;
  if (!rows.length) {
    body.innerHTML = `<tr class="empty-row"><td colspan="${state.dates.length + 3}">No time entered for this week.</td></tr>`;
    return;
  }
  if (!state.projects.length && !sheetLocked()) {
    body.innerHTML = `<tr class="empty-row"><td colspan="${state.dates.length + 3}">No open Halo project tasks are assigned to this person, so there is nothing to log time against.</td></tr>`;
    return;
  }
  body.innerHTML = rows.map((row) => rowHtml(row)).join('');
}

function rowHtml(row) {
  const locked = sheetLocked();
  const project = projectById(row.projectId);
  const task = project && project.tasks.find((t) => t.id === row.taskId);
  const projectLocked = locked || rowHasSynced(row);
  let label;
  if (row.projectId && project) {
    label = `<span class="dot" style="background:${projectColor(project.id)}"></span>
      <span class="ptext"><span class="pname">${esc(project.name)}${task ? `<span class="task"> · ${esc(task.name)}</span>` : ''}</span>
      <span class="pclient">${esc(project.client)}</span></span>`;
  } else if (row.projectId) {
    label = `<span class="dot" style="background:#999"></span><span class="ptext"><span class="pname">Halo #${row.taskId || row.projectId}</span><span class="pclient">No longer assigned</span></span>`;
  } else {
    label = '<span>Select task</span>';
  }
  const cells = state.dates.map((d, i) => {
    const c = row.cells[d];
    const cl = locked || isSynced(c);
    const err = c && c.syncError;
    const title = err ? `Halo error: ${c.syncError}` : isSynced(c) ? `In Halo (action #${c.haloActionId})` : '';
    return `<td class="day-col"><div class="cell ${i >= 5 ? 'weekend' : ''} ${err ? 'error' : ''}" title="${esc(title)}">
      <input data-row="${row.id}" data-date="${d}" value="${formatDuration(c && c.hours)}" ${cl ? 'disabled' : ''} inputmode="decimal" aria-label="Hours ${d}">
      <button class="note-btn ${c && c.note ? 'has-note' : ''}" data-note-row="${row.id}" data-date="${d}" title="${c && c.note ? esc(c.note) : 'Add note'}" aria-label="Note for ${d}">✎</button>
      ${isSynced(c) ? '<span class="sync-mark">✓</span>' : err ? '<span class="sync-mark">!</span>' : ''}
    </div></td>`;
  }).join('');
  return `<tr data-row-id="${row.id}">
    <td class="project-col"><button class="project-btn ${row.projectId ? '' : 'empty'}" data-pick="${row.id}" ${projectLocked ? 'disabled' : ''}>${label}</button></td>
    ${cells}
    <td class="total-col" data-row-total="${row.id}"></td>
    <td class="del-col">${projectLocked ? '' : `<button class="del-btn" data-del="${row.id}" title="Remove row" aria-label="Remove row">×</button>`}</td>
  </tr>`;
}

function renderTotals() {
  const dayTotals = Object.fromEntries(state.dates.map((d) => [d, 0]));
  for (const row of state.sheet.rows) {
    let rt = 0;
    for (const d of state.dates) { const h = (row.cells[d] && row.cells[d].hours) || 0; rt += h; dayTotals[d] += h; }
    const el = document.querySelector(`[data-row-total="${row.id}"]`);
    if (el) el.textContent = formatDuration(rt, { blank: false });
  }
  const grand = Object.values(dayTotals).reduce((a, b) => a + b, 0);
  $('#sheetFoot').innerHTML = `<tr><td class="project-col">Total</td>
    ${state.dates.map((d) => `<td>${formatDuration(dayTotals[d], { blank: false })}</td>`).join('')}
    <td class="grand">${formatDuration(grand, { blank: false })}</td><td></td></tr>`;
}

function renderBanners() {
  const proxy = $('#proxyBanner');
  const target = state.targetId !== state.me.person.id;
  proxy.hidden = !target;
  if (target) {
    const name = $('#teammateSelect').selectedOptions[0]?.textContent || 'this teammate';
    proxy.innerHTML = `You are entering time <strong>on behalf of ${esc(name)}</strong>. Entries are recorded against their Halo agent and noted as entered by you.`;
  }
  const b = $('#statusBanner');
  const s = state.sheet;
  if (s.status === 'submitted') {
    b.className = 'banner ok';
    b.innerHTML = `Submitted for approval ${s.submittedAt ? 'on ' + esc(new Date(s.submittedAt).toLocaleString()) : ''}${s.submittedBy ? ' by ' + esc(s.submittedBy.name) : ''}. Entries have been sent to Halo and this week is read-only.`;
    b.hidden = false;
  } else if (s.status === 'error') {
    const failed = s.rows.flatMap((r) => Object.values(r.cells)).filter((c) => c.syncError).length;
    b.className = 'banner error';
    b.innerHTML = `${failed} entr${failed === 1 ? 'y' : 'ies'} could not be sent to Halo (marked in red). Entries with ✓ are already in Halo. Fix the red entries and click <strong>Retry submit</strong>.`;
    b.hidden = false;
  } else {
    b.hidden = true;
  }
}

// ---------- cell editing ----------
function setCell(row, date, hours, note) {
  const prev = row.cells[date] || {};
  const n = note === undefined ? prev.note || '' : note;
  if (!hours && !n) delete row.cells[date];
  else row.cells[date] = { hours: hours || 0, note: n };
}

$('#sheetBody').addEventListener('change', (e) => {
  const input = e.target.closest('input[data-row]');
  if (!input) return;
  const row = state.sheet.rows.find((r) => r.id === input.dataset.row);
  const hours = parseDuration(input.value);
  if (hours === null) {
    toast(`"${input.value}" isn't a valid duration. Try 1:30, 1.5 or 90m.`, 'error');
    input.value = formatDuration(row.cells[input.dataset.date]?.hours);
    return;
  }
  const date = input.dataset.date;
  const prev = row.cells[date];
  if (hours > 0 && !row.taskId) {
    toast('Choose a task for this row first.', 'error');
    input.value = formatDuration(prev?.hours);
    return;
  }
  // First time entered on this day: collect the required note before saving anything.
  if (hours > 0 && !(prev && prev.note)) {
    input.value = formatDuration(hours);
    openNote(input, row.id, date, { hours, isNew: true });
    return;
  }
  setCell(row, date, hours);
  if (prev?.syncError) renderBody();
  else input.value = formatDuration(hours);
  renderTotals();
  queueSave();
});

// Enter moves down, like a spreadsheet.
$('#sheetBody').addEventListener('keydown', (e) => {
  const input = e.target.closest('input[data-row]');
  if (!input || e.key !== 'Enter') return;
  e.preventDefault();
  input.dispatchEvent(new Event('change', { bubbles: true }));
  if (!$('#notePopover').hidden) return;
  const inputs = [...document.querySelectorAll(`input[data-date="${input.dataset.date}"]:not(:disabled)`)];
  const next = inputs[inputs.indexOf(input) + 1];
  if (next) next.focus();
});

$('#sheetBody').addEventListener('focusin', (e) => { if (e.target.matches('input[data-row]')) e.target.select(); });

$('#sheetBody').addEventListener('click', async (e) => {
  const pick = e.target.closest('[data-pick]');
  if (pick) return openPicker(pick, pick.dataset.pick);
  const note = e.target.closest('[data-note-row]');
  if (note) return openNote(note, note.dataset.noteRow, note.dataset.date);
  const del = e.target.closest('[data-del]');
  if (del) {
    const row = state.sheet.rows.find((r) => r.id === del.dataset.del);
    const hasTime = Object.keys(row.cells).length > 0;
    if (hasTime && !(await confirmDialog('Remove row?', 'This removes the row and all time entered on it for this week.', 'Remove'))) return;
    state.sheet.rows = state.sheet.rows.filter((r) => r !== row);
    renderBody(); renderTotals(); queueSave();
  }
});

// ---------- project picker ----------
let pickerRowId = null;

function openPicker(anchor, rowId) {
  closePopovers();
  pickerRowId = rowId;
  const pop = $('#projectPicker');
  const r = anchor.getBoundingClientRect();
  pop.style.left = `${r.left + window.scrollX}px`;
  pop.style.top = `${r.bottom + window.scrollY + 4}px`;
  pop.hidden = false;
  $('#projectSearch').value = '';
  renderPickerList('');
  $('#projectSearch').focus();
}

function renderPickerList(q) {
  const query = q.trim().toLowerCase();
  const used = new Set(state.sheet.rows.filter((r) => r.id !== pickerRowId && r.taskId).map((r) => r.taskId));
  const groups = new Map();
  for (const p of state.projects) {
    const pMatch = !query || p.name.toLowerCase().includes(query) || p.client.toLowerCase().includes(query);
    const tasks = p.tasks.filter((t) => pMatch || t.name.toLowerCase().includes(query));
    if (!pMatch && !tasks.length) continue;
    if (!groups.has(p.client)) groups.set(p.client, []);
    groups.get(p.client).push({ p, tasks });
  }
  if (!groups.size) {
    $('#projectList').innerHTML = `<div class="picker-empty">${state.projects.length ? 'No matching projects.' : 'No Halo project tasks are assigned to this person.'}</div>`;
    return;
  }
  let html = '';
  for (const [client, items] of groups) {
    html += `<div class="picker-client">${esc(client)}</div>`;
    for (const { p, tasks } of items) {
      html += `<div class="picker-project"><span class="dot" style="background:${projectColor(p.id)}"></span>${esc(p.name)}</div>`;
      for (const t of tasks) {
        html += `<button class="picker-item task" data-p="${p.id}" data-t="${t.id}" ${used.has(t.id) ? 'disabled' : ''}>${esc(t.name)}<span class="tid">#${t.id}</span></button>`;
      }
    }
  }
  $('#projectList').innerHTML = html;
}

$('#projectSearch').addEventListener('input', (e) => renderPickerList(e.target.value));
$('#projectSearch').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePopovers();
  if (e.key === 'Enter') { const first = $('#projectList .picker-item:not(:disabled)'); if (first) first.click(); }
});
$('#projectList').addEventListener('click', (e) => {
  const item = e.target.closest('.picker-item');
  if (!item || item.disabled) return;
  const row = state.sheet.rows.find((r) => r.id === pickerRowId);
  row.projectId = Number(item.dataset.p);
  row.taskId = Number(item.dataset.t);
  closePopovers();
  renderBody(); renderTotals(); queueSave();
  const firstInput = document.querySelector(`input[data-row="${row.id}"]:not(:disabled)`);
  if (firstInput) firstInput.focus();
});

// ---------- note popover ----------
let noteTarget = null;

function openNote(anchor, rowId, date, { hours, isNew = false } = {}) {
  closePopovers();
  const row = state.sheet.rows.find((r) => r.id === rowId);
  const cell = row.cells[date] || {};
  if (!row.taskId && !isSynced(cell)) { toast('Choose a task for this row first.', 'error'); return; }
  const project = projectById(row.projectId);
  const task = project && project.tasks.find((t) => t.id === row.taskId);
  const locked = sheetLocked() || isSynced(cell);
  noteTarget = { row, date, isNew, input: anchor.matches('input') ? anchor : null };
  $('#noteTitle').textContent = fmtDate(date, { weekday: 'long', month: 'short', day: 'numeric' });
  $('#noteSub').textContent = project ? `${project.name}${task ? ' · ' + task.name : ''}` : 'No project selected';
  $('#noteHours').value = formatDuration(hours ?? cell.hours);
  $('#noteError').hidden = true;
  $('#noteText').value = cell.note || '';
  $('#noteHours').disabled = locked;
  $('#noteText').disabled = locked;
  $('#noteSave').hidden = locked;
  $('#noteSave').textContent = isNew ? 'Add time' : 'Save';
  $('#noteCancel').textContent = locked ? 'Close' : 'Cancel';
  const sync = $('#noteSync');
  sync.className = 'note-sync ' + (cell.syncError ? 'err' : isSynced(cell) ? 'ok' : '');
  sync.textContent = cell.syncError ? `Halo error: ${cell.syncError}` : isSynced(cell) ? `Sent to Halo (action #${cell.haloActionId}).` : '';
  const pop = $('#notePopover');
  const r = anchor.getBoundingClientRect();
  pop.hidden = false;
  const left = Math.min(r.left + window.scrollX - 140, window.scrollX + document.documentElement.clientWidth - pop.offsetWidth - 12);
  pop.style.left = `${Math.max(12, left)}px`;
  pop.style.top = `${r.bottom + window.scrollY + 6}px`;
  (locked ? $('#noteCancel') : $('#noteText')).focus();
}

$('#noteSave').addEventListener('click', () => {
  const { row, date } = noteTarget;
  const hours = parseDuration($('#noteHours').value);
  if (hours === null) return toast('Enter a valid duration, e.g. 1:30.', 'error');
  const note = $('#noteText').value.trim();
  if (hours > 0 && !note) {
    $('#noteError').hidden = false;
    $('#noteText').focus();
    return;
  }
  setCell(row, date, hours, note);
  noteTarget = null;
  closePopovers();
  renderBody(); renderTotals(); queueSave();
});
$('#noteCancel').addEventListener('click', closePopovers);
$('#noteText').addEventListener('input', () => { if ($('#noteText').value.trim()) $('#noteError').hidden = true; });
$('#noteText').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#noteSave').click(); if (e.key === 'Escape') closePopovers(); });

function closePopovers() {
  $('#projectPicker').hidden = true;
  // Closing the note box on a brand-new entry without saving discards the hours typed.
  if (noteTarget && noteTarget.isNew && !$('#notePopover').hidden && noteTarget.input) {
    noteTarget.input.value = formatDuration(noteTarget.row.cells[noteTarget.date]?.hours);
  }
  noteTarget = null;
  $('#notePopover').hidden = true;
}

document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('.popover, [data-pick], [data-note-row]')) closePopovers();
  if (!e.target.closest('.user-menu')) $('#userDropdown').hidden = true;
});

// ---------- toolbar actions ----------
$('#addRow').addEventListener('click', () => {
  const row = newRow();
  state.sheet.rows.push(row);
  renderBody(); renderTotals();
  const btn = document.querySelector(`[data-pick="${row.id}"]`);
  if (btn) openPicker(btn, row.id);
});

$('#copyLastWeek').addEventListener('click', async () => {
  const prev = await api(`/timesheets?personId=${encodeURIComponent(state.targetId)}&week=${addDays(state.weekStart, -7)}`);
  const allowed = new Set(state.projects.map((p) => p.id));
  const allowedTasks = new Set(state.projects.flatMap((p) => p.tasks.map((t) => t.id)));
  const rows = prev.sheet.rows.filter((r) => r.taskId && allowed.has(r.projectId) && allowedTasks.has(r.taskId));
  if (!rows.length) return toast('Nothing to copy from last week.');
  const hasTime = state.sheet.rows.some((r) => r.taskId || Object.keys(r.cells).length);
  if (hasTime && !(await confirmDialog('Copy last week?', 'This replaces this week\'s rows with last week\'s tasks, hours and notes. You can edit anything before submitting.', 'Copy'))) return;
  // Each entry moves forward 7 days with its hours and note; Halo sync status is not copied.
  const copyCells = (cells) => Object.fromEntries(Object.entries(cells)
    .filter(([, c]) => c.hours > 0 && String(c.note || '').trim())
    .map(([d, c]) => [addDays(d, 7), { hours: c.hours, note: c.note }]));
  state.sheet.rows = rows.map((r) => ({ id: uuid(), projectId: r.projectId, taskId: r.taskId, cells: copyCells(r.cells) }));
  renderBody(); renderTotals(); queueSave();
  const entries = state.sheet.rows.reduce((n, r) => n + Object.keys(r.cells).length, 0);
  toast(`Copied ${rows.length} task${rows.length === 1 ? '' : 's'} and ${entries} entr${entries === 1 ? 'y' : 'ies'} (with notes) from last week.`);
});

$('#submitBtn').addEventListener('click', async () => {
  await flushSave();
  const s = state.sheet;
  const missing = s.rows.some((r) => !r.taskId && Object.values(r.cells).some((c) => c.hours > 0));
  if (missing) return toast('Every row with time needs a task.', 'error');
  const noNote = s.rows.some((r) => Object.values(r.cells).some((c) => c.hours > 0 && !isSynced(c) && !String(c.note || '').trim()));
  if (noNote) return toast('Every entry needs a note. Click the note icon on the highlighted cells.', 'error');
  const pending = s.rows.filter((r) => r.projectId).map((r) => {
    const hours = Object.values(r.cells).filter((c) => c.hours > 0 && !isSynced(c)).reduce((a, c) => a + c.hours, 0);
    const p = projectById(r.projectId);
    const t = p && p.tasks.find((x) => x.id === r.taskId);
    return { name: p ? `${p.name}${t ? ' · ' + t.name : ''}` : `Halo #${r.projectId}`, hours };
  }).filter((x) => x.hours > 0);
  const total = pending.reduce((a, x) => a + x.hours, 0);
  if (!total && s.status !== 'error') return toast('There is no time to submit.', 'error');
  const who = state.targetId === state.me.person.id ? '' : ` for <strong>${esc($('#teammateSelect').selectedOptions[0].textContent)}</strong>`;
  const ok = await confirmDialog('Submit timesheet for approval?', `
    <p>Submit <strong>${formatDuration(total, { blank: false })}</strong>${who} for the week of ${fmtDate(state.weekStart, { month: 'short', day: 'numeric' })}. Entries are sent to the Halo tasks below. Once submitted, the week can't be edited here.</p>
    <table class="summary-table">${pending.map((x) => `<tr><td>${esc(x.name)}</td><td>${formatDuration(x.hours, { blank: false })}</td></tr>`).join('')}</table>
    ${state.me.haloMode === 'mock' ? '<p class="muted">Mock mode: nothing is sent to Halo. Requests are recorded in the Halo outbox.</p>' : ''}`, 'Submit');
  if (!ok) return;
  const btn = $('#submitBtn');
  btn.disabled = true;
  btn.textContent = 'Submitting…';
  try {
    const res = await api('/timesheets/submit', { method: 'POST', body: { personId: state.targetId, weekStart: state.weekStart } });
    state.sheet = res.sheet;
    render();
    if (res.failed) toast(`${res.pushed} sent, ${res.failed} failed. See the entries marked in red.`, 'error');
    else toast(`Timesheet submitted for approval. ${res.pushed} entr${res.pushed === 1 ? 'y' : 'ies'} sent to Halo.`);
  } catch (e) {
    toast(e.message, 'error');
    renderToolbar();
  }
});

$('#prevWeek').addEventListener('click', () => changeWeek(addDays(state.weekStart, -7)));
$('#nextWeek').addEventListener('click', () => changeWeek(addDays(state.weekStart, 7)));
$('#weekLabel').addEventListener('click', () => { const i = $('#weekInput'); try { i.showPicker(); } catch { i.focus(); } });
$('#weekInput').addEventListener('change', (e) => { if (e.target.value) changeWeek(e.target.value); });

async function changeWeek(dateIso) {
  try {
    await loadWeek(dateIso);
  } catch (e) { toast(e.message, 'error'); }
}

$('#teammateSelect').addEventListener('change', async (e) => {
  await flushSave();
  state.targetId = e.target.value;
  try { await loadWeek(state.weekStart); } catch (err) { toast(err.message, 'error'); }
});

$('#userBtn').addEventListener('click', () => { const d = $('#userDropdown'); d.hidden = !d.hidden; });

window.addEventListener('beforeunload', (e) => { if (state.saveTimer || state.saving) { e.preventDefault(); e.returnValue = ''; } });

// ---------- outbox view ----------
async function loadOutbox() {
  const list = await api('/halo/outbox');
  $('#outboxList').innerHTML = list.length ? list.map((r) => {
    const a = r.body[0] || {};
    return `<details class="outbox-item"><summary><span class="pill ${r.ok ? '' : 'err'}">${r.ok ? '200 OK' : 'REJECTED'}</span>
      <code>${esc(r.method)} ${esc(r.path)}</code><span>ticket #${esc(a.ticket_id)} · ${a.on_behalf_of_name ? `contractor ${esc(a.on_behalf_of_name)} (on behalf of)` : `agent ${esc(a.who_agentid)}`} · ${esc(a.timetaken)}h · ${esc((a.actionarrivaldate || '').slice(0, 10))}</span>
      <span class="muted">${esc(new Date(r.at).toLocaleString())}</span></summary><pre>${esc(JSON.stringify(r.body, null, 2))}</pre></details>`;
  }).join('') : '<p class="hint">Nothing has been sent yet. Submit a timesheet to see the Halo requests here.</p>';
}
$('#refreshOutbox').addEventListener('click', () => loadOutbox().catch((e) => toast(e.message, 'error')));

function route() {
  const view = location.hash === '#outbox' && state.me.haloMode === 'mock' ? 'outbox' : 'timesheet';
  $('#view-timesheet').hidden = view !== 'timesheet';
  $('#view-outbox').hidden = view !== 'outbox';
  document.querySelectorAll('.nav-item').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
  if (view === 'outbox') loadOutbox().catch((e) => toast(e.message, 'error'));
  closePopovers();
}
window.addEventListener('hashchange', route);

init().catch((e) => toast(e.message, 'error'));
