const path = require('path');
const express = require('express');
const session = require('express-session');
const config = require('./config');
const { createHaloService } = require('./halo/service');
const Store = require('./store');
const { createAuthRouter, requireAgent } = require('./auth');
const { createApi } = require('./api');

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

  const h = createApi({ halo, store, authMode: config.authMode });
  const send = (fn, input) => wrap(async (req, res) => res.json(await fn(req.agent, input(req))));

  api.get('/me', send(h.me, () => ({})));
  api.get('/people', send(h.people, () => ({})));
  api.get('/projects', send(h.projects, (req) => req.query));
  api.get('/timesheets', send(h.getTimesheet, (req) => req.query));
  api.put('/timesheets', send(h.saveTimesheet, (req) => req.body));
  api.post('/timesheets/submit', send(h.submitTimesheet, (req) => req.body));
  // Prototype helpers
  api.get('/halo/outbox', send(h.outbox, () => ({})));
  api.post('/halo/refresh', send(h.refresh, () => ({})));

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
