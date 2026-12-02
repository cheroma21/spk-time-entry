// Authentication. Two modes:
//  - mock:  /login shows a list of Halo agents to "sign in" as (prototype/testing only).
//  - entra: Microsoft Entra ID (Sparkhound M365 credentials) via OIDC authorization-code flow.
// Either way, the session stores the user's email, which is matched to a Halo agent on each request.
const express = require('express');
const crypto = require('crypto');
const config = require('../config');

function createAuthRouter(halo) {
  const router = express.Router();

  if (config.authMode === 'entra') {
    const msal = require('@azure/msal-node');
    const { tenantId, clientId, clientSecret, redirectPath } = config.entra;
    if (!tenantId || !clientId || !clientSecret) {
      throw new Error('AUTH_MODE=entra requires ENTRA_TENANT_ID, ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET');
    }
    const cca = new msal.ConfidentialClientApplication({
      auth: { clientId, clientSecret, authority: `https://login.microsoftonline.com/${tenantId}` },
    });
    const redirectUri = config.baseUrl + redirectPath;
    const scopes = ['openid', 'profile', 'email'];

    router.get('/login', async (req, res, next) => {
      try {
        req.session.authState = crypto.randomUUID();
        const url = await cca.getAuthCodeUrl({ scopes, redirectUri, state: req.session.authState, prompt: 'select_account' });
        res.redirect(url);
      } catch (e) { next(e); }
    });

    router.get(redirectPath, async (req, res, next) => {
      try {
        if (!req.query.code || req.query.state !== req.session.authState) return res.status(400).send('Invalid sign-in response.');
        const result = await cca.acquireTokenByCode({ code: req.query.code, scopes, redirectUri });
        const claims = result.idTokenClaims || {};
        req.session.regenerate((err) => {
          if (err) return next(err);
          req.session.user = {
            email: String(claims.email || claims.preferred_username || '').toLowerCase(),
            name: claims.name || '',
          };
          res.redirect('/');
        });
      } catch (e) { next(e); }
    });
  } else {
    router.get('/login', async (req, res, next) => {
      try {
        const agents = (await halo.listPeople()).filter((a) => !a.disabled);
        const opts = agents.map((a) => `
          <form method="post" action="/login"><input type="hidden" name="email" value="${esc(a.email)}">
            <button class="user"><span class="avatar">${esc(initials(a.name))}</span>
            <span><strong>${esc(a.name)}</strong><small>${esc(a.jobTitle)} · ${esc(a.type === 'contractor' ? a.clientName : a.teams.join(', ') || 'No team')}</small></span></button>
          </form>`).join('');
        res.send(page('Sign in', `
          <p class="lead">Prototype sign-in. In production this page is replaced by Sparkhound Microsoft 365 sign-in.</p>
          ${opts}
          <form method="post" action="/login" class="other">
            <input name="email" type="email" placeholder="Or type any email (to test an unmatched user)" required>
            <button>Sign in</button>
          </form>`));
      } catch (e) { next(e); }
    });

    router.post('/login', express.urlencoded({ extended: false }), (req, res, next) => {
      req.session.regenerate((err) => {
        if (err) return next(err);
        req.session.user = { email: String(req.body.email || '').toLowerCase(), name: '' };
        res.redirect('/');
      });
    });
  }

  router.post('/logout', (req, res) => {
    req.session.destroy(() => res.redirect('/login'));
  });

  return router;
}

/** Resolves req.agent: the signed-in user's Halo person (an agent, or a contractor user), or rejects. */
function requireAgent(halo) {
  return async (req, res, next) => {
    try {
      const user = req.session.user;
      const wantsHtml = req.accepts(['html', 'json']) === 'html' && !req.originalUrl.startsWith('/api');
      if (!user) return wantsHtml ? res.redirect('/login') : res.status(401).json({ error: 'Not signed in' });
      const agent = await halo.findPersonByEmail(user.email);
      if (!agent) {
        const msg = `No active Halo agent or contractor account matches ${user.email}. Ask an administrator to check the email in Halo.`;
        return wantsHtml
          ? res.status(403).send(page('No Halo account', `<p class="lead">${esc(msg)}</p><form method="post" action="/logout"><button>Sign out</button></form>`))
          : res.status(403).json({ error: msg });
      }
      req.agent = agent;
      next();
    } catch (e) { next(e); }
  };
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = (n) => n.split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Sparkhound Time</title><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600&display=swap"><link rel="stylesheet" href="/styles.css"></head>
<body class="auth"><main class="auth-card"><div class="brand"><span class="lockup"><img src="/assets/sparkhound-logo-white.png" alt="Sparkhound" width="584" height="131"><span class="subrow" aria-hidden="true"><span class="rule"></span><span class="subbrand"><span>T</span><span>I</span><span>M</span><span>E</span></span></span></span></div>
<h1>${esc(title)}</h1>${body}</main></body></html>`;
}

module.exports = { createAuthRouter, requireAgent };
