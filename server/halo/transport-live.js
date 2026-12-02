// Live transport: HaloPSA REST API using OAuth2 client credentials.
// Create an API application in Halo (Config > Integrations > HaloPSA API) with
// "Client ID and Secret (Services)" auth, log in as an agent with permission to read
// agents/projects and add actions, and grant the "all" scope (or read:tickets edit:tickets read:agents).

class LiveTransport {
  constructor(cfg) {
    this.mode = 'live';
    this.cfg = cfg;
    this.token = null;
    this.tokenExpires = 0;
    for (const k of ['apiUrl', 'authUrl', 'clientId', 'clientSecret']) {
      if (!cfg[k]) throw new Error(`HALO_MODE=live requires HALO_${k.replace(/[A-Z]/g, (c) => '_' + c).toUpperCase()}`);
    }
  }

  async _getToken() {
    if (this.token && Date.now() < this.tokenExpires - 60_000) return this.token;
    const url = new URL(`${this.cfg.authUrl}/token`);
    if (this.cfg.tenant) url.searchParams.set('tenant', this.cfg.tenant);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: this.cfg.clientId,
        client_secret: this.cfg.clientSecret,
        scope: this.cfg.scope,
      }),
    });
    if (!res.ok) throw new Error(`Halo auth failed: ${res.status} ${await res.text()}`);
    const json = await res.json();
    this.token = json.access_token;
    this.tokenExpires = Date.now() + (json.expires_in || 3600) * 1000;
    return this.token;
  }

  async _request(method, p, { query, body } = {}) {
    const url = new URL(this.cfg.apiUrl + p);
    for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, String(v));
    const res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${await this._getToken()}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`Halo ${method} ${p} failed: ${res.status} ${text.slice(0, 500)}`);
      err.status = res.status;
      throw err;
    }
    return text ? JSON.parse(text) : null;
  }

  get(p, query) { return this._request('GET', p, { query }); }
  post(p, body) { return this._request('POST', p, { body }); }
}

module.exports = LiveTransport;
