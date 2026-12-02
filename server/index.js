const path = require('path');
const express = require('express');
const session = require('express-session');
const config = require('./config');
const { createHaloService } = require('./halo/service');
const Store = require('./store');
const { createAuthRouter, requireAgent } = require('./auth');
const ts = require('./timesheets');

function createApp({ halo = createHaloService(), store = new Store(config.dataDir) } = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(session({
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', secure: config.baseUrl.startsWith('https://'), maxAge: 12 * 3600 * 1000 },
  }));

  app.use(express.static(path.join(__dirname, '..', 'public'), { index: false }));
  app.use(createAuthRouter(halo));

  const auth = requireAgent(halo);
  app.get('/', auth, (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

  const api = express.Router();
  api.use(express.json({ limit: '1mb' }));
  api.use(auth);

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  /** Resolve the agent being acted for, and the projects the actor may log to for them. */
  async function target(req, agentId) {
    const id = Number(agentId || req.agent.id);
    const agent = id === req.agent.id ? req.agent : await halo.getAgent(id);
    if (!agent || agent.disabled) throw ts.httpError(404, 'Agent not found.');
    const projects = await halo.projectsFor(req.agent, id);
    if (!projects) throw ts.httpError(403, `You are not allowed to enter time for ${agent.name}.`);
    return { agent, projects };
  }

  api.get('/me', wrap(async (req, res) => {
    const scope = await halo.proxyScope(req.agent);
    res.json({
      agent: req.agent,
      canProxy: scope.agents.some((a) => a.id !== req.agent.id),
      haloMode: halo.mode,
      authMode: config.authMode,
    });
  }));

  api.get('/people', wrap(async (req, res) => {
    const scope = await halo.proxyScope(req.agent);
    res.json(scope.agents.map(({ id, name, email, jobTitle }) => ({ id, name, email, jobTitle, isMe: id === req.agent.id })));
  }));

  api.get('/projects', wrap(async (req, res) => {
    const { projects } = await target(req, req.query.agentId);
    res.json(projects);
  }));

  api.get('/timesheets', wrap(async (req, res) => {
    const { agent, projects } = await target(req, req.query.agentId);
    const weekStart = ts.weekStartOf(req.query.week || new Date().toISOString().slice(0, 10));
    const sheet = store.get(agent.id, weekStart) || ts.emptySheet(agent.id, weekStart);
    res.json({ sheet, dates: ts.weekDates(weekStart), agent, projects });
  }));

  api.put('/timesheets', wrap(async (req, res) => {
    const { agent, projects } = await target(req, req.body.agentId);
    const weekStart = ts.weekStartOf(req.body.weekStart);
    const sheet = store.get(agent.id, weekStart) || ts.emptySheet(agent.id, weekStart);
    ts.applyRows(sheet, req.body.rows, projects);
    sheet.updatedAt = new Date().toISOString();
    sheet.updatedBy = { id: req.agent.id, name: req.agent.name };
    res.json({ sheet: store.put(sheet) });
  }));

  api.post('/timesheets/submit', wrap(async (req, res) => {
    const { agent } = await target(req, req.body.agentId);
    const weekStart = ts.weekStartOf(req.body.weekStart);
    const sheet = store.get(agent.id, weekStart);
    if (!sheet) throw ts.httpError(400, 'There is no time to submit.');
    const result = await ts.submitSheet(sheet, { halo, actor: req.agent, agent });
    store.put(result.sheet);
    res.json(result);
  }));

  // Prototype helpers -------------------------------------------------------------
  api.get('/halo/outbox', wrap(async (req, res) => {
    if (halo.mode !== 'mock') throw ts.httpError(404, 'Outbox is only available in mock mode.');
    res.json(halo.transport.readOutbox().reverse());
  }));

  api.post('/halo/refresh', wrap(async (req, res) => {
    halo.clearCache();
    res.json({ ok: true });
  }));

  app.use('/api', api);

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 && !err.status ? 'Unexpected server error' : err.message });
  });

  return app;
}

if (require.main === module) {
  const app = createApp();
  app.listen(config.port, () => {
    console.log(`Sparkhound Time listening on ${config.baseUrl}  (auth=${config.authMode}, halo=${config.haloMode})`);
  });
}

module.exports = { createApp };
