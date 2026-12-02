// HaloPSA service: everything the app needs from Halo, independent of mock vs live transport.
const config = require('../config');
const MockTransport = require('./transport-mock');
const LiveTransport = require('./transport-live');

const PAGE_SIZE = 100;

function normalizeAgent(a) {
  return {
    id: a.id,
    name: a.name,
    email: (a.email || '').toLowerCase(),
    jobTitle: a.jobtitle || '',
    disabled: !!a.isdisabled,
    teams: (a.teams || []).map((t) => t.name || t.team || t).filter(Boolean),
  };
}

class HaloService {
  constructor(transport, cfg = config.halo) {
    this.transport = transport;
    this.cfg = cfg;
    this.cache = new Map();
  }

  get mode() { return this.transport.mode; }

  async _cached(key, fn) {
    const hit = this.cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;
    const value = await fn();
    this.cache.set(key, { value, expires: Date.now() + this.cfg.cacheSeconds * 1000 });
    return value;
  }

  clearCache() { this.cache.clear(); }

  // ---- Agents ----------------------------------------------------------------

  async listAgents() {
    return this._cached('agents', async () => {
      const raw = await this.transport.get('/Agent', {});
      const arr = Array.isArray(raw) ? raw : raw.agents || [];
      return arr.filter((a) => a.is_agent !== false && a.id > 1).map(normalizeAgent);
    });
  }

  async getAgent(id) {
    return (await this.listAgents()).find((a) => a.id === Number(id)) || null;
  }

  /** Match a signed-in user (by email / UPN) to their Halo agent. */
  async findAgentByEmail(email) {
    const e = (email || '').toLowerCase();
    if (!e) return null;
    return (await this.listAgents()).find((a) => a.email === e && !a.disabled) || null;
  }

  // ---- Projects --------------------------------------------------------------

  /** All open projects with their tasks, as { id, name, client, ownerAgentId, tasks[], agentIds[] }. */
  async listProjects() {
    return this._cached('projects', async () => {
      const tickets = [];
      for (let page = 1; ; page++) {
        const res = await this.transport.get('/Projects', {
          open_only: true, pageinate: true, page_size: PAGE_SIZE, page_no: page,
        });
        const batch = res.tickets || [];
        tickets.push(...batch);
        if (batch.length < PAGE_SIZE || tickets.length >= (res.record_count || 0)) break;
      }

      const byId = new Map();
      const isTask = (t) => (t.parent_id || 0) > 0 || ((t.main_project_id || 0) > 0 && t.main_project_id !== t.id);
      for (const t of tickets.filter((x) => !isTask(x))) {
        byId.set(t.id, {
          id: t.id,
          name: t.summary,
          clientId: t.client_id,
          client: t.client_name || '',
          ownerAgentId: t.agent_id || null,
          estimateHours: t.estimate || 0,
          tasks: [],
        });
      }
      for (const t of tickets.filter(isTask)) {
        const parent = byId.get(t.main_project_id || t.parent_id);
        if (parent) parent.tasks.push({ id: t.id, name: t.summary, agentId: t.agent_id || null });
      }
      const projects = [...byId.values()];
      for (const p of projects) {
        p.agentIds = [...new Set([p.ownerAgentId, ...p.tasks.map((x) => x.agentId)].filter(Boolean))];
      }
      return projects.sort((a, b) => (a.client + a.name).localeCompare(b.client + b.name));
    });
  }

  /**
   * Projects with at least one task assigned to the agent. Each project's `tasks` list is
   * narrowed to the tasks assigned to this agent.
   *
   * TODO(contractors): assignment is currently bound to the ticket's `agent_id` (the Halo agent
   * on the project/task ticket). Contractors are not Halo agents. Today they are recorded in the
   * "on behalf of" field on project tickets, so they will never match here. Before contractors
   * use this app we need to either bind assignment to that field (or a different field), or add
   * dedicated custom fields on project/task tickets for contractor assignment, and extend
   * findAgentByEmail() so a contractor's sign-in resolves to that identity instead of an agent.
   */
  async projectsForAgent(agentId) {
    const id = Number(agentId);
    // Time is only logged against tasks, so a project appears only if it has a task assigned
    // to this agent (owning the project alone isn't enough).
    return (await this.listProjects())
      .map((p) => ({ ...p, tasks: p.tasks.filter((t) => t.agentId === id) }))
      .filter((p) => p.tasks.length > 0);
  }

