# Official Meta (Facebook) OAuth Configuration Guide

**Product:** Hammad Jatt Bot V4.1  
**Applies to:** Windows installer `HammadJattBot-V4.1-Setup.exe`, installed app `HammadJattBot.exe`, and the portable/project run.

Hammad Jatt Bot V4.1 connects accounts only through the **official Facebook Login OAuth flow** (authorization code + server-side code exchange + local loopback callback). The app never asks for, accepts, stores or displays a Facebook password, session cookie, OTP, or raw access token in the UI, API responses or SQLite database.

Out of the box on a fresh PC the app reports an honest **"not configured"** state until you add your own Meta app credentials. No account is marked Authenticated without a completed OAuth exchange against Meta.

---

## 1. What you need

1. A Meta app created in the Meta for Developers console with the **Facebook Login** product added.
2. The app's **App ID** and **App Secret**.
3. The redirect URI registered in that Meta app under **Facebook Login → Settings → Valid OAuth Redirect URIs**:
   `http://localhost:7788/auth/facebook/callback`
   (or another `http://localhost:<port>/...` / `http://127.0.0.1:<port>/...` URI that you also put in the config below; the port must be above 1024).
4. Internet access on this PC for the system-browser sign-in and the backend's server-to-server code exchange with `graph.facebook.com`.

---

## 2. Step-by-step Meta Developer app setup

The exact Meta dashboard layout can change; these are the settings this build expects.

1. Sign in at <https://developers.facebook.com/apps> and choose **Create App**.
   - Select the app type/use case that includes **Facebook Login** (for example "Other" → "Business", or a consumer/business use case that lets you add Facebook Login). Give it a name and your contact email.
2. Open the new app's dashboard and add the **Facebook Login** product if it is not already present.
3. Go to **App Settings → Basic** and copy:
   - **App ID** (digits only)
   - **App Secret** (click *Show*; keep it private)
4. Go to **Facebook Login → Settings** and in **Client OAuth Settings → Valid OAuth Redirect URIs** add:
   `http://localhost:7788/auth/facebook/callback`
   Save changes. The URI must match the configured `redirectUri` exactly, including scheme, host, port, path and no trailing slash.
5. **Permissions / scopes used by this build:** only `public_profile`. The app requests no publishing, Marketplace, Pages, groups, or messaging permissions. If you want to use any additional Meta API permission in the future, Meta requires the matching access level and **App Review / Advanced Access** approval for that permission; do not add scopes to the config expecting them to be granted automatically — this build's OAuth request is fixed to `public_profile`.
6. **App modes:**
   - **Development mode** is enough for your own testing: accounts with an Administrator, Developer or Tester role on the Meta app can complete Facebook Login. Add testers under **App Roles → Roles** if needed.
   - **Live mode** makes the app available to people who do not have a role on the app. Meta requires the app to be complete for its use case (for example privacy policy URL, app icon, data-use/verification requirements shown in the dashboard) before it can be switched live. Check the dashboard's "App Mode" requirements.
   - A live Meta login cannot be verified in this project build; see section 9.
7. **Graph API version:** the app's default is `v23.0` and can be changed in the config. Meta periodically retires Graph API versions and its current Login docs may show a newer version; before live testing, check the version supported by your Meta app / Graph API Explorer and set `graphVersion` (or `FACEBOOK_GRAPH_VERSION`) if needed. OAuth dialog, code exchange and long-lived token exchange all use the configured version.
8. Optional: configure Deauthorize / Data Deletion callbacks in the Meta app only if you need them. They are not required for this local desktop login.

> Security: never paste your App Secret, Facebook password, session cookies or access tokens into chat, source code, `index.html`, the SQLite database, or a public repository. Keep `facebook.json` out of version control and share it only with the backend process on this PC.

---

## 3. Where to put the credentials

Credentials stay on this PC and are read **only by the backend process**. They are never returned by any API/IPC response and never displayed in the dashboard. Never enter raw cookies or passwords anywhere in this app.

