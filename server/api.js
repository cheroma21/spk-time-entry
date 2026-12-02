// API handlers, independent of Express so the same logic can back the server and the
// in-browser demo build (demo/). Each handler takes the signed-in agent and a plain input object.
const ts = require('./timesheets');

function createApi({ halo, store, authMode }) {
  /** Resolve the agent being acted for, and the projects the actor may log to for them. */
  async function target(actor, personId) {
    const id = String(personId || actor.id);
    const person = id === actor.id ? actor : await halo.getPerson(id);
    if (!person || person.disabled) throw ts.httpError(404, 'Person not found.');
    const projects = await halo.projectsFor(actor, id);
    if (!projects) throw ts.httpError(403, `You are not allowed to enter time for ${person.name}.`);
    return { person, projects };
  }

  return {
    async me(actor) {
      const scope = await halo.proxyScope(actor);
      return { person: actor, canProxy: scope.people.some((p) => p.id !== actor.id), haloMode: halo.mode, authMode };
    },

    async people(actor) {
      const scope = await halo.proxyScope(actor);
      return scope.people.map(({ id, type, name, email, jobTitle }) => ({ id, type, name, email, jobTitle, isMe: id === actor.id }));
    },

    async projects(actor, { personId }) {
      return (await target(actor, personId)).projects;
    },

    async getTimesheet(actor, { personId, week }) {
      const { person, projects } = await target(actor, personId);
      const weekStart = ts.weekStartOf(week || new Date().toISOString().slice(0, 10));
      const sheet = store.get(person.id, weekStart) || ts.emptySheet(person.id, weekStart);
      return { sheet, dates: ts.weekDates(weekStart), person, projects };
    },

    async saveTimesheet(actor, { personId, weekStart: ws, rows }) {
      const { person, projects } = await target(actor, personId);
      const weekStart = ts.weekStartOf(ws);
      const sheet = store.get(person.id, weekStart) || ts.emptySheet(person.id, weekStart);
      ts.applyRows(sheet, rows, projects);
      sheet.updatedAt = new Date().toISOString();
      sheet.updatedBy = { id: actor.id, name: actor.name };
      return { sheet: store.put(sheet) };
    },

    async submitTimesheet(actor, { personId, weekStart: ws }) {
      const { person } = await target(actor, personId);
      const weekStart = ts.weekStartOf(ws);
      const sheet = store.get(person.id, weekStart);
      if (!sheet) throw ts.httpError(400, 'There is no time to submit.');
      const result = await ts.submitSheet(sheet, { halo, actor, person });
      store.put(result.sheet);
      return result;
    },

    async outbox() {
      if (halo.mode !== 'mock') throw ts.httpError(404, 'Outbox is only available in mock mode.');
      return halo.transport.readOutbox().reverse();
    },

    async refresh() {
      halo.clearCache();
      return { ok: true };
    },
  };
}

module.exports = { createApi };