  // ---- Permissions: entering time on behalf of others ------------------------

  /**
   * Returns the agents `actor` may enter time for (always includes themselves), and for each
   * whether the actor is limited to a subset of that agent's projects.
   */
  async proxyScope(actor) {
    const agents = (await this.listAgents()).filter((a) => !a.disabled);
    const isAdmin = config.proxyAdminEmails.includes(actor.email)
      || actor.teams.some((t) => config.proxyHaloTeams.includes(t));
    if (isAdmin) return { isAdmin: true, agents, ownedProjectIds: null };

    const owned = config.projectOwnersCanProxy
      ? (await this.listProjects()).filter((p) => p.ownerAgentId === actor.id)
      : [];
    const memberIds = new Set([actor.id, ...owned.flatMap((p) => p.agentIds)]);
    return {
      isAdmin: false,
      agents: agents.filter((a) => memberIds.has(a.id)),
      ownedProjectIds: owned.map((p) => p.id),
    };
  }

  /** Projects the actor may log time to for `target`. */
  async projectsFor(actor, targetId) {
    const projects = await this.projectsForAgent(targetId);
    if (Number(targetId) === actor.id) return projects;
    const scope = await this.proxyScope(actor);
    if (!scope.agents.some((a) => a.id === Number(targetId))) return null; // not allowed at all
    if (scope.isAdmin) return projects;
    return projects.filter((p) => scope.ownedProjectIds.includes(p.id));
  }

  // ---- Pushing time ----------------------------------------------------------

  /** Build the Halo Action payload for one time entry. Exported for tests and the preview UI. */
  buildAction({ ticketId, agentId, date, hours, note, enteredBy, agentName }) {
    const [hh, mm] = this.cfg.defaultStartTime.split(':').map(Number);
    const start = new Date(`${date}T00:00:00Z`);
    start.setUTCHours(hh, mm, 0, 0);
    const end = new Date(start.getTime() + Math.round(hours * 3600) * 1000);
    const fmt = (d) => d.toISOString().slice(0, 19); // Halo accepts local "yyyy-mm-ddTHH:MM:SS"

    let body = note || '';
    if (enteredBy && enteredBy.id !== agentId) {
      body += `${body ? '\n\n' : ''}[Entered by ${enteredBy.name} on behalf of ${agentName || 'agent ' + agentId}]`;
    }

    const action = {
      ticket_id: ticketId,
      outcome: this.cfg.timeEntryOutcome,
      who_agentid: agentId, // VERIFY against live Halo: the agent the time is recorded against
      agent_id: agentId,
      note: body,
      timetaken: Math.round(hours * 100) / 100, // decimal hours
      actionarrivaldate: fmt(start),
      actioncompletiondate: fmt(end),
      hiddenfromuser: this.cfg.hideNotesFromUser,
      sendemail: false,
    };
    if (this.cfg.timeEntryOutcomeId) action.outcome_id = this.cfg.timeEntryOutcomeId;
    return action;
  }

  /** POST one time entry to Halo. Returns the created Halo action id. */
  async pushTimeEntry(entry) {
    const res = await this.transport.post('/Actions', [this.buildAction(entry)]);
    const created = Array.isArray(res) ? res[0] : res;
    return created && created.id;
  }
}

function createHaloService() {
  const transport = config.haloMode === 'live'
    ? new LiveTransport(config.halo)
    : new MockTransport({ dataDir: config.dataDir });
  return new HaloService(transport);
}

module.exports = { HaloService, createHaloService, normalizeAgent };