### Option A — JSON file (recommended for the installed app)

Create `auth\facebook.json` inside the **app data folder**:

| Mode | Data folder / config path |
| --- | --- |
| Installed app (`HammadJattBot.exe`) | `%APPDATA%\Hammad Jatt Bot V4.1\data\auth\facebook.json` |
| Project / portable run | `<project>\data\auth\facebook.json` |

```json
{
  "appId": "1234567890123456",
  "appSecret": "your-meta-app-secret",
  "redirectUri": "http://localhost:7788/auth/facebook/callback",
  "graphVersion": "v23.0"
}
```

A wrapper object `{ "facebook": { ... } }` is also accepted. Alternative key names `app_id`, `app_secret`, `redirect_uri`, `redirectURL`, `graph_version`, `version` are recognised.

If you run the app with a custom `HJBOT_DATA_DIR`, the installed-app path is `<HJBOT_DATA_DIR>\auth\facebook.json` instead. You can also set `HJBOT_AUTH_CONFIG` to an explicit JSON file path (checked first).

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

`<project>\config.json` is also checked (useful for development). **Do not ship `config.json` or `facebook.json` with real secrets inside the installer, a ZIP, or Git.**

Validation rules (`auth.status` → `missing` / `issues`):

- `appId`: 5–25 digits.
- `appSecret`: at least 8 characters.
- `redirectUri`: `http://localhost:<port>/...` or `http://127.0.0.1:<port>/...` only, no embedded credentials.
- `graphVersion`: `vN.N` (for example `v23.0`).

The redirect URI must use a **port above 1024** on Windows (for example `7788`). If another program is using that port, sign-in fails with `AUTH_PORT_BUSY`; change the port here and in the Meta app settings.

---

## 4. How the sign-in flow works

1. Open the dashboard and click **Open Account Connection Window** (the separate Account Connection window), or use **Cookies Management → Authentication Account**.
   - The connection window calls `auth.status` and shows either an official-sign-in-ready banner or an honest not-configured message listing the missing fields.
   - Local accounts start as **Not Authenticated** and **Cookie Status: Not Stored**.
2. Press **Official Login** on an account (or **Connect via Official Login** at the top — it starts the flow when exactly one account is waiting).
   - Backend: `auth.start { accountId, accountName?, username? }`.
   - The backend starts a temporary loopback HTTP listener on the redirect URI's host/port, creates a one-time `state` value and a session (10-minute TTL), and opens `https://www.facebook.com/<graphVersion>/dialog/oauth?...` in the **system browser** (`shell.openExternal` in Electron, default browser in Node server mode).
   - The OAuth dialog requests only `public_profile`.
   - If not configured, `auth.start` fails with HTTP 503 `AUTH_NOT_CONFIGURED` and explains what is missing. The account stays **Not Authenticated** and the error is shown.
3. The user signs in on Facebook's own page and grants/declines the requested permission.
4. Facebook redirects the browser to the local callback (`http://localhost:7788/auth/facebook/callback?code=...&state=...`).
   - The backend rejects unknown/expired/reused `state` values, handles `error=access_denied` as "cancelled or denied", and never logs the code or tokens.
   - The authorization code is exchanged **server-side** with `client_secret` at `POST https://graph.facebook.com/<version>/oauth/access_token`.
   - The backend attempts the long-lived token exchange (`grant_type=fb_exchange_token`) and loads `/me?fields=id,name&appsecret_proof=...` for the profile id and display name.
   - The browser gets a small local HTML confirmation page and can be closed.
5. The connection window/dashboard polls `auth.poll { sessionId }` every 1.5 s (up to ~10 minutes):
   - `pending` → `exchanging` → `completed` / `failed` / `cancelled`.
   - On `completed`: the token is stored **encrypted** in the local vault and the account record is marked **Authenticated** with the profile name and timestamp. Cookie Status remains **Not Stored**.
   - On `failed` / `cancelled` / timeout: the honest error is shown, `auth.cancel` is sent after timeout, and the account stays **Not Authenticated**.
