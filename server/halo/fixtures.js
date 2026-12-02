// Mock HaloPSA data, shaped like real Halo REST responses (field names verified
// against GET /api/Agent, /api/Projects and /api/Actions). All people and clients are fictional.

const agents = [
  { id: 1, name: 'Unassigned', email: '', is_agent: false, isdisabled: false, teams: [] },
  { id: 10, name: 'Alex Rivera', firstname: 'Alex', surname: 'Rivera', email: 'alex.rivera@sparkhound.com', is_agent: true, isdisabled: false, jobtitle: 'Cloud Engineer', teams: [{ id: 9, name: 'Project Engineers' }] },
  { id: 11, name: 'Jordan Lee', firstname: 'Jordan', surname: 'Lee', email: 'jordan.lee@sparkhound.com', is_agent: true, isdisabled: false, jobtitle: 'Project Manager', teams: [{ id: 12, name: 'Project Managers' }] },
  { id: 12, name: 'Sam Patel', firstname: 'Sam', surname: 'Patel', email: 'sam.patel@sparkhound.com', is_agent: true, isdisabled: false, jobtitle: 'Network Engineer', teams: [{ id: 9, name: 'Project Engineers' }] },
  { id: 13, name: 'Casey Nguyen', firstname: 'Casey', surname: 'Nguyen', email: 'casey.nguyen@sparkhound.com', is_agent: true, isdisabled: false, jobtitle: 'Consultant', teams: [{ id: 9, name: 'Project Engineers' }] },
  { id: 14, name: 'Taylor Brooks', firstname: 'Taylor', surname: 'Brooks', email: 'taylor.brooks@sparkhound.com', is_agent: true, isdisabled: false, jobtitle: 'Senior Architect', teams: [{ id: 9, name: 'Project Engineers' }] },
  { id: 15, name: 'Morgan Ellis', firstname: 'Morgan', surname: 'Ellis', email: 'morgan.ellis@sparkhound.com', is_agent: true, isdisabled: true, jobtitle: 'Former Engineer', teams: [] },
];

// Halo users (contacts). Contractors are users in the "Sparkhound Contractors" client; the others
// are ordinary client contacts, who appear as the user on tickets but must never count as assignees.
const users = [
  { id: 7101, name: 'Riley Chen', emailaddress: 'riley.chen@sparkhound.com', client_id: 9100, client_name: 'Sparkhound Contractors', inactive: false },
  { id: 7102, name: 'Drew Martin', emailaddress: 'drew.martin@sparkhound.com', client_id: 9100, client_name: 'Sparkhound Contractors', inactive: false },
  { id: 7103, name: 'Jamie Ortiz', emailaddress: 'jamie.ortiz@sparkhound.com', client_id: 9100, client_name: 'Sparkhound Contractors', inactive: true },
  { id: 8001, name: 'Pat Contoso', emailaddress: 'pat@contoso.example', client_id: 9001, client_name: 'Contoso Ltd', inactive: false },
  { id: 8002, name: 'Lee Northwind', emailaddress: 'lee@northwind.example', client_id: 9003, client_name: 'Northwind Traders', inactive: false },
];

// Projects and their tasks are both "tickets" in Halo. A task has parent_id / main_project_id
// pointing at its project. agent_id on the project is its owner; agent_id on a task is the assignee.
// user_id is the ticket's user ("on behalf of"): normally a client contact, or a contractor.
const t = (id, summary, client, agent_id, parent = 0, extra = {}) => ({
  id, summary, client_id: client.id, client_name: client.name, agent_id,
  parent_id: parent, main_project_id: parent || 0, status_id: 2, tickettype_id: parent ? 20 : 19,
  estimate: 0, projecttimeactual: 0, ...extra,
});

const contoso = { id: 9001, name: 'Contoso Ltd' };
const fabrikam = { id: 9002, name: 'Fabrikam Inc' };
const northwind = { id: 9003, name: 'Northwind Traders' };
const sparkhound = { id: 9000, name: 'Sparkhound (Internal)' };
const tailspin = { id: 9004, name: 'Tailspin Toys' };

const projects = [
  t(5001, 'M365 Tenant Migration', contoso, 14, 0, { estimate: 120 }),
  t(5002, 'Discovery & Assessment', contoso, 10, 5001, { user_id: 8001 }),
  t(5003, 'Mailbox Migration', contoso, 12, 5001, { user_id: 7102 }), // Sam + contractor Drew
  t(5004, 'Cutover & Hypercare', contoso, 10, 5001),

  t(5010, 'Network Refresh', fabrikam, 11, 0, { estimate: 80 }),
  t(5011, 'Site Survey', fabrikam, 12, 5010),
  t(5012, 'Firewall Configuration', fabrikam, 12, 5010),

  t(5020, 'Azure Landing Zone', northwind, 10, 0, { estimate: 200 }),
  t(5021, 'Architecture & Design', northwind, 10, 5020),
  t(5022, 'Build & Deploy', northwind, 13, 5020),
  t(5023, 'Documentation', northwind, 14, 5020, { user_id: 8002 }),
  t(5024, 'Network Cabling', northwind, 1, 5020, { user_id: 7101 }), // contractor only (agent 1 = Unassigned)
  t(5025, 'Wireless Survey', northwind, 1, 5020, { user_id: 7102 }), // contractor only

  t(5030, 'Internal Training', sparkhound, 11, 0),
  t(5031, 'Certification Study', sparkhound, 10, 5030),
  t(5032, 'Lunch & Learn Prep', sparkhound, 12, 5030),

  t(5040, 'Data Center Exit', tailspin, 14, 0, { estimate: 300 }),
  t(5041, 'Server Inventory', tailspin, 13, 5040),
  t(5042, 'Rack & Stack', tailspin, 1, 5040, { user_id: 7101 }), // contractor only
];

module.exports = { agents, users, projects };
