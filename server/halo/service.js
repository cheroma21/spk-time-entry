// HaloPSA service: everything the app needs from Halo, independent of mock vs live transport.
//
// People who enter time are one of two kinds:
//  - agent:      a Halo agent (GET /Agent). Assigned to a task when they are the ticket's agent.
//                Time is posted as an Action recorded against that agent (who_agentid).
//  - contractor: not a Halo agent. A Halo *user* (GET /Users) belonging to one of the configured
//                contractor clients. On project tickets a contractor is the ticket's user, which
//                Halo shows as "on behalf of". Time is posted through the on-behalf-of path with
//                the contractor's Halo user id, never with an agent id of their own.
// Person ids are prefixed so the two Halo id spaces can't collide: "a10" (agent 10), "c7101" (user 7101).
const config = require('../config');
const MockTransport = require('./transport-mock');
const LiveTransport = require('./transport-live');

const PAGE_SIZE = 100;
const agentKey = (id) => `a${id}`;
const contractorKey = (id) => `c${id}`;

function normalizeAgent(a) {
  return {
    id: agentKey(a.id),
    type: 'agent',
    haloId: a.id,
    name: a.name,
    email: (a.email || '').toLowerCase(),
    jobTitle: a.jobtitle || '',
    disabled: !!a.isdisabled,
    teams: (a.teams || []).map((t) => t.name || t.team || t).filter(Boolean),
  };
}

