# Hammad Jatt Bot V4.1 — Windows 10 x64

Standalone Windows desktop application built with Electron, Node.js and SQLite. Per-user installer, no admin rights required.

## Downloads

- `HammadJattBot-V4.1-Setup.exe` (110.72 MB) — Windows 10/11 x64 installer
- `HammadJattBot-V4.1-SHA256SUMS.txt` — SHA-256 checksum

Installer SHA-256: `c2358029500030bb0a8a8f5b0dd8edf790deb3d66394e4c48c4828cab14d6a8a`

## What's new in this build — Final Integrated Automation

- Restored the existing Board Pro dashboard with seven sections: **Dashboard, Edit Service Data, Cookies Management, Account List, Statistics, Settings, About** (no CSV import/export, no duplicate listing forms).
- **Edit Service Data** restored with all fields: Title, Description, Price, Category, Condition, Images and Location. Saved services are persisted in the local SQLite backend, can be edited/deleted with confirmation, and are offered in the Auto Listing workflow (prepared title/description, saved price/category/condition, images).
- **Account Connection** is now a separate window attached to the main dashboard (`Open Account Connection Window`). It supports official Facebook Login (OAuth) only, keeps tokens encrypted in the local AES-256-GCM vault, never displays secrets, keeps Cookie Status "Not Stored", blocks dashboard-only IPC operations, and keeps the optional **Import Cookies** section clearly separated at the bottom for supported secure integrations (account metadata only; raw cookies/session tokens are rejected and never stored; no authentication bypass or unauthorized session-cookie reuse).
- **Automatic Listing Workflow** from saved Edit Service Data: after an authorized official connection and user activation, the app retrieves the saved service, prepares the listing title/description, selects the saved price and category, attaches the saved images, prepares a real draft, shows progress in Task in Progress, and requires explicit user confirmation in the Task in Progress window before publishing through supported integrations. Unsafe starts (unauthenticated account, already published listing, incomplete service, workflow already running) are refused with honest errors.
- **Separate Task in Progress browser window** attached to the main dashboard shows account status, current task, listing progress, completed listings, pending listings, errors and the review-before-publish confirmation gate. The incorrect extra listing input boxes were removed from Task in Progress — listing inputs exist only in the main dashboard, while the Task in Progress window keeps just the browser toolbar, task/progress panels and publish confirmation.
- **Chrome Profile Management** restored with Chrome Profiles, Select All Open, Open Selected and Close All, plus confirmation before deleting profiles. Close Selected / Close All only terminate processes using application-owned profile folders; personal Chrome data is never touched.
- **Final testing** performed on Windows 10 22H2 x64: 11 automated test files pass (including real Electron smoke: 28 steps) and the installer end-to-end test passes all 67 checks (silent install, packaged app launch, Edit Service Data UI, separate Account Connection window, separate Task in Progress window, real listing workflow with confirmation gate, uninstall). The workflow was verified against a local Marketplace fixture, not live Facebook (no real Meta credentials are configured in this build).
- Automation/Listing Task choices remain `Prepare Listing Drafts` and `Ultra Listing 100 Max` (hard cap 100).
- Application/product name: **Hammad Jatt Bot V4.1**.

## Install

1. Run `HammadJattBot-V4.1-Setup.exe`.
2. The installer is unsigned, so Windows SmartScreen may show **More info → Run anyway**.
3. Launch from the **Hammad Jatt Bot V4.1** Desktop or Start Menu shortcut.

Install location: `%LOCALAPPDATA%\Programs\HammadJattBot`
User data: `%APPDATA%\Hammad Jatt Bot V4.1\data` and `...\logs` (preserved on uninstall).

Silent install / uninstall: `HammadJattBot-V4.1-Setup.exe /S`, `Uninstall.exe /S`.
