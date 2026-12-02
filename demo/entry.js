// In-browser demo build: runs the real API handlers (server/api.js), Halo service, timesheet
// logic and mock Halo transport inside the page, and answers the frontend's /api calls by
// intercepting fetch(). Data persists in this browser's localStorage. Build: npm run build:demo
const { HaloService } = require('../server/halo/service');
const MockTransport = require('../server/halo/transport-mock');
const { createApi } = require('../server/api');
const config = require('../server/config');

const mem = {};
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : (mem[k] ?? d); } catch { return mem[k] ?? d; } },
  set(k, v) { mem[k] = v; try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } },
  del(k) { delete mem[k]; try { localStorage.removeItem(k); } catch { /* storage blocked */ } },
};
const ss = {
  get(k) { try { return sessionStorage.getItem(k) ?? mem['s:' + k]; } catch { return mem['s:' + k]; } },
  set(k, v) { mem['s:' + k] = v; try { sessionStorage.setItem(k, v); } catch { /* storage blocked */ } },
  del(k) { delete mem['s:' + k]; try { sessionStorage.removeItem(k); } catch { /* storage blocked */ } },
};
const K = { sheets: 'spk-time-demo:timesheets', outbox: 'spk-time-demo:outbox', user: 'spk-time-demo:user' };

class LocalStore {
  get(personId, weekStart) { return ls.get(K.sheets, {})[`${personId}:${weekStart}`] || null; }
  put(sheet) {
    const all = ls.get(K.sheets, {});
    all[`${sheet.personId}:${sheet.weekStart}`] = sheet;
    ls.set(K.sheets, all);
    return JSON.parse(JSON.stringify(sheet));
  }
}

const halo = new HaloService(new MockTransport({ outbox: { read: () => ls.get(K.outbox, []), write: (l) => ls.set(K.outbox, l) } }));
const api = createApi({ halo, store: new LocalStore(), authMode: 'mock' });

const routes = {
  'GET /api/me': (a) => api.me(a),
  'GET /api/people': (a) => api.people(a),
  'GET /api/projects': (a, q) => api.projects(a, q),
  'GET /api/timesheets': (a, q) => api.getTimesheet(a, q),
  'PUT /api/timesheets': (a, q, b) => api.saveTimesheet(a, b),
  'POST /api/timesheets/submit': (a, q, b) => api.submitTimesheet(a, b),
  'GET /api/halo/outbox': (a) => api.outbox(a),
  'POST /api/halo/refresh': (a) => api.refresh(a),
};

const realFetch = window.fetch.bind(window);
window.fetch = async (input, opts = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, 'http://demo.local');
  if (!url.pathname.startsWith('/api/')) return realFetch(input, opts);
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const handler = routes[`${(opts.method || 'GET').toUpperCase()} ${url.pathname}`];
  if (!handler) return json(404, { error: 'Not found' });
  try {
    const actor = await halo.findPersonByEmail(ss.get(K.user));
    if (!actor) return json(401, { error: 'Not signed in' });
    const body = opts.body ? JSON.parse(opts.body) : {};
    // Round-trip through JSON so the app never shares object references with the "server".
    return json(200, JSON.parse(JSON.stringify(await handler(actor, Object.fromEntries(url.searchParams), body))));
  } catch (e) {
    return json(e.status || 500, { error: e.message });
  }
};

// ---- Mock sign-in screen (stands in for /login) ----
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = (n) => n.split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();
const roleHint = {
  'sam.patel@sparkhound.com': 'Regular user: own assigned tasks only',
  'jordan.lee@sparkhound.com': 'PM team: can enter time for anyone',
  'taylor.brooks@sparkhound.com': 'Project owner: can enter time for their project members',
  'alex.rivera@sparkhound.com': 'Assigned across several projects',
  'riley.chen@sparkhound.com': 'Contractor: time posts via on-behalf-of, not an agent id',
};

async function showLogin(message = '') {
  const agents = (await halo.listPeople()).filter((a) => !a.disabled);
  const el = document.getElementById('demoLogin');
  el.innerHTML = `<main class="auth-card">
    <div class="brand"><span class="lockup"><img src="/assets/sparkhound-logo-white.png" alt="Sparkhound" width="584" height="131"><span class="subrow" aria-hidden="true"><span class="rule"></span><span class="subbrand"><span>T</span><span>I</span><span>M</span><span>E</span></span></span></span></div>
    <h1>Sign in</h1>
    <p class="lead">Prototype demo. It runs entirely in your browser with mock Halo data, so nothing is sent to Halo. In production this screen is Sparkhound Microsoft 365 sign-in.</p>
    ${message ? `<p class="lead demo-error">${esc(message)}</p>` : ''}
    ${agents.map((a) => `<form data-email="${esc(a.email)}"><button class="user"><span class="avatar">${esc(initials(a.name))}</span>
      <span><strong>${esc(a.name)}</strong><small>${esc(a.jobTitle)} · ${esc(a.type === 'contractor' ? a.clientName : a.teams.join(', ') || 'No team')}</small>
      ${roleHint[a.email] ? `<small class="demo-hint">${esc(roleHint[a.email])}</small>` : ''}</span></button></form>`).join('')}
    <form class="other" id="demoOther"><input id="demoEmail" name="email" type="email" placeholder="Or type any email (to test an unmatched user)" required><button>Sign in</button></form>
    <p class="lead demo-reset"><button type="button" id="demoReset" class="link-btn">Reset demo data</button> clears all saved timesheets and the Halo outbox in this browser.</p>
  </main>`;
  el.hidden = false;
  el.onsubmit = async (e) => {
    e.preventDefault();
    const email = (e.target.dataset.email || document.getElementById('demoEmail').value).toLowerCase();
    if (!(await halo.findPersonByEmail(email))) return showLogin(`No active Halo agent or contractor account matches ${email}. Ask an administrator to check the email in Halo.`);
    ss.set(K.user, email);
    el.hidden = true;
    startApp();
  };
  document.getElementById('demoReset').onclick = () => {
    ls.del(K.sheets); ls.del(K.outbox);
    halo.transport.nextActionId = 900000;
    showLogin('Demo data reset.');
  };
}

let started = false;
function startApp() {
  if (started) return;
  started = true;
  require('../public/app.js');
}

// Log out: the app posts a form to /logout; in the demo, clear the session and start fresh.
document.addEventListener('submit', (e) => {
  if (e.target.getAttribute('action') !== '/logout') return;
  e.preventDefault();
  ss.del(K.user);
  try { location.reload(); } catch { showLogin(); }
});

if (config.haloMode !== 'mock') throw new Error('Demo build must use mock Halo');
if (ss.get(K.user)) startApp(); else showLogin();