6. **Disconnect** calls `auth.disconnect { accountId }`, which deletes the encrypted token record and the backend account entry, then resets the account to **Not Authenticated**.

On every status refresh the UI calls `auth.status` and reconciles local account status with backend records: only accounts confirmed by the backend stay Authenticated.

---

## 5. Where tokens are stored and what is exposed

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
- The Account Connection window is sandboxed/context-isolated, has its own frozen preload bridge (`window.hjConnection`), is restricted to `auth.status/start/poll/cancel/disconnect`, and rejects dashboard-only IPC operations with `FORBIDDEN`.
- The optional **Import Cookies** section at the bottom of the connection window is metadata-only for supported secure integrations; raw cookie/session data is rejected and never stored. There is no authentication bypass or unauthorized session-cookie reuse.

---

## 6. Official Meta API scope for Marketplace publishing (verified against Meta docs)

This is important for expectations. Meta's official Marketplace Platform documentation documents **only the Marketplace Partnerships program**, intended for **eligible third-party partners** distributing partner inventory on Facebook Marketplace in certain countries:

- **Marketplace Partner Item API** — product catalog item operations on a partner catalog:  
  `POST /v20.0/{product-catalog-id}/items_batch` with per-product `CREATE`, `UPDATE`, `DELETE` requests (batch size up to 300), plus `GET /v20.0/{product-catalog-id}/check_batch_request_status?handle=...` to check results. Product items require partner fields such as a unique `id`, `title`, `description`, `condition`, `brand`, `price`, `availability`, `link`, `image_link`, `partner_seller_id` and `partner_item_country`.
- **Marketplace Partner Seller API** — seller operations on a partner catalog:  
  `POST /v20.0/{product-catalog-id}/marketplace_partner_sellers_details` with `CREATE`, `UPDATE`, `DELETE` requests, plus `GET /v20.0/{product-catalog-id}/check_marketplace_partner_sellers_status?session_id=...`. Every product needs a matching `partner_seller_id`.

Key limits from the official docs:

- Access is for **eligible Marketplace partners**, not a general/permission-free API. The program page states it "will enable eligible third-party partners to distribute listings on Facebook Marketplace."
- The Partner Item API's documented `partner_item_country` values are European countries (for example AT, BE, DE, DK, ES, FI, FR, IT, NL, PL, SE, and others in that list), and the catalog country must match.
- Meta's official Marketplace Platform docs do **not** document a public Graph API endpoint for an ordinary app or Facebook Login user to publish a personal Marketplace listing. OAuth scopes such as `public_profile` (the only scope this build requests) do not grant Marketplace publishing.
- Publishing via the official partner APIs would require a separate approved partner integration (partner catalog ID, partner credentials, seller/item feed data, country eligibility), which is **not configured or implemented in this build**.

What this build actually does:

- **Auto Listing workflow** prepares a listing from saved Edit Service Data (title, description, price, category, condition, location, images), fills the Marketplace draft in the separate Task in Progress browser window, and stops at **awaiting confirmation**. Publishing happens only after explicit user confirmation.
- **Publishing bridge** (`services/publishingService.js`) is a generic authorized-integration hook, not a direct Meta Marketplace API client. It sends the confirmed listing as JSON to an endpoint you configure in `<dataDir>\auth\publishing.json` (or `HJBOT_PUBLISHING_URL`, `HJBOT_PUBLISHING_TOKEN`, `HJBOT_PUBLISHING_INTEGRATION`), authenticated with the connected account's OAuth token as `Authorization: Bearer <token>` (plus optional `X-Publishing-Token`). If no endpoint is configured it refuses with `PUBLISHING_NOT_CONFIGURED` and does not claim success.
- Tests verified the workflow end to end only against a **local Marketplace fixture**, and the OAuth flow against a **local fake Graph endpoint**. No live Meta account, live Meta app or approved Facebook Marketplace partner integration was configured in this environment. Do not treat the local fixture result as proof of live Facebook Marketplace publishing.

