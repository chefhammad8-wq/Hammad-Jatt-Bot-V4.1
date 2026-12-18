# Official Account Authentication — Setup Guide

Hammad Jutt Bot V4.1 Pro Max signs accounts in with the **official Facebook Login OAuth flow** (authorization code + local loopback callback). The app never asks for, accepts, stores or displays a Facebook password, session cookie or raw token.

The backend (`services/officialAuthService.js`) and the dashboard (`Authentication Account` tab in Cookies Management) are fully implemented. Out of the box on a fresh PC the service reports an **honest "not configured" state** until Meta app credentials are added — no account is ever marked Authenticated without a completed OAuth exchange.

---

## 1. What you need

1. A Meta app (Facebook Developer console) with **Facebook Login** enabled.
2. Its **App ID** and **App Secret**.
3. The redirect URI registered in that Meta app's *Facebook Login → Settings → Valid OAuth Redirect URIs*:
   `http://localhost:7788/auth/facebook/callback` (or another `http://localhost:<port>/...` / `http://127.0.0.1:<port>/...` URI that you also put in the config below).
4. Internet access on this PC for the browser sign-in and the server-side code exchange with `graph.facebook.com`.

---

## 2. Where to put the credentials

Credentials stay on this PC and are read **only by the backend process**. They are never returned by any API/IPC response and never displayed in the dashboard.

### Option A — JSON file (recommended for the installed app)

Create the file `auth\facebook.json` inside the **app data folder**:

| Mode | Data folder |
| --- | --- |
| Installed app (`HammadJuttBot.exe`) | `%APPDATA%\Hammad Jutt Bot V4.1 Pro Max\data\auth\facebook.json` |
| Project / portable run | `<project>\data\auth\facebook.json` |

```json
{
  "appId": "1234567890123456",
  "appSecret": "your-meta-app-secret",
  "redirectUri": "http://localhost:7788/auth/facebook/callback",
  "graphVersion": "v23.0"
}
```

A wrapper object `{ "facebook": { ... } }` is also accepted. Alternative key names `app_id`, `app_secret`, `redirect_uri`, `graph_version`, `version` are recognised.

### Option B — environment variables

Set any of these before starting the app/server (they override the file):

| Variable | Meaning |
| --- | --- |
| `FACEBOOK_APP_ID` | Meta App ID (digits) |
| `FACEBOOK_APP_SECRET` | Meta App Secret |
| `FACEBOOK_REDIRECT_URI` | Local callback URI (default `http://localhost:7788/auth/facebook/callback`) |
| `FACEBOOK_GRAPH_VERSION` | Graph API version (default `v23.0`, format `vNN.N`) |
| `HJBOT_AUTH_CONFIG` | Explicit path to a JSON config file (checked first) |

### Option C — project `config.json`

`<project>\config.json` is also checked (useful for development). **Do not ship `config.json` or `facebook.json` with real secrets inside the installer or a ZIP.**

Validation rules (`auth.status` → `missing` / `issues`):

- `appId`: 5–25 digits.
- `appSecret`: at least 8 characters.
- `redirectUri`: `http://localhost:<port>/...` or `http://127.0.0.1:<port>/...` only, no embedded credentials.
- `graphVersion`: `vN.N`.

The redirect URI must use a **port above 1024** on Windows (for example `7788`). If another program is using that port, sign-in fails with `AUTH_PORT_BUSY`; change the port here and in the Meta app settings.

---

## 3. How the sign-in flow works

1. In the dashboard open **Cookies Management → Authentication Account**.
   - The status banner calls `auth.status` and shows either "Official Facebook sign-in is ready (…)` or an honest not-configured message listing the missing fields.
   - Local accounts start as **Not Authenticated** and **Cookie Status: Not Stored**.
2. Press **Official Login** on an account (or **Connect via Official Login** at the top — it starts the flow when exactly one account is waiting).
   - Backend: `auth.start { accountId, accountName?, username? }`.
   - The backend starts a temporary loopback HTTP listener on the redirect URI's host/port, creates a one-time `state` value and a session (10-minute TTL), and opens `https://www.facebook.com/<graphVersion>/dialog/oauth?...` in the **system browser** (`shell.openExternal` in Electron, default browser in Node server mode).
   - If not configured, `auth.start` fails with HTTP 503 `AUTH_NOT_CONFIGURED` and explains what is missing. The dashboard leaves the account **Not Authenticated** and shows the error.
3. The user signs in on Facebook's own page (and grants `public_profile`).
4. Facebook redirects the browser to the local callback (`http://localhost:7788/auth/facebook/callback?code=...&state=...`).
   - The backend rejects unknown/expired/reused `state` values, handles `error=access_denied` as "cancelled or denied", and never logs the code or tokens.
   - The authorization code is exchanged **server-side** with `client_secret` at `POST https://graph.facebook.com/<version>/oauth/access_token`.
   - The backend attempts the long-lived token exchange (`grant_type=fb_exchange_token`) and loads `/me?fields=id,name&appsecret_proof=...` for the profile id and display name.
   - The browser gets a small local HTML confirmation page and can be closed.
