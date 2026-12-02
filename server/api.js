// API handlers, independent of Express so the same logic can back the server and the
// in-browser demo build (demo/). Each handler takes the signed-in agent and a plain input object.
const ts = require('./timesheets');

function createApi({ halo, store, authMode }) {
  /** Resolve the agent being acted for, and the projects the actor may log to for them. */
  async function target(actor, agentId) {
    const id = Number(agentId || actor.id);
    const agent = id === actor.id ? actor : await halo.getAgent(id);
    if (!agent || agent.disabled) throw ts.httpError(404, 'Agent not found.');
    const projects = await halo.projectsFor(actor, id);
    if (!projects) throw ts.httpError(403, `You are not allowed to enter time for ${agent.name}.`);
    return { agent, projects };
  }

  return {
    async me(actor) {
      const scope = await halo.proxyScope(actor);
      return { agent: actor, canProxy: scope.agents.some((a) => a.id !== actor.id), haloMode: halo.mode, authMode };
    },

    async people(actor) {
      const scope = await halo.proxyScope(actor);
      return scope.agents.map(({ id, name, email, jobTitle }) => ({ id, name, email, jobTitle, isMe: id === actor.id }));
    },

    async projects(actor, { agentId }) {
      return (await target(actor, agentId)).projects;
    },

    async getTimesheet(actor, { agentId, week }) {
      const { agent, projects } = await target(actor, agentId);
      const weekStart = ts.weekStartOf(week || new Date().toISOString().slice(0, 10));
      const sheet = store.get(agent.id, weekStart) || ts.emptySheet(agent.id, weekStart);
      return { sheet, dates: ts.weekDates(weekStart), agent, projects };
    },

    async saveTimesheet(actor, { agentId, weekStart: ws, rows }) {
      const { agent, projects } = await target(actor, agentId);
      const weekStart = ts.weekStartOf(ws);
      const sheet = store.get(agent.id, weekStart) || ts.emptySheet(agent.id, weekStart);
      ts.applyRows(sheet, rows, projects);
      sheet.updatedAt = new Date().toISOString();
      sheet.updatedBy = { id: actor.id, name: actor.name };
      return { sheet: store.put(sheet) };
    },

    async submitTimesheet(actor, { agentId, weekStart: ws }) {
      const { agent } = await target(actor, agentId);
      const weekStart = ts.weekStartOf(ws);
      const sheet = store.get(agent.id, weekStart);
      if (!sheet) throw ts.httpError(400, 'There is no time to submit.');
      const result = await ts.submitSheet(sheet, { halo, actor, agent });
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