---

## 7. API / IPC quick reference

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
| `PUBLISHING_NOT_CONFIGURED` | 409 | No authorized publishing integration endpoint is configured |
| `PUBLISHING_NOT_AUTHORIZED` | 409 | No completed official authorized connection for the account |

---

## 8. Testing performed

Automated and installer tests (see `WINDOWS10_COMPATIBILITY.md` for the full report):

- `tests/auth.test.js`: unconfigured state reported honestly; `auth.start` returns 503 `AUTH_NOT_CONFIGURED`; full OAuth flow against a local fake Graph endpoint (dialog URL/state, bad-state rejection, server-side code exchange, encrypted vault storage, metadata without token, poll completion, redacted failures, disconnect); denied sign-in, cancellation, provider error redaction, callback port conflict; AES-256-GCM vault round-trip and tamper rejection.
- `tests/electron-smoke.test.js`: real Electron window verifies Account Connection window isolation/guards, raw-cookie rejection, and the honest not-configured state.
- `tests/final-integration.test.js`: connection-window controller security, workflow draft preparation/reuse/refusals, owned-profile Chrome termination.
- `tests/workflow.test.js` / `tests/listings.test.js`: draft preparation, image/location handling, confirmation gate, and publish-only-after-confirm behavior against a local fixture.
- Installer end-to-end test (`tools/test-installer.js`): 67 checks on Windows 10 22H2 x64, including the installed app's Account Connection window and fixture listing workflow.
- **Not tested live:** no real Meta app ID/secret, real Facebook account, or approved Marketplace partner credentials exist in this environment. Live OAuth against facebook.com and live Facebook Marketplace publishing must still be verified manually by you with your own Meta app credentials.

---

## 9. Manual live verification checklist (requires your Meta credentials and a real account)

1. Create/configure the Meta app as in section 2; put credentials in `%APPDATA%\Hammad Jatt Bot V4.1\data\auth\facebook.json` (or set the environment variables) and start `HammadJattBot.exe`.
2. Confirm `auth.status`/the Account Connection window shows **configured/ready**, with `redirectUri` matching Meta's Valid OAuth Redirect URIs, scopes `public_profile`, Graph version as intended, and no secrets displayed.
3. Add a test account in **Account List**, click **Official Login**, complete Facebook sign-in in the system browser, and confirm the local confirmation page appears.
4. Confirm the account becomes **Authenticated** with profile name/id, Cookie Status stays **Not Stored**, the encrypted vault file is created under `%APPDATA%\Hammad Jatt Bot V4.1\data\auth\vault\`, and `accounts.json` contains no token.
5. Click **Disconnect** and confirm the vault/account entry is removed and the account returns to **Not Authenticated**.
6. Save an Edit Service Data item with title, description, price, category, condition, location and at least one image; run Auto Listing and confirm the Task in Progress window reaches **awaiting confirmation** without publishing anything.
7. Only if you have an authorized publishing integration (your own configured `auth/publishing.json` endpoint or an approved Meta Marketplace partner integration built for that program), confirm publishing after clicking the confirmation button and verify the real result. Without such an integration, `PUBLISHING_NOT_CONFIGURED` is the expected honest result and no listing is published.

Official Meta references:

- Manual Facebook Login flow: <https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow/>
- Marketplace Platform: <https://developers.facebook.com/docs/marketplace/>
- Marketplace Partnerships: <https://developers.facebook.com/docs/marketplace/partnerships/>
- Marketplace Partner Item API: <https://developers.facebook.com/docs/marketplace/partnerships/itemAPI/>
- Marketplace Partner Seller API: <https://developers.facebook.com/docs/marketplace/partnerships/sellerAPI/>
