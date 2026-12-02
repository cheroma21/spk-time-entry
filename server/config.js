require('dotenv').config();

const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

const config = {
  port: num(process.env.PORT, 3000),
  baseUrl: process.env.BASE_URL || 'http://localhost:3000',
  sessionSecret: process.env.SESSION_SECRET || 'dev-only-change-me',
  dataDir: process.env.DATA_DIR || require('path').join(__dirname, '..', 'data'),

  // "mock" = pick a test user on a login page. "entra" = Microsoft Entra ID (Sparkhound M365 login).
  authMode: process.env.AUTH_MODE || 'mock',
  entra: {
    tenantId: process.env.ENTRA_TENANT_ID || '',
    clientId: process.env.ENTRA_CLIENT_ID || '',
    clientSecret: process.env.ENTRA_CLIENT_SECRET || '',
    redirectPath: '/auth/callback',
  },

  // "mock" = in-memory fixtures, pushes recorded to data/halo-outbox.json.
  // "live" = real HaloPSA REST API.
  haloMode: process.env.HALO_MODE || 'mock',
  halo: {
    apiUrl: (process.env.HALO_API_URL || '').replace(/\/$/, ''), // e.g. https://sparkhound.halopsa.com/api
    authUrl: (process.env.HALO_AUTH_URL || '').replace(/\/$/, ''), // e.g. https://sparkhound.halopsa.com/auth
    tenant: process.env.HALO_TENANT || '', // only needed for Halo-hosted tenants
    clientId: process.env.HALO_CLIENT_ID || '',
    clientSecret: process.env.HALO_CLIENT_SECRET || '',
    scope: process.env.HALO_SCOPE || 'all',
    // Outcome used for time-entry actions. Look this up in Halo: Config > Tickets > Actions.
    timeEntryOutcomeId: num(process.env.HALO_TIME_OUTCOME_ID, 0),
    timeEntryOutcome: process.env.HALO_TIME_OUTCOME || 'Time Entry',
    // Hide time-entry notes from the end user (client) in the Halo portal.
    hideNotesFromUser: (process.env.HALO_HIDE_NOTES_FROM_USER || 'true') === 'true',
    // Start time used for actionarrivaldate (timesheets record a duration, not a clock time).
    defaultStartTime: process.env.HALO_DEFAULT_START_TIME || '09:00',
    cacheSeconds: num(process.env.HALO_CACHE_SECONDS, 300),

    // Contractors are not Halo agents. They are Halo users (contacts) in these client(s), matched
    // to their sign-in by email. Mock mode defaults to the fixture client "Sparkhound Contractors".
    contractorClientIds: list(process.env.HALO_CONTRACTOR_CLIENT_IDS || ((process.env.HALO_MODE || 'mock') === 'mock' ? '9100' : ''))
      .map(Number).filter(Boolean),
    // Ticket field holding the contractor ("on behalf of") on project task tickets.
    contractorTicketField: process.env.HALO_CONTRACTOR_TICKET_FIELD || 'user_id',
    // Where contractor time is posted, and the action field carrying the contractor's user id.
    contractorActionPath: process.env.HALO_CONTRACTOR_ACTION_PATH || '/Actions',
    contractorOnBehalfField: process.env.HALO_CONTRACTOR_ON_BEHALF_FIELD || 'on_behalf_of_id',
    // Optional agent that contractor time is recorded under (e.g. a "Contractor Time" agent).
    contractorAgentId: num(process.env.HALO_CONTRACTOR_AGENT_ID, 0),
  },

  // Who may enter time on behalf of others:
  //  - Admins (by email) may act for anyone (agents and contractors).
  //  - Members of these Halo teams may act for anyone.
  //  - A project's owner in Halo (the project ticket's agent) may act for that project's task members.
  proxyAdminEmails: list(process.env.PROXY_ADMIN_EMAILS).map((e) => e.toLowerCase()),
  proxyHaloTeams: list(process.env.PROXY_HALO_TEAMS || 'Project Managers'),
  projectOwnersCanProxy: (process.env.PROJECT_OWNERS_CAN_PROXY || 'true') === 'true',
};

module.exports = config;
