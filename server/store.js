// Tiny JSON-file store for timesheets. Fine for a prototype / single instance.
// Swap for a real database (SQL Server, Postgres, Cosmos) before production use.
const fs = require('fs');
const path = require('path');

class Store {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'timesheets.json');
    fs.mkdirSync(dataDir, { recursive: true });
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.data = { timesheets: {} }; }
  }

  _save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  key(agentId, weekStart) { return `${agentId}:${weekStart}`; }

  get(agentId, weekStart) {
    return this.data.timesheets[this.key(agentId, weekStart)] || null;
  }

  put(sheet) {
    this.data.timesheets[this.key(sheet.agentId, sheet.weekStart)] = sheet;
    this._save();
    return sheet;
  }

  listForAgent(agentId) {
    return Object.values(this.data.timesheets).filter((s) => s.agentId === Number(agentId));
  }
}

module.exports = Store;
