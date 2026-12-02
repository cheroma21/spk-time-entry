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

  key(personId, weekStart) { return `${personId}:${weekStart}`; }

  get(personId, weekStart) {
    return this.data.timesheets[this.key(personId, weekStart)] || null;
  }

  put(sheet) {
    this.data.timesheets[this.key(sheet.personId, sheet.weekStart)] = sheet;
    this._save();
    return sheet;
  }

  listForPerson(personId) {
    return Object.values(this.data.timesheets).filter((s) => s.personId === String(personId));
  }
}

module.exports = Store;