5. The dashboard polls `auth.poll { sessionId }` every 1.5 s (up to ~10 minutes):
   - `pending` → `exchanging` → `completed` / `failed` / `cancelled`.
   - On `completed`: the token is stored **encrypted** in the local vault and the account record is marked **Authenticated** with the profile name and timestamp. The dashboard updates the account's Authentication status, Last Checked and shows the Disconnect button.
   - On `failed` / `cancelled` / timeout: the dashboard shows the honest error, sends `auth.cancel` after timeout, and the account stays **Not Authenticated**.
6. **Disconnect** calls `auth.disconnect { accountId }`, which deletes the encrypted token record and the backend account entry, then resets the dashboard account to **Not Authenticated**.

On every `Authentication Account` view / status refresh the dashboard calls `auth.status` and reconciles local account status with backend records: only accounts confirmed by the backend stay Authenticated; backend accounts not present locally are reset to Not Authenticated.

---

## 4. Where tokens are stored and what is exposed

| Item | Location / behaviour |
| --- | --- |
| Encrypted token | `<dataDir>\auth\vault\<sha256(provider:accountId)>.json` |
| Encryption | AES-256-GCM, random 12-byte IV per write, key = 32 random bytes in `<dataDir>\auth\vault\.vault-key` (mode `0600` on POSIX) |
| Account metadata | `<dataDir>\auth\accounts.json` — account id, provider, provider user id, display name, username, status, timestamps, token expiry. **No token.** |
| API/IPC responses | Never include `appSecret` or access tokens. `auth.status` returns `{ provider, configured, missing, issues, configSource, redirectUri, graphVersion, scopes, setupFile, accounts }`. |
| Logs / activity | Actions `official_login_started`, `official_login_completed`, `official_login_failed`, `official_login_denied`, `official_login_disconnected` (category `auth`). Error messages are redacted (`token=`, `access_token=`, `secret=`, `code=`, `state=` replaced). |
| Source tree | The app never stores credentials in `index.html` or the SQLite database. |

Security properties enforced by the backend and tests:

- State parameter: 48 hex characters (24 random bytes), single-use, bound to one session, expires after 10 minutes.
- The dashboard/API accepts only an `accountId` (not raw tokens/cookies); `accountName`/`username` reject credential-like text containing `=` or `;`.
- `auth.poll` returns only session status and public profile info (`providerUserId`, `name`), never tokens.
- Callback server accepts `GET` only on the configured path, responds `404` elsewhere, `400` for invalid state, and closes itself after completion/cancel/idle.
- `officialAuthService.close()` cancels pending sessions and closes the callback listener on app shutdown.

---

## 5. API / IPC quick reference

Operations (see `API_DOCUMENTATION.md` for full payloads): `auth.status`, `auth.start`, `auth.poll`, `auth.cancel`, `auth.disconnect`.

HTTP routes: `GET /api/auth/status`, `POST /api/auth/start`, `POST /api/auth/poll`, `POST /api/auth/cancel`, `POST /api/auth/disconnect`.

Auth-specific errors:

| Code | HTTP | Meaning |
| --- | --- | --- |
| `AUTH_NOT_CONFIGURED` | 503 | Missing/invalid Meta credentials or redirect URI |
| `AUTH_PORT_BUSY` | 409 | Callback port already in use |
| `AUTH_PORT_DENIED` | 403 | Windows denied binding the callback port (use a port > 1024) |
| `AUTH_CALLBACK_FAILED` | 500 | Callback listener could not start |
| `AUTH_OPEN_FAILED` | 500 | System browser could not be opened |
| `AUTH_SESSION_NOT_FOUND` | 404 | Unknown/expired session id |
| `AUTH_VAULT_ERROR` | 500 | Encrypted token could not be removed on disconnect |

---

## 6. Testing performed

- `tests/auth.test.js` (4 tests, passing):
  1. Unconfigured state is reported honestly; `auth.start` returns 503 `AUTH_NOT_CONFIGURED`; HTTP route returns the same code; inputs validated.
  2. Full OAuth flow against a local fake Graph endpoint: system-browser opener receives the Facebook dialog URL with `state`, callback rejects bad state, valid callback exchanges the code server-side, token stored encrypted + account marked Authenticated, `auth.poll` complete, public responses contain no token/secret, failed exchange redacts tokens, `auth.disconnect` removes the vault record.
  3. Denied sign-in, cancellation, provider error redaction and callback port conflicts (`AUTH_PORT_BUSY`) handled safely.
  4. `SecureStore` AES-256-GCM round-trip, tamper rejection (auth tag), unsafe record names rejected.
- `tests/electron-smoke.test.js` verifies the dashboard Authentication Account UI in a real Electron window: honest not-configured banner ("Missing: App ID, App Secret"), Official Login click leaves the account **Not Authenticated** with Cookie Status **Not Stored**, error message shown and no session polling started.
- **Not tested with real Meta credentials**: this project contains no Meta app ID/secret, so a live login against facebook.com was not performed. Add your own credentials as shown above to use the live flow.
