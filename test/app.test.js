// End-to-end API tests against the mock Halo transport.  Run: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-time-'));
process.env.DATA_DIR = dataDir;
process.env.AUTH_MODE = 'mock';
process.env.HALO_MODE = 'mock';
process.env.PROXY_HALO_TEAMS = 'Project Managers';
process.env.PROXY_ADMIN_EMAILS = '';

const { createApp } = require('../server');
const { HaloService } = require('../server/halo/service');
const MockTransport = require('../server/halo/transport-mock');

let server;
let base;
const WEEK = '2026-11-30'; // a Monday

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

async function login(email) {
  const res = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email }),
  });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  return async (p, opts = {}) => {
    const r = await fetch(base + '/api' + p, {
      ...opts,
      headers: { cookie, 'Content-Type': 'application/json' },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };
}

test('unauthenticated API requests are rejected', async () => {
  const r = await fetch(`${base}/api/me`);
  assert.equal(r.status, 401);
});

test('user with no matching Halo agent is refused', async () => {
  const api = await login('stranger@example.com');
  const r = await api('/me');
  assert.equal(r.status, 403);
  assert.match(r.body.error, /No active Halo agent/);
});

test('disabled Halo agents cannot sign in', async () => {
  const api = await login('morgan.ellis@sparkhound.com');
  assert.equal((await api('/me')).status, 403);
});

test('signed-in user is matched to their Halo agent and sees only assigned projects', async () => {
  const api = await login('Sam.Patel@sparkhound.com');
  const me = await api('/me');
  assert.equal(me.body.person.id, 'a12');
  assert.equal(me.body.person.type, 'agent');
  assert.equal(me.body.canProxy, false);
  const projects = (await api('/projects')).body.map((p) => p.id).sort();
  assert.deepEqual(projects, [5001, 5010, 5030]); // tasks assigned on Contoso, Fabrikam, Internal
});

test('only tasks assigned to the user are listed or accepted', async () => {
  const api = await login('sam.patel@sparkhound.com');
  const projects = (await api('/projects')).body;
  const tasks = Object.fromEntries(projects.map((p) => [p.id, p.tasks.map((t) => t.id)]));
  assert.deepEqual(tasks, { 5001: [5003], 5010: [5011, 5012], 5030: [5032] });
  const r = await api('/timesheets', { method: 'PUT', body: { personId: 'a12', weekStart: WEEK, rows: [{ projectId: 5001, taskId: 5002, cells: {} }] } });
  assert.equal(r.status, 400); // 5002 belongs to Alex

  // A PM acting for Casey sees Casey's tasks, not their own or other people's.
  const pm = await login('jordan.lee@sparkhound.com');
  const forCasey = (await pm('/projects?personId=a13')).body.find((p) => p.id === 5020);
  assert.deepEqual(forCasey.tasks.map((t) => t.id), [5022]);
});

test('time must be entered against a task, never the project as a whole', async () => {
  const api = await login('alex.rivera@sparkhound.com');
  const r = await api('/timesheets', { method: 'PUT', body: { personId: 'a10', weekStart: '2026-12-14', rows: [{ projectId: 5020, taskId: null, cells: { '2026-12-14': { hours: 1, note: 'x' } } }] } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Choose a task/);
});

test('every entry with time requires a note', async () => {
  const api = await login('alex.rivera@sparkhound.com');
  const put = (note) => api('/timesheets', { method: 'PUT', body: { personId: 'a10', weekStart: '2026-12-14', rows: [{ projectId: 5020, taskId: 5021, cells: { '2026-12-14': { hours: 1, note } } }] } });
  const r = await put('   ');
  assert.equal(r.status, 400);
  assert.match(r.body.error, /note is required/);
  assert.equal((await put('Architecture session')).status, 200);
});

test('projects only appear when the person has a task on them (owning the project is not enough)', async () => {
  const api = await login('taylor.brooks@sparkhound.com');
  // Taylor owns Contoso and Tailspin but is only assigned the Northwind "Documentation" task.
  const projects = (await api('/projects')).body;
  assert.deepEqual(projects.map((p) => [p.id, p.tasks.map((t) => t.id)]), [[5020, [5023]]]);
});

test('regular user cannot enter time for someone else', async () => {
  const api = await login('sam.patel@sparkhound.com');
  const r = await api('/timesheets?personId=a10&week=' + WEEK);
  assert.equal(r.status, 403);
});

test('cannot log time to a project the user is not assigned to', async () => {
  const api = await login('sam.patel@sparkhound.com');
  const r = await api('/timesheets', { method: 'PUT', body: { personId: 'a12', weekStart: WEEK, rows: [{ projectId: 5020, cells: { [WEEK]: { hours: 1 } } }] } });
  assert.equal(r.status, 403);
});

test('save, submit and push to Halo; submitted week is read-only', async () => {
  const api = await login('alex.rivera@sparkhound.com');
  const rows = [
    { id: 'r1', projectId: 5001, taskId: 5002, cells: { '2026-11-30': { hours: 2.5, note: 'Discovery workshop' }, '2026-12-01': { hours: 1, note: 'Follow-up notes' } } },
    { id: 'r2', projectId: 5020, taskId: 5021, cells: { '2026-12-02': { hours: 8, note: 'Design review' } } },
  ];
  const save = await api('/timesheets', { method: 'PUT', body: { personId: 'a10', weekStart: '2026-12-02', rows } });
  assert.equal(save.status, 200);
  assert.equal(save.body.sheet.weekStart, WEEK);

  const sub = await api('/timesheets/submit', { method: 'POST', body: { personId: 'a10', weekStart: WEEK } });
  assert.equal(sub.status, 200);
  assert.equal(sub.body.pushed, 3);
  assert.equal(sub.body.failed, 0);
  assert.equal(sub.body.sheet.status, 'submitted');

  const outbox = (await api('/halo/outbox')).body;
  const sent = outbox.flatMap((r) => r.body).filter((a) => a.who_agentid === 10);
  const first = sent.find((a) => a.ticket_id === 5002 && a.actionarrivaldate.startsWith('2026-11-30'));
  assert.equal(first.timetaken, 2.5);
  assert.equal(first.note, 'Discovery workshop');
  assert.equal(first.actioncompletiondate, '2026-11-30T11:30:00');
  assert.ok(sent.some((a) => a.ticket_id === 5021 && a.timetaken === 8));

  const edit = await api('/timesheets', { method: 'PUT', body: { personId: 'a10', weekStart: WEEK, rows: [] } });
  assert.equal(edit.status, 409);
});

test('project manager (Halo team) can enter time on behalf of others; note records the proxy', async () => {
  const api = await login('jordan.lee@sparkhound.com');
  const me = await api('/me');
  assert.equal(me.body.canProxy, true);
  const people = (await api('/people')).body.map((p) => p.id);
  assert.ok(people.includes('a13') && !people.includes('a15')); // disabled agent excluded
  assert.ok(people.includes('c7101') && !people.includes('c7103')); // contractors too; inactive excluded

  const rows = [{ projectId: 5020, taskId: 5022, cells: { [WEEK]: { hours: 4, note: 'Deployed hub network' } } }];
  assert.equal((await api('/timesheets', { method: 'PUT', body: { personId: 'a13', weekStart: WEEK, rows } })).status, 200);
  const sub = await api('/timesheets/submit', { method: 'POST', body: { personId: 'a13', weekStart: WEEK } });
  assert.equal(sub.body.pushed, 1);
  assert.equal(sub.body.sheet.submittedBy.name, 'Jordan Lee');

  const action = (await api('/halo/outbox')).body.flatMap((r) => r.body).find((a) => a.who_agentid === 13);
  assert.match(action.note, /Entered by Jordan Lee on behalf of Casey Nguyen/);
});

test('project owner can act only for their project members, on their projects', async () => {
  const api = await login('taylor.brooks@sparkhound.com');
  const people = (await api('/people')).body.map((p) => p.id).sort();
  // Taylor owns Contoso (Alex, Sam, contractor Drew) and Tailspin (Casey, contractor Riley)
  assert.deepEqual(people, ['a10', 'a12', 'a13', 'a14', 'c7101', 'c7102']);
  const forCasey = (await api('/projects?personId=a13')).body.map((p) => p.id);
  assert.deepEqual(forCasey, [5040]); // Casey is also on Northwind, which Taylor doesn't own
  assert.equal((await api('/timesheets?personId=a11&week=' + WEEK)).status, 403);
});

test('a failed Halo push is reported per entry and can be retried without duplicates', async () => {
  const api = await login('sam.patel@sparkhound.com');
  const rows = [
    { id: 'a', projectId: 5010, taskId: 5011, cells: { [WEEK]: { hours: 3, note: 'Survey' } } },
    { id: 'b', projectId: 5010, taskId: 5012, cells: { [WEEK]: { hours: 2, note: 'Rules #fail' } } },
  ];
  await api('/timesheets', { method: 'PUT', body: { personId: 'a12', weekStart: WEEK, rows } });
  const first = await api('/timesheets/submit', { method: 'POST', body: { personId: 'a12', weekStart: WEEK } });
  assert.equal(first.body.pushed, 1);
  assert.equal(first.body.failed, 1);
  assert.equal(first.body.sheet.status, 'error');

  // Synced entry can't be changed; failed one can.
  const tamper = JSON.parse(JSON.stringify(first.body.sheet.rows));
  tamper[0].cells[WEEK].hours = 9;
  assert.equal((await api('/timesheets', { method: 'PUT', body: { personId: 'a12', weekStart: WEEK, rows: tamper } })).status, 409);

  const fixed = JSON.parse(JSON.stringify(first.body.sheet.rows));
  fixed[1].cells[WEEK] = { hours: 2, note: 'Firewall rules' };
  assert.equal((await api('/timesheets', { method: 'PUT', body: { personId: 'a12', weekStart: WEEK, rows: fixed } })).status, 200);

  const retry = await api('/timesheets/submit', { method: 'POST', body: { personId: 'a12', weekStart: WEEK } });
  assert.equal(retry.body.pushed, 1);
  assert.equal(retry.body.sheet.status, 'submitted');
  const okSurvey = (await api('/halo/outbox')).body.filter((r) => r.ok).flatMap((r) => r.body).filter((a) => a.ticket_id === 5011);
  assert.equal(okSurvey.length, 1); // not pushed twice
});

test('validation: hours limits, dates outside week, duplicate rows', async () => {
  const api = await login('alex.rivera@sparkhound.com');
  const put = (rows) => api('/timesheets', { method: 'PUT', body: { personId: 'a10', weekStart: '2026-12-07', rows } });
  const n = 'Work';
  assert.equal((await put([{ projectId: 5020, taskId: 5021, cells: { '2026-12-07': { hours: 25, note: n } } }])).status, 400);
  assert.equal((await put([{ projectId: 5020, taskId: 5021, cells: { '2026-12-01': { hours: 1, note: n } } }])).status, 400);
  assert.equal((await put([{ projectId: 5020, taskId: 5021, cells: {} }, { projectId: 5020, taskId: 5021, cells: {} }])).status, 400);
  assert.equal((await put([{ projectId: 5020, taskId: 5002, cells: {} }])).status, 400); // task from another project
  assert.equal((await put([
    { projectId: 5020, taskId: 5021, cells: { '2026-12-07': { hours: 14, note: n } } },
    { projectId: 5030, taskId: 5031, cells: { '2026-12-07': { hours: 11, note: n } } },
  ])).status, 400); // > 24h in a day
  assert.equal((await put([{ projectId: 5020, taskId: 5021, cells: { '2026-12-07': { hours: 2, note: n } } }])).status, 200);
});

test('HaloService groups paginated /Projects tickets into projects with tasks', async () => {
  const halo = new HaloService(new MockTransport({ dataDir }), { ...haloCfg });
  const projects = await halo.listProjects();
  const contoso = projects.find((p) => p.id === 5001);
  assert.equal(contoso.client, 'Contoso Ltd');
  assert.deepEqual(contoso.tasks.map((t) => t.id), [5002, 5003, 5004]);
  // Pat (a Contoso client contact on task 5002) is not a contractor, so isn't a member.
  assert.deepEqual(contoso.memberIds.sort(), ['a10', 'a12', 'c7102']);
});

const haloCfg = {
  cacheSeconds: 0, defaultStartTime: '09:00', timeEntryOutcome: 'Time Entry', hideNotesFromUser: true,
  contractorClientIds: [9100], contractorTicketField: 'user_id', contractorActionPath: '/Actions',
  contractorOnBehalfField: 'on_behalf_of_id', contractorAgentId: 0,
};

test('contractor signs in as a Halo user and sees only the tasks they are "on behalf of"', async () => {
  const api = await login('riley.chen@sparkhound.com');
  const me = (await api('/me')).body;
  assert.equal(me.person.id, 'c7101');
  assert.equal(me.person.type, 'contractor');
  assert.equal(me.canProxy, false);
  const projects = (await api('/projects')).body;
  assert.deepEqual(projects.map((p) => [p.id, p.tasks.map((t) => t.id)]), [[5020, [5024]], [5040, [5042]]]);
});

test('client contacts and inactive contractors cannot sign in', async () => {
  assert.equal((await (await login('pat@contoso.example'))('/me')).status, 403);
  assert.equal((await (await login('jamie.ortiz@sparkhound.com'))('/me')).status, 403);
});

test('contractor time is posted via on-behalf-of with their Halo user id, not an agent id', async () => {
  const api = await login('riley.chen@sparkhound.com');
  const rows = [{ projectId: 5020, taskId: 5024, cells: { [WEEK]: { hours: 6, note: 'Pulled cable to IDF 2' } } }];
  assert.equal((await api('/timesheets', { method: 'PUT', body: { personId: 'c7101', weekStart: WEEK, rows } })).status, 200);
  const sub = await api('/timesheets/submit', { method: 'POST', body: { personId: 'c7101', weekStart: WEEK } });
  assert.equal(sub.body.pushed, 1);
  const rec = (await api('/halo/outbox')).body.find((r) => r.body[0].ticket_id === 5024);
  const action = rec.body[0];
  assert.equal(rec.path, '/api/Actions');
  assert.equal(action.on_behalf_of_id, 7101);
  assert.equal(action.on_behalf_of_name, 'Riley Chen');
  assert.equal(action.who_agentid, undefined);
  assert.equal(action.agent_id, undefined);
  assert.equal(action.timetaken, 6);
});

test('a PM entering time for a contractor also goes through on-behalf-of', async () => {
  const pm = await login('jordan.lee@sparkhound.com');
  const projects = (await pm('/projects?personId=c7102')).body;
  assert.deepEqual(projects.map((p) => [p.id, p.tasks.map((t) => t.id)]), [[5001, [5003]], [5020, [5025]]]);
  const rows = [{ projectId: 5020, taskId: 5025, cells: { [WEEK]: { hours: 2, note: 'Heat map' } } }];
  await pm('/timesheets', { method: 'PUT', body: { personId: 'c7102', weekStart: WEEK, rows } });
  await pm('/timesheets/submit', { method: 'POST', body: { personId: 'c7102', weekStart: WEEK } });
  const action = (await pm('/halo/outbox')).body.flatMap((r) => r.body).find((a) => a.ticket_id === 5025);
  assert.equal(action.on_behalf_of_id, 7102);
  assert.equal(action.who_agentid, undefined);
  assert.match(action.note, /Entered by Jordan Lee on behalf of Drew Martin/);
});

test('contractor push honours a custom on-behalf-of path, field and recording agent', () => {
  const halo = new HaloService(new MockTransport({ dataDir }), {
    ...haloCfg, contractorActionPath: '/Actions/OnBehalfOf', contractorOnBehalfField: 'onbehalfof', contractorAgentId: 99,
  });
  const contractor = { id: 'c7101', type: 'contractor', haloId: 7101, name: 'Riley Chen' };
  const agent = { id: 'a10', type: 'agent', haloId: 10, name: 'Alex Rivera' };
  const c = halo.buildTimeEntryRequest({ ticketId: 5024, person: contractor, date: WEEK, hours: 1, note: 'x', enteredBy: contractor });
  assert.equal(c.path, '/Actions/OnBehalfOf');
  assert.equal(c.body.onbehalfof, 7101);
  assert.equal(c.body.who_agentid, 99);
  const a = halo.buildTimeEntryRequest({ ticketId: 5021, person: agent, date: WEEK, hours: 1, note: 'x', enteredBy: agent });
  assert.equal(a.path, '/Actions');
  assert.equal(a.body.who_agentid, 10);
  assert.equal(a.body.onbehalfof, undefined);
});
