// Mock transport: answers the same REST paths as HaloPSA from fixtures, and records every
// write to an "outbox" file so you can see exactly what would have been sent to Halo.
const fs = require('fs');
const path = require('path');
const fixtures = require('./fixtures');

class MockTransport {
  /** `outbox` may be { read(), write(list) } to store the outbox elsewhere (the browser demo uses localStorage). */
  constructor({ dataDir, outbox } = {}) {
    this.mode = 'mock';
    this.outboxFile = dataDir ? path.join(dataDir, 'halo-outbox.json') : null;
    this.outbox = outbox || {
      read: () => { try { return JSON.parse(fs.readFileSync(this.outboxFile, 'utf8')); } catch { return []; } },
      write: (list) => {
        fs.mkdirSync(path.dirname(this.outboxFile), { recursive: true });
        fs.writeFileSync(this.outboxFile, JSON.stringify(list, null, 2));
      },
    };
    this.nextActionId = 900000 + this.outbox.read().length;
  }

  async get(p, query = {}) {
    const route = p.toLowerCase();
    if (route === '/agent') {
      let list = fixtures.agents.filter((a) => query.includedisabled === 'true' || query.includedisabled === true || !a.isdisabled);
      if (query.search) {
        const q = String(query.search).toLowerCase();
        list = list.filter((a) => a.name.toLowerCase().includes(q) || (a.email || '').toLowerCase().includes(q));
      }
      return structuredClone(list);
    }
    if (route === '/users') {
      let list = fixtures.users.filter((u) => !query.client_id || u.client_id === Number(query.client_id));
      const pageSize = Number(query.page_size) || 50;
      const pageNo = Number(query.page_no) || 1;
      return structuredClone({ record_count: list.length, users: list.slice((pageNo - 1) * pageSize, pageNo * pageSize) });
    }
    if (route === '/projects') {
      const pageSize = Number(query.page_size) || 50;
      const pageNo = Number(query.page_no) || 1;
      const all = fixtures.projects;
      const tickets = all.slice((pageNo - 1) * pageSize, pageNo * pageSize);
      return structuredClone({ record_count: all.length, tickets });
    }
    throw new Error(`MockTransport: GET ${p} not implemented`);
  }

  async post(p, body) {
    // Any action-creating path is accepted, so a custom contractor on-behalf-of path can be tested.
    if (!/actions/i.test(p)) throw new Error(`MockTransport: POST ${p} not implemented`);
    const actions = Array.isArray(body) ? body : [body];
    // Test hook: a note containing "#fail" simulates a Halo rejection so retry can be exercised.
    const bad = actions.find((a) => /#fail/i.test(a.note || ''));
    const record = { at: new Date().toISOString(), method: 'POST', path: `/api${p}`, body: actions, ok: !bad };
    this._append(record);
    if (bad) {
      const err = new Error(`Halo rejected action for ticket ${bad.ticket_id} (simulated by #fail in note)`);
      err.status = 400;
      throw err;
    }
    return actions.map((a) => ({ ...a, id: this.nextActionId++ }));
  }

  _append(record) {
    this.outbox.write([...this.outbox.read(), record]);
  }

  readOutbox() {
    return this.outbox.read();
  }
}

module.exports = MockTransport;
