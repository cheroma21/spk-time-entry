# Sparkhound Time

Internal weekly timesheet for Sparkhound (planned host: `time.sparkhound.com`). Users sign in with their Sparkhound credentials, are matched to their HaloPSA agent, enter hours and notes against the Halo projects they're assigned to, and submit. Submitting pushes each entry to Halo as a time-entry Action on the project or task.

The layout and behavior follow Clockify's timesheet module: a weekly grid with task rows and day columns, autosave, "Add new row", "Copy last week", and per-cell notes. There's no timer. Styling follows the Sparkhound 2025 brand guidelines, and the header uses the same Sparkhound logo lockup as the Sparkhound Process build, with "TIME" under the wordmark.

Rules for entering time:
- Time goes against a **task** (a Halo ticket under a project), never the project as a whole.
- **Every entry needs a note.** Typing hours into an empty day opens the note box, and the time isn't saved until a note is added. The server enforces this too.
- "Copy last week" copies last week's tasks, hours and notes onto the same weekdays, ready to edit before submitting.

## Quick start (prototype mode, no Halo connection needed)

```bash
npm install
cp .env.example .env      # defaults: AUTH_MODE=mock, HALO_MODE=mock
npm start                 # http://localhost:3000
npm test                  # API tests against the mock Halo
```

In mock mode:

- **Sign-in**: `/login` lists the fictional Halo agents from `server/halo/fixtures.js`. Click one to sign in as that person, or type any other email to see the "no matching Halo agent" screen.
- **Halo**: no network calls are made. Every request the app would send to Halo is written to `data/halo-outbox.json` and shown on the **Halo outbox** page, with the full payload.
- **Testing a failed push**: put `#fail` in a cell's note. The mock rejects that entry so you can see per-entry errors and **Retry submit**.

Mock users worth trying:

| User | What they can do |
|---|---|
| Sam Patel | Regular user. Sees only their 3 assigned projects and can't act for anyone else. |
| Jordan Lee | In the *Project Managers* Halo team, so can enter time for any active agent. |
| Taylor Brooks | Owns two projects, so can enter time for those projects' members, on those projects only. |
| Alex Rivera | Assigned across several projects, and owns one. |

### Shareable browser demo

`npm run build:demo` writes `dist/time-demo.html`: one self-contained page that runs the same API handlers (`server/api.js`), Halo service and timesheet logic in the browser, with no server needed. Data is kept in that browser's localStorage, and the sign-in screen has a "Reset demo data" link.

## How it works

```
Browser (public/)  ──►  Express (server/index.js)
                          ├─ auth/          mock login  |  Microsoft Entra ID (OIDC)
                          ├─ timesheets.js  validation, locking, submit/retry
                          ├─ store.js       JSON file store (data/timesheets.json)
                          └─ halo/service.js  ── transport-mock.js  (fixtures + outbox)
                                              └─ transport-live.js  (HaloPSA REST + OAuth)
```

`halo/service.js` holds all the Halo logic: agent matching, grouping projects with their tasks, assignment filtering, proxy permissions, and building the Action payload. Mock and live mode run the same code. Only the transport underneath changes, and the mock returns the same JSON shapes as the live API, so prototype testing exercises the real mapping.

### Halo endpoints used

| Purpose | Call |
|---|---|
| Token | `POST {HALO_AUTH_URL}/token` (client_credentials) |
| Match the signed-in user | `GET /api/Agent`, matched on `email` (disabled agents are refused) |
| Projects and tasks | `GET /api/Projects?open_only=true&pageinate=true`. Tasks are tickets with `parent_id`/`main_project_id`. |
| Push time | `POST /api/Actions` with `ticket_id`, `who_agentid`, `timetaken`, `note`, `actionarrivaldate`, `actioncompletiondate`, `outcome`/`outcome_id`, `hiddenfromuser` |

A person sees a project only if at least one of its tasks is assigned to them (`agent_id` on the task ticket), and under it **only their assigned tasks**. When a PM enters time for someone, they see that person's tasks. Owning a project (`agent_id` on the project ticket) doesn't by itself make it appear, but it does grant proxy rights, as described below. Each time entry is posted to the task's ticket.

> **Contractors (to do):** assignment is bound to the ticket's Halo `agent_id`. Contractors aren't Halo agents. Today they're recorded in the **"on behalf of"** field on project tickets, so they won't see any projects in this app. Before contractors use it, we need to either bind assignment to that field (or a different one) or add dedicated contractor fields on project and task tickets, and let contractor sign-ins resolve to that identity. See the `TODO(contractors)` note in `server/halo/service.js`.

### Entering time on behalf of others

A user can pick a teammate from the **Teammate** dropdown if any of these apply:

- their email is in `PROXY_ADMIN_EMAILS`: any active agent
- they belong to a Halo team listed in `PROXY_HALO_TEAMS` (default `Project Managers`): any active agent
- they own a Halo project (`PROJECT_OWNERS_CAN_PROXY=true`): only that project's members, and only on projects they own

Proxy entries are recorded against the teammate's Halo agent. The note gets the line `[Entered by <name> on behalf of <name>]`, and the timesheet records who submitted it.

### Submitting

The button reads **Submit for approval**. There's no approver step in the app yet: submitting sends the entries straight to Halo.

- Each entry is posted to Halo individually. Entries that succeed are marked ✓ and locked.
- Failed entries are shown in red with Halo's error message. They stay editable and can be retried. Entries already sent are never sent twice.
- Once everything has gone through, the week becomes read-only.

## Going live

1. **Halo API application**: in Halo, go to Config > Integrations > HaloPSA API > New, choose *Client ID and Secret (Services)*, set the agent to log in as, and give it the `all` scope (or read tickets/agents plus edit tickets). Fill in the `HALO_*` values in `.env` and set `HALO_MODE=live`.
2. **Time-entry outcome**: find the outcome ID for time entries (Config > Tickets > Actions) and set `HALO_TIME_OUTCOME_ID`.
3. **Check the Action fields** against your tenant. Post one test entry and confirm the time shows against the right agent. Halo versions differ on whether `who_agentid` or `agent_id` sets "who", so the app sends both (see `buildAction` in `server/halo/service.js`).
4. **Sparkhound sign-in**: register an app in Entra ID with the redirect URI `https://time.sparkhound.com/auth/callback`, create a client secret, fill in the `ENTRA_*` values, and set `AUTH_MODE=entra`. Users are matched to Halo agents by their M365 email/UPN, so Halo agent emails must match.
5. **Before production**:
   - Replace the JSON file store (`server/store.js`) with a real database.
   - Use a shared session store (express-session's MemoryStore is single-instance only).
   - Set a strong `SESSION_SECRET` and serve over HTTPS.