function normalizeContractor(u) {
  return {
    id: contractorKey(u.id),
    type: 'contractor',
    haloId: u.id,
    name: u.name,
    email: (u.emailaddress || u.email || '').toLowerCase(),
    jobTitle: 'Contractor',
    clientName: u.client_name || '',
    disabled: !!u.inactive,
    teams: [],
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

  async _paged(path, query, listKey) {
    const out = [];
    for (let page = 1; ; page++) {
      const res = await this.transport.get(path, { ...query, pageinate: true, page_size: PAGE_SIZE, page_no: page });
      const batch = (Array.isArray(res) ? res : res[listKey]) || [];
      out.push(...batch);
      if (batch.length < PAGE_SIZE || Array.isArray(res) || out.length >= (res.record_count || 0)) break;
    }
    return out;
  }

  // ---- People ----------------------------------------------------------------

  async listAgents() {
    return this._cached('agents', async () => {
      const raw = await this.transport.get('/Agent', {});
      const arr = Array.isArray(raw) ? raw : raw.agents || [];
      return arr.filter((a) => a.is_agent !== false && a.id > 1).map(normalizeAgent);
    });
  }

  /** Contractors: Halo users in the configured contractor client(s). */
  async listContractors() {
    return this._cached('contractors', async () => {
      const users = [];
      for (const clientId of this.cfg.contractorClientIds) {
        users.push(...await this._paged('/Users', { client_id: clientId }, 'users'));
      }
      return users.map(normalizeContractor);
    });
  }

  async listPeople() {
    return [...await this.listAgents(), ...await this.listContractors()];
  }

  async getPerson(id) {
    return (await this.listPeople()).find((p) => p.id === String(id)) || null;
  }

  /** Match a signed-in user (by email / UPN) to their Halo agent, or failing that, a contractor. */
  async findPersonByEmail(email) {
    const e = (email || '').toLowerCase();
    if (!e) return null;
    const active = (list) => list.find((p) => p.email === e && !p.disabled);
    return active(await this.listAgents()) || active(await this.listContractors()) || null;
  }

  // ---- Projects --------------------------------------------------------------

  /**
   * All open projects with their tasks: { id, name, client, ownerAgentId, tasks[], memberIds[] }.
   * Each task's `memberIds` are the person ids assigned to it: its agent, plus a contractor when
   * the ticket's "on behalf of" user (cfg.contractorTicketField, default the ticket user_id) is a
   * known contractor. Ordinary client contacts on tickets are ignored.
   */
  async listProjects() {
    return this._cached('projects', async () => {
      const tickets = await this._paged('/Projects', { open_only: true }, 'tickets');
      const contractorIds = new Set((await this.listContractors()).map((c) => c.haloId));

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
        if (!parent) continue;
        const onBehalfUserId = t[this.cfg.contractorTicketField] || 0;
        const memberIds = [];
        if (t.agent_id > 1) memberIds.push(agentKey(t.agent_id));
        if (contractorIds.has(onBehalfUserId)) memberIds.push(contractorKey(onBehalfUserId));
        parent.tasks.push({ id: t.id, name: t.summary, memberIds });
      }
      const projects = [...byId.values()];
      for (const p of projects) p.memberIds = [...new Set(p.tasks.flatMap((x) => x.memberIds))];
      return projects.sort((a, b) => (a.client + a.name).localeCompare(b.client + b.name));
    });
  }

  /**
   * Projects with at least one task assigned to the person; each project's `tasks` list is
   * narrowed to that person's tasks. Time is only logged against tasks, so owning a project
   * alone doesn't make it appear.
   */
  async projectsForPerson(personId) {
    const id = String(personId);
    return (await this.listProjects())
      .map((p) => ({ ...p, tasks: p.tasks.filter((t) => t.memberIds.includes(id)) }))
      .filter((p) => p.tasks.length > 0);
  }

  // ---- Permissions: entering time on behalf of others ------------------------

  /**
   * The people `actor` may enter time for (always includes themselves). Admins (by email or Halo
   * team) may act for anyone; a project owner may act for that project's members, on that project.
   * Contractors can only enter their own time unless listed as an admin.
   */
  async proxyScope(actor) {
    const people = (await this.listPeople()).filter((p) => !p.disabled);
    const isAdmin = config.proxyAdminEmails.includes(actor.email)
      || actor.teams.some((t) => config.proxyHaloTeams.includes(t));
    if (isAdmin) return { isAdmin: true, people, ownedProjectIds: null };

    const owned = config.projectOwnersCanProxy && actor.type === 'agent'
      ? (await this.listProjects()).filter((p) => p.ownerAgentId === actor.haloId)
      : [];
    const memberIds = new Set([actor.id, ...owned.flatMap((p) => p.memberIds)]);
    return {
      isAdmin: false,
      people: people.filter((p) => memberIds.has(p.id)),
      ownedProjectIds: owned.map((p) => p.id),
    };
  }

  /** Projects the actor may log time to for `targetId`, or null if not allowed at all. */
  async projectsFor(actor, targetId) {
    const projects = await this.projectsForPerson(targetId);
    if (String(targetId) === actor.id) return projects;
    const scope = await this.proxyScope(actor);
    if (!scope.people.some((p) => p.id === String(targetId))) return null;
    if (scope.isAdmin) return projects;
    return projects.filter((p) => scope.ownedProjectIds.includes(p.id));
  }

  // ---- Pushing time ----------------------------------------------------------

  /**
   * Build the Halo request for one time entry: { path, body }.
   *  - agent:      POST /Actions recorded against the agent (who_agentid).
   *  - contractor: POST to the on-behalf-of path (cfg.contractorActionPath) with the contractor's
   *                Halo user id in cfg.contractorOnBehalfField, under cfg.contractorAgentId if set.
   */
  buildTimeEntryRequest({ ticketId, person, date, hours, note, enteredBy }) {
    const [hh, mm] = this.cfg.defaultStartTime.split(':').map(Number);
    const start = new Date(`${date}T00:00:00Z`);
    start.setUTCHours(hh, mm, 0, 0);
    const end = new Date(start.getTime() + Math.round(hours * 3600) * 1000);
    const fmt = (d) => d.toISOString().slice(0, 19); // Halo accepts local "yyyy-mm-ddTHH:MM:SS"

    let body = note || '';
    if (enteredBy && enteredBy.id !== person.id) {
      body += `${body ? '\n\n' : ''}[Entered by ${enteredBy.name} on behalf of ${person.name}]`;
    }

    const action = {
      ticket_id: ticketId,
      outcome: this.cfg.timeEntryOutcome,
      note: body,
      timetaken: Math.round(hours * 100) / 100, // decimal hours
      actionarrivaldate: fmt(start),
      actioncompletiondate: fmt(end),
      hiddenfromuser: this.cfg.hideNotesFromUser,
      sendemail: false,
    };
    if (this.cfg.timeEntryOutcomeId) action.outcome_id = this.cfg.timeEntryOutcomeId;

    if (person.type === 'contractor') {
      // VERIFY against live Halo: field name Halo's API uses for the action's on-behalf-of user
      // (ACTIONS.aonbehalfof in the database).
      action[this.cfg.contractorOnBehalfField] = person.haloId;
      action.on_behalf_of_name = person.name;
      if (this.cfg.contractorAgentId) {
        action.who_agentid = this.cfg.contractorAgentId;
        action.agent_id = this.cfg.contractorAgentId;
      }
      return { path: this.cfg.contractorActionPath, body: action };
    }

    // VERIFY against live Halo: which of who_agentid / agent_id sets the action's agent.
    action.who_agentid = person.haloId;
    action.agent_id = person.haloId;
    return { path: '/Actions', body: action };
  }

  /** POST one time entry to Halo. Returns the created Halo action id. */
  async pushTimeEntry(entry) {
    const { path, body } = this.buildTimeEntryRequest(entry);
    const res = await this.transport.post(path, [body]);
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

module.exports = { HaloService, createHaloService, normalizeAgent, normalizeContractor };
