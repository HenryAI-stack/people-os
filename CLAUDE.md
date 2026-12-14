# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

**PeopleOS** — a lightweight, single-user "People Leader" hub for tracking direct reports,
1:1s/interview notes, follow-ups, a monthly accomplishments log, and a work-schedule/holiday
calculator. It has no backend server and no database: it's a static React SPA that
authenticates one allow-listed Google account and reads/writes its own data straight to a
private GitHub repo via the GitHub Contents API, encrypting every record client-side first.

It's the second app in this pattern (the first is `recruit-os`) and shares the same
architecture: Firebase Auth for identity only, GitHub-repo-as-database, GitHub Pages for
hosting, GitHub Actions for CI/CD. One GitHub Actions cron job also emails a monthly
accomplishments summary (server-side, via Resend).

## Stack

- React 18 + Vite 5, `@vitejs/plugin-react`
- `react-router-dom` v6, mounted with `HashRouter` in `src/main.jsx` (required — GitHub Pages
  has no server-side routing)
- `firebase` v10 — **Authentication only**, not used for data storage
- `crypto-js` — AES-256 encryption of every record before it leaves the browser (passphrase
  mode: `CryptoJS.AES.encrypt(json, secret)`)
- `date-fns`
- `exceljs` — builds the Work Schedule's `.xlsx` export; dynamically imported (own chunk),
  never in the main bundle
- `docx` — builds the Settings page's "Export for Copilot" Word file; dynamically imported
  inside `copilotExport.js` (own chunk), never in the main bundle
- `pdfkit` — builds the Work Schedule email's `.pdf` attachment; only ever imported from
  `scripts/send-schedule-email.mjs` (a CI-only script), so despite being a normal
  `dependencies` entry it never reaches the browser bundle at all
- No CSS framework — plain `src/styles.css` with CSS custom properties for theming
- Installable **PWA** (manifest + hand-rolled service worker, no `vite-plugin-pwa`/workbox) with
  a phone layout at ≤760px — see "PWA / mobile" under Architecture
- No test runner and no linter are configured in this repo
- Two Node scripts under `scripts/` (`send-accomplishments-email.mjs`,
  `send-schedule-email.mjs`) run in CI only, not bundled into the app; they depend on
  `crypto-js`/`exceljs`/`pdfkit` and Node 22's global `fetch`

## Architecture

```
Browser (React SPA)
   ├── Google Login  → Firebase Authentication (identity check only)
   ├── Read/write    → GitHub Contents API → private data repo (AES-256-encrypted JSON)
   ├── AI features   → Vercel AI proxy (ai-proxy/) → OpenRouter (OpenAI-compatible);
   │                    straight from the browser only when VITE_AI_PROXY_URL is unset
   ├── Outlook sync  → Microsoft Graph API, called directly from the browser
   ├── "Send email now" → dispatches a GitHub Actions workflow (no mail key in the bundle)
   └── Deploy        → GitHub Actions → GitHub Pages
```

- **Auth**: `src/lib/auth.js` wraps Firebase `signInWithPopup` and hard-checks
  `result.user.email` against `VITE_ALLOWED_EMAIL`, signing the user back out and throwing
  `ACCESS_DENIED` if it doesn't match. This is a single-user app by design — one hardcoded
  allowed email, not a domain allowlist. For the installed PWA, `loginWithGoogle` falls back to
  `signInWithRedirect` when the popup is unsupported (`POPUP_UNSUPPORTED` codes such as
  `auth/popup-blocked`); `completeRedirectLogin()` (called once from `App.jsx` on mount) finishes
  that flow with the same email check, and `onAuth` itself also drops/signs out any non-allowed
  user, so the check holds whichever path produced the session. Popup stays the default — the
  redirect flow is unreliable on iOS Safari (third-party-storage partitioning between
  github.io and the Firebase `authDomain`), so don't flip the default to redirect.
- **PWA / mobile**: installable from the phone's browser. `public/manifest.webmanifest` (all
  paths relative, deliberately no `id`, so nothing in it depends on the repo name) + icons in
  `public/icons/` (`icon.svg` is the source; the PNGs were rendered from it once) + iOS meta tags
  in `index.html` (`viewport-fit=cover`, `apple-mobile-web-app-capable`/`-title`, deliberately
  no status-bar style — see below, `%BASE_URL%` hrefs).
  The service worker is **generated at build time**: the `serviceWorker()` plugin in
  `vite.config.js` reads `src/sw-template.js`, injects this build's **entire** JS/CSS file list,
  lazily-loaded chunks included (exceljs too, ~270KB gz), plus `./`, the manifest and icons. Don't
  exclude chunks again. An installed app keeps running its cached version until "Reload", and every
  deploy replaces all hashed files on Pages (the exceljs chunk's hash changes between builds even
  when its code doesn't), so an un-precached chunk 404'd and the user saw "Failed to fetch
  dynamically imported module: exceljs.min-….js". `pwa.js`'s `recoverFromStaleBuild()` is the
  safety net for any remaining case (versions installed before this fix, plain tabs left open
  across a deploy). It listens for Vite's `vite:preloadError` and moves to the new version: it
  activates a waiting SW after `reg.update()`, otherwise reloads, at most once per 30s via
  sessionStorage, and shows "Switching to it…" through `AppBanners`. **Blank-page fix (Nov 2026):** the SW's install
  precaches with `fetch(..., { cache: 'reload' })` — GitHub Pages serves `max-age=600`, so several
  deploys within 10 minutes let a new SW precache the *previous* `index.html` (from the HTTP cache)
  next to the new build's files; that shell pointed at deleted hashed files and the iPad app/Edge
  showed a blank page. Install also checks that every `assets/…` file the cached shell references
  is in this build's list, else it deletes its cache and fails (the old worker keeps serving).
  Plus an inline ES5 **boot watchdog** in `index.html`: if an `/assets/` script/stylesheet fails to
  load, or `#root` is still empty after 15s, it unregisters the SW, deletes `peopleos-*` caches and
  reloads with `?r=<ts>` (bypasses HTTP cache), at most once per 60s (sessionStorage). The SW versions the cache with a hash of that list + the built `index.html`, and emits
  `dist/sw.js`. It only handles same-origin GETs inside the scope: navigations get the cached
  shell (cache-first → instant, offline-capable launch), other assets cache-first. **Data is
  never cached** — GitHub API/Firebase/OpenRouter/Graph are cross-origin and pass straight
  through, so offline the app opens but shows an offline banner and data errors. Updates: a new
  deploy installs as a *waiting* worker (no auto `skipWaiting`), `src/lib/pwa.js` raises
  `updateReady`, and `App.jsx`'s `AppBanners` shows "new version available — Reload", which
  posts `SKIP_WAITING` and reloads on `controllerchange`; `pwa.js` also calls `reg.update()`
  whenever the app is foregrounded. The SW is registered only in production builds (`npm run
  dev` never registers it). `pwa.js` also captures `beforeinstallprompt` for the Settings page's
  "Install on your phone" card (`InstallCard`), which falls back to iOS/Android instructions.
  Phone layout (all in `styles.css`, `@media (max-width: 760px)`): a sticky `.mobile-topbar`
  with ☰ opens the **same** `Sidebar` as an off-canvas drawer (`.app-shell.nav-open`, backdrop,
  closes on nav tap). The desktop collapse preference is ignored there, which is why `WorldClock`
  is hidden by CSS (`.sidebar.collapsed .world-clock`) instead of returning `null`. List rows
  wrap: put action buttons in a `.row-actions` container (and the title+actions line of
  column-style rows in `.row-head`) so they drop to their own line on phones instead of
  squeezing the text. The Work Schedule month grid becomes a one-column day list
  (`.ws-day-wd` weekday and `.ws-hol-name` holiday labels show only in list mode) — driven by
  a **container query** (`@container wscal (max-width: 999px)` on `.ws-center-block`), not the
  760px media query, so it also kicks in on ~1280px laptops with the sidebar expanded, where
  the 7 columns would be too narrow to show names. The grid itself is
  `repeat(7, minmax(0, 1fr))` (plain `1fr` refused to shrink below the name chips and pushed
  Sunday off-screen), and `.main:has(.ws-calendar)` lifts `.main`'s 1100px max-width on that page
  so the grid gets the full window. Six vertical separator lines run between the weekday columns
  through the whole calendar (on request): `.ws-col-lines`, an absolutely positioned overlay grid
  with the same columns and `--ws-gap` (absolute, so it takes no grid cell), each column but Sunday
  drawing a line in the middle of its gap; hidden in list mode. A line under the weekday names
  (`.ws-day-header` border-bottom, pulled half a gap into each neighbour gap; `.is-first`/`.is-last`
  stop at the edges — classes, not `:first-child`, because `.ws-col-lines` is the grid's first child).
  The **current week** (Mon–Sun around the viewer's local today, `todayDate()`, re-read every 60s) is
  framed in every center's calendar like the Overview's "this month" (on request): `.ws-cur-week`, a
  2px `--accent` border sitting in the middle of the surrounding gaps, plus an 8% accent tint on its
  days (`.ws-cur-week-day`, a `background-image` layer so weekend/holiday colours still show). Like
  `.ws-col-lines` it's absolutely positioned (takes no cell); its grid area comes from `curWeek.style`'s
  `--cw-grid-row`/`--cw-grid-col` (grid) or `--cw-list-row` (list mode, one row per day). The row needs
  an explicit `/ span 1`: an abspos grid item's missing end line means the container edge. Only the
  week's days in the shown month are framed; screen only (`no-print`). Print resets the container (`container-type: normal`) and
  always uses the grid. Inputs are forced
  to 16px on phones (below that, iOS zooms on focus), and `env(safe-area-inset-*)` padding keeps
  content clear of the notch and home indicator.
  **iOS status bar — don't add `apple-mobile-web-app-status-bar-style: black-translucent` back.**
  It draws the page under the status bar, and since iOS 26 the installed app then gets a Liquid
  Glass edge blur over the top ~40pt past the status bar, which no CSS can switch off. That's
  what made the first line blurry on iPad and iPhone. An opaque `body::before` strip behind the
  status bar did *not* help: the blur reaches past it. `index.html` therefore sets no
  status-bar style at all. iOS uses the default opaque bar, tinted from `theme-color` (which
  `App.jsx` switches with the theme), and starts the web view below it, so
  `env(safe-area-inset-top)` is 0. The top-inset rules in `styles.css` (that strip, plus
  `.sidebar`/`.main`/`.overlay`/`.login-screen` padding, at every width) are left in as a
  harmless no-op guard. iOS reads the status-bar style when the app is **added to the Home
  Screen**, so a change to it only shows after removing and re-adding the app.
- **Data**: `src/lib/dataStore.js` is the entire persistence layer. `makeStore(filename)`
  builds a tiny CRUD wrapper (`list` / `upsert` / `remove`) around one JSON file in the data
  repo (e.g. `direct-reports.json`). `upsert`/`remove` re-fetch the file's current SHA first
  (`readCollection(filename, true)`) to avoid 409 conflicts; there's a 60s in-memory read
  cache (`_cache` / `CACHE_TTL`) keyed by filename that writes update in place;
  `list({ fresh: true })` bypasses it. Records get
  `id` (`crypto.randomUUID()`), `createdAt`, `updatedAt` stamped automatically.
- **People handed over from RecruitOS** (on request, Dec 2026): RecruitOS's "Send to PeopleOS" writes
  straight into this data repo with `VITE_ENCRYPTION_SECRET` (Max enters it once in RecruitOS's
  Settings). The person record in `direct-reports.json` gets `source: 'recruit-os'`,
  `recruitCandidateId`, extra `phone`/`mobile`/`address` (shown as chips in `PersonDetail.jsx`) and
  `cv: { path, filename, mimeType, size }`. The CV is a separate file `cvs/<personId>.bin`: raw bytes
  of CryptoJS's OpenSSL output of `[u32 header length][JSON {filename, mimeType}][file bytes]`,
  read by `src/lib/cv.js` (`openCv`: PDF in a new tab, others download) via `dataStore.readFileBytes`.
  recruit-os `src/lib/peopleOs.js` writes that format: change both together. Deleting a person
  also deletes their CV file (`deleteFile`). ReportForm keeps unknown fields, so editing the
  profile doesn't drop them.
- **Encryption**: `src/lib/crypto.js` — `encrypt`/`decrypt` via `CryptoJS.AES` using
  `VITE_ENCRYPTION_SECRET` as the passphrase. **This secret must never change once real data
  exists** — there's no migration path, old data just becomes unreadable. `decrypt` swallows
  failures and returns `null`.
- **AI features**: `src/lib/ai.js` is the one place the app talks to an LLM — a `chat(prompt,
  {maxTokens})` helper that POSTs an OpenAI-compatible chat completion. **With
  `VITE_AI_PROXY_URL` set (the intended setup)** it goes to the Vercel AI proxy (`ai-proxy/`, see
  below) with `Authorization: Bearer <Firebase ID token>` (`auth.currentUser.getIdToken()`, which
  refreshes itself); the OpenRouter key lives only in Vercel. Reason: the company network blocks
  `openrouter.ai` (the old generic "Network error" was that block), and it takes the key out of
  the bundle. Without a proxy URL it falls back to calling OpenRouter
  (`https://openrouter.ai/api/v1/chat/completions`) directly with `VITE_OPENROUTER_API_KEY`.
  A `fetch()` that throws (no response) now reports "Can't reach the AI service (<host>) — may be
  blocked on this network" (or "offline"). With the proxy, 401/403 messages come from the proxy's
  body (sign-in token / account); only direct mode maps 401 to "OpenRouter API key…".
  Model = `VITE_OPENROUTER_MODEL` or the `MODEL` default in `ai.js` (`google/gemini-3.5-flash-lite`);
  the proxy's own `OPENROUTER_MODEL` env var overrides it server-side (no rebuild). **Thinking
  tokens count against `max_tokens`** on OpenRouter: with Gemini 3.x and the prompts' tight limits
  (60–400) the answer got cut off after one bullet (Dec 2026). So `chat()` sends
  `reasoning: { effort: 'minimal', exclude: true }` and `max_tokens = maxTokens + REASONING_HEADROOM`
  (1000; `maxTokens` stays the visible-answer budget); the proxy forwards a valid `reasoning.effort`
  and defaults to `minimal` for older builds. Don't drop either when changing models. Avoid Azure-served OpenAI slugs like
  `gpt-4o-mini` — their content filter blocks HR/review text and returns an empty 200.
  OpenRouter also retires slugs often ("No endpoints found") and the account needs credit; the
  old `openrouter/free` slug + free-tier caps were why AI calls used to fail constantly.
  `chat()` surfaces OpenRouter's 200-with-error-body, stale-slug, and `finish_reason` cases
  rather than a generic "empty response".
  `src/lib/autoTags.js` builds on it for auto interview tags, key takeaways, and
  follow-up-topic suggestions (used from `Interviews.jsx` and `PersonDetail.jsx`);
  `PersonDetail.jsx`'s `generateAISummary` calls `chat` directly for the executive summary, and
  `Accomplishments.jsx`'s `improveAccomplishmentText` likewise calls `chat` directly (a "✦ AI
  improve" button next to the Accomplishment textarea in `AccomplishmentForm`, enabled once
  there's any text, rewrites it into a polished one-or-two-sentence entry and replaces the
  textarea content in place; a bulleted entry stays a bulleted list) — both one-off, single-page AI calls live in their own page file
  rather than `autoTags.js`, which is reserved for prompts actually shared across pages.
  All best-effort with try/catch and user-facing error strings; the takeaway/topic parsers
  still strip any "thinking" preamble a model may emit. Swapping provider (Azure AI Foundry,
  a proxy, …) is a change to `ai.js` alone. (Note: GitHub Models was retired 2026-07-30 —
  don't reach for it.)
- **Outlook / Microsoft To Do sync**: `src/lib/msGraph.js` talks to a "PeopleOS Follow-ups"
  task list via Microsoft Graph, using a short-lived Graph Explorer token (expires ~1h).
  `src/lib/settings.js`'s `getMsGraphToken()` reads it from `localStorage` (set via the
  Settings page's paste-a-token form — the normal way to refresh it, since it doesn't
  require a rebuild) and falls back to the build-time `VITE_MS_GRAPH_TOKEN` env var if
  nothing is stored locally. **The token is synced between devices** (`src/lib/tokenSync.js`):
  Save also upserts it as record `ms-graph-token` in `app-settings.json` in the data repo
  (encrypted like everything else; Clear removes it), and `pullMsGraphToken()` adopts the synced
  token when it's newer than the local one by its `exp` claim — called from `App.jsx` after login
  and on every return to the foreground, and from the Settings page on mount (it fires
  `TOKEN_CHANGED_EVENT` so the form updates). localStorage stays the working copy because
  `msGraph.js` reads the token synchronously. Reason: on the iPhone, the company's Intune policy
  blocks pasting the token from the work browser into the installed app, and Graph Explorer opened
  from the app issues a token with fewer permissions (it only requests what was consented in that
  browser). msGraph.js itself is just Graph API calls
  (`syncFollowUpToOutlook` create/update, `listOutlookTasks`, `deleteOutlookTask`) — the
  reconciliation logic lives in `FollowUps.jsx`, per the "page components own their data"
  convention:
  - Per-row "Sync to Outlook" is a one-way push, same as before.
  - "Sync with Outlook" (was "Sync all to Outlook") is now a full two-way reconciliation:
    for each linked follow-up it compares the task's `lastModifiedDateTime` directly
    against the record's own `updatedAt` — whichever side actually wrote more recently
    wins. Newer task → **pull** (overwrite local `text`/`dueDate`/`done` from the task).
    Otherwise → **push** (also covers brand-new follow-ups, a task deleted in Outlook, and
    no-op re-pushes when nothing changed). Outlook tasks with no matching local record get
    **imported** as new follow-ups (`sourceType: 'outlook'`).
    A first version tracked a separate `msSyncedAt` "last synced" timestamp instead of
    comparing `updatedAt` directly — don't reintroduce that. It captured `msSyncedAt` in JS
    *before* awaiting `followUpsStore.upsert`, but upsert does a GitHub round-trip before
    stamping `updatedAt`, so `updatedAt` always ended up later than `msSyncedAt` by however
    long that round-trip took. Every follow-up then looked "changed locally since last
    sync" on every run, which silently made push always win over pull — sync only ever
    appeared to work one-way. Comparing real timestamps directly has no such gap.
  - Deleting a follow-up (`handleDelete`) also best-effort deletes its linked Outlook task,
    so it doesn't reappear as an "imported" follow-up on the next sync.
  - The same token also powers the Work Schedule's **"☁️ Upload to SharePoint"** button:
    `uploadFileToSharePoint({ siteUrl, folder, filename, data, contentType })` (bottom of
    `msGraph.js`) resolves the site (`GET /sites/{host}:{path}`) and PUTs the file to its
    default document library — "Shared Documents" — via
    `/sites/{id}/drive/root:/{path}:/content` (simple upload; fine for these small files). 201 =
    new file, 200 = replaced (SharePoint keeps the old one as a version). **Never replaces
    silently:** `handleUploadSharePoint` first calls `findSharePointFile()` (GET the item by path;
    404 → null). If that month's file exists, `ReplaceScheduleModal` asks "Replace existing
    schedule?", with the file link and its last-changed time and author. Only **Replace**
    (`confirmReplace`) uploads; Cancel does nothing. The site id is cached per site URL
    (`resolveSiteId`), so check + upload resolve the site once. `scheduleFileName(month)` in
    `scheduleExcel.js` is the single source of the file name. This needs a
    SharePoint write permission the To Do sync didn't: the Graph Explorer token must have
    **Sites.ReadWrite.All** (or Files.ReadWrite.All) consented. In UL's tenant that permission is
    already admin-granted for Graph Explorer: it shows greyed out with consent type
    **"AllPrincipals"** (tenant-wide admin consent), so there's no Consent button and nothing to do.
    `settings.js`'s `getMsGraphTokenInfo()` decodes the pasted token's JWT payload (`scp`/`roles`, `aud`, `exp`,
    `upn`; display-only, no signature check; tokens are cleaned by `normalizeToken()` — whitespace,
    `Bearer ` prefix, quotes — on read, save and decode). When the permission list would be empty it
    names the cause (`kind`: ID token, token for another API, Graph token without permissions)
    instead of a silent row of ✗s so the Settings page's `TokenStatus` shows expiry and
    ✓/✗ for "Outlook / To Do sync" (`TODO_SCOPES`) and "Upload to SharePoint"
    (`SHAREPOINT_WRITE_SCOPES`). The 403 handler uses the same info to tell "token lacks the
    permission" apart from "account lacks edit rights on the site/folder".
    The target is `SHAREPOINT_SITE` + `SHAREPOINT_FOLDER` in `WorkSchedule.jsx`
    (`https://ul.sharepoint.com/sites/GRPGlobal247CoreOperations`, folder `Work schedule` inside
    Shared Documents; Graph's path-based upload creates the folder if it's missing); the file is
    the same `work-schedule-YYYY-MM.xlsx` "Export Excel" downloads: both go through
    `scheduleExcel.js`'s `buildScheduleExcelFile()`, which returns `{ buffer, filename, mimeType }`.
    **Members must only view uploaded schedules.** That's a one-time *folder* permission in
    SharePoint (break inheritance on "Work schedule", set the "… Members" group to Read; steps in
    INSTALLATION.md), which every uploaded file inherits. PeopleOS deliberately does **not** try
    to change permissions per file: Graph documents that only non-inherited permissions can be
    changed or deleted, and site groups can't be granted via `invite`. Don't reintroduce a
    per-file permission hack. Instead, `checkMembersAccess({ driveId, itemId })` (msGraph.js) reads
    `/drives/{d}/items/{i}/permissions` after each upload and reports `readOnly` / `canEdit` /
    `unknown`, using the permission whose `grantedToV2.siteGroup.displayName` ends in "Members"
    (roles other than `read` = can edit). `unknown` covers non-owners, to whom Graph shows only
    part of the list. It never throws. `WorkSchedule.jsx` shows the result in the post-upload
    `TeamsPostModal` ("Members can view only ✓", an amber warning if they can edit, or "couldn't
    verify"). **Teams announcement:** after each upload, `teamsMessage(month, res)` builds a short
    channel post: "📅 New 24/7 work schedule published: October 2026" (or "…updated…" when the
    file was replaced), one sentence, and the file's SharePoint link. `copyRichText()` puts it on the
    clipboard as `text/html` (Teams keeps the bold title and link) plus `text/plain` via
    `ClipboardItem`, falling back to `writeText`. It never throws, it just returns false.
    Browsers, especially Safari/iOS, may refuse a clipboard write this long after the click, so
    the modal shows whether it was copied and a "📋 Copy message" button that runs on a fresh click.
    It also shows a preview, "Open file" and "Done". There's no Teams API call: posting stays
    manual by design.
    **On-duty calendar:** every upload also syncs that month's entries in the site's On-duty
    calendar, changing only what differs (see "Update-only-what-changed" below). The team opens it as a *page*, `ONDUTY_CALENDAR_PAGE` = `SitePages/On-Duty-Calendar.aspx`
    in `WorkSchedule.jsx`. `syncOnDutyCalendar()` (msGraph.js) reads that page via Graph
    (`/pages/{id}/microsoft.graph.sitePage?$expand=canvasLayout`), takes the list id from its Events
    web part (`20745d7d-…`) or any web part with a `…ListId` GUID property, and falls back to a
    site list named like "On-duty…" or with the `events` template. **UL's page actually shows the
    Microsoft 365 group calendar** (Group-calendar web part `6676088b-…`): `findOnDutyList()` then
    returns `{ kind: 'group', groupId }` (from the web part's `groupId`-like property, else
    `groupIdForSite()` = `/sites/{id}/drive?$select=owner` → `owner.group.id`) and
    `syncGroupCalendar()` writes Outlook events instead: `calendarView` over the month (±2 days,
    paged, `Prefer: outlook.timezone="UTC"` so start/end compare as UTC) finds events whose
    `bodyPreview` has the marker; then `POST /groups/{gid}/events` for new days (UTC `start`/`end`,
    `isReminderOn: false`, `showAs: 'free'`, `responseRequested: false`), `PATCH
    /groups/{gid}/events/{id}` for changed ones, `DELETE` for days gone. This needs
    **Group.ReadWrite.All** (`GROUP_CALENDAR_SCOPES` in settings.js; a ✓/✗ row on the Settings
    page): without it in the token's `scp`, it throws before writing anything, and all-403
    writes throw the same message. Known side effect: group members who follow the group in their
    inbox get an email per created/changed event — ~90 on a month's first upload, then only for the
    days that actually changed (the reason for update-only-what-changed; accepted by the user).
    `calendarFieldMap()` maps columns (classic Events: Title/EventDate/EndDate/Description/
    Location/fAllDayEvent; otherwise the first start/end-looking dateTime columns). Entries come
    from `onDutyCalendar.js`'s pure `buildOnDutyEntries(month, schedule)`: **one per center per
    day**, title "Bangalore: Ravi Kumar, Priya Sharma", spanning that center's shift via
    `onDuty.js`'s `shiftWindow()` (local hours → UTC instants, DST-correct, shared with the
    Dashboard timeline). Cleared assignments and empty days are skipped. **Update-only-what-changed:**
    each entry's description carries `calendarMarker(month)` = `[PeopleOS YYYY-MM]`, which is how
    PeopleOS recognizes its own items (or, without a description column, "Center: …" titles in that
    month), so hand-made entries are never touched. `onDutyCalendar.js`'s pure
    `planCalendarDiff(entries, existing)` matches existing items to entries by center (title
    prefix) + that center's *local* date of the item's start, so a day whose hours changed (e.g.
    the Warsaw winter switch) is PATCHed, not duplicated. Equal title/start/end/location →
    untouched; different → update; no existing item → create; leftover items and duplicates (one
    center-day twice) → delete. The description isn't compared (it only repeats center/hours/marker).
    Both paths (`syncOnDutyCalendar` for a list: PATCH `…/items/{id}/fields`; `syncGroupCalendar`)
    hand the plan to `runCalendarPlan()`, which sends it via Graph `$batch` (deletes first; 20 per
    call, 429s retried with Retry-After) and returns `{ listName, created, updated, deleted,
    unchanged, failed }`. Earlier versions deleted and re-created every entry on each upload; don't
    go back to that (it re-sent ~90 emails per upload). The calendar step never fails the upload.
    The Teams modal shows `calendarSummary()`: "📅 On-duty calendar updated in "…": 2 changed,
    1 added, 90 unchanged ✓", or "already up to date … nothing changed", or the error. The Teams
    message adds "The On-duty calendar is updated as well." when the sync had no failures.
- **Export for Copilot (Settings page)**: custom Microsoft 365 Copilot agents can't be installed in
  UL's tenant (no Entra app registration, no custom app upload for the user), but Copilot can read
  the user's own OneDrive files. So the Settings card `CopilotExportCard` builds one Word file and
  PUTs it to `/me/drive/root:/PeopleOS/PeopleOS Copilot export.docx:/content`
  (`msGraph.js`'s `uploadToOneDrive()`, same Graph Explorer token; needs `Files.ReadWrite`, or
  `Sites.ReadWrite.All` — `ONEDRIVE_WRITE_SCOPES`, a ✓/✗ row in `TokenStatus`). Each export
  replaces the file (OneDrive keeps versions). Afterwards `checkOneDriveSharing()` reads the
  item's permissions and the card shows "🔒 Only you have access" or a warning if anyone else has
  access; it never throws. "⬇ Download .docx" builds the same file without a token.
  `src/lib/copilotExport.js`: pure `buildExportModel(data, options, today)` (no `import.meta.env`,
  testable from Node) groups everything **per person** (profile facts incl. "Last 1:1", open
  follow-ups, accomplishments, conversations newest first), then "Other conversations" /
  "Other open follow-ups" / "Team accomplishments" / "Notes"; `buildExportDocx(model)` renders it
  with `docx` (dynamic import). Records link by `personId` or case-insensitive name, like
  `cadence.js`. Conversations and accomplishments are limited to the last N months (3/6/12/24,
  `monthsBefore()` string math), future-dated interviews and done follow-ups are skipped, archived
  notes are never exported, photos and Microsoft To Do IDs are never written. **Defaults are
  conservative** (`DEFAULT_EXPORT_OPTIONS`): notes off, inactive people off, and hiring + exit
  interviews off (candidates / most sensitive notes) — opt-in checkboxes. Options and the last
  export's time/link/counts/sharing status persist per browser via `settings.js`'s
  `getCopilotExportSettings()`/`setCopilotExportSettings()` (`peopleos-copilot-export`). The file
  is stored **unencrypted** in OneDrive by design (Copilot has to read it); the card says so.
- **Checklists (`Checklists.jsx`)**: reusable checklist templates for recurring processes (e.g. the
  monthly work schedule), nav item "✅ Checklists". The feature was first called "Workflows" and
  renamed in the UI; the storage names were deliberately kept (`workflowsStore`/`workflowRunsStore`,
  the `workflowId`/`workflowName` run fields, the `peopleos-workflows` channel), so don't rename the
  data files — existing records would vanish. Old `#/workflows…` links redirect to `/checklists`.
  Two collections: `workflows.json` (templates:
  `{ name, description, items }`) and `workflow-runs.json` (runs: `{ workflowId, workflowName, name,
  items, completedAt }`). Items are `{ id, type: 'step' | 'section', title, notes }`; sections are
  plain headings in the same ordered array (no nesting), run steps add `done`/`doneAt`. **Starting a
  run copies the template's items**, so editing a template only affects new runs, never one under
  way or finished (the editor says so). `completedAt` is set automatically when the last step is
  ticked and cleared when one is unticked. The editor (`TemplateForm`, a `DraggableModal`) uses ↑/↓
  buttons rather than drag-and-drop (works on phones); Enter in a step title adds the next step
  below. Notes are plain text; http(s) URLs in them render as links.
  **Pop-out window:** "⧉ Open in separate window" calls `popOutRun(id)` → `window.open('#/checklist/:id',
  'peopleos-checklist-<id>', 'popup,width=460,height=820')` (one named window per run, so clicking
  again refocuses it). `App.jsx` renders any `/checklist/…` route without the sidebar/topbar
  (`.popout-shell`); Firebase auth is shared across same-origin windows, so no second login. In-app
  runs live at `/checklists/run/:id`; both render `ChecklistRun` (`popout` prop). **Sync between
  windows** is a `BroadcastChannel('peopleos-workflows')`: every tick posts the whole run, other
  windows (run views and the list page) adopt it immediately, and a window that opens a run posts
  `hello` so a window holding newer unsaved state replies with it. Only the window where the tick
  happened writes to GitHub. Writes are **serialised** (`flush()`: one upsert in flight; ticks
  during it set `dirty` and trigger one more write of the latest state; one retry on failure, e.g. a
  409 from the other window) — firing an upsert per click raced and lost ticks. A "Saving…/Saved ✓/
  ⚠ Retry save" indicator shows state, and `beforeunload` warns while a write is pending. Runs are
  read with `workflowRunsStore.list({ fresh: true })` (bypasses the 60s cache, which is per window
  and wouldn't see the other window's writes).
- **Notes**: `Notes.jsx` stores a plain `archived` boolean per record (alongside the existing
  `pinned` one) — no separate collection or soft-delete tombstone. A `showArchived` toggle
  switches the whole page between the active list and the archived list (`!!n.archived ===
  showArchived`, so records without the field at all — anything created before this existed —
  read as `archived: false` and show up in the active list as before); the Pin button is
  hidden while viewing archived notes since pin ordering only matters for the active list.
  Archiving/unarchiving is just `notesStore.upsert({ ...note, archived: !note.archived })`,
  the same pattern `togglePin` already used.
- **Archived direct reports** (on request — someone who left, history kept): `status: 'archived'` +
  `archivedAt` on the person record, nothing else. `src/lib/archive.js` is the one implementation
  (pure: `isArchived`, `archivedPerson(p, on)` for archive/restore, `syncArchivedAt` for the profile
  form's Status dropdown, which offers "Archived" too — choosing it and saving moves the person to the
  archive, choosing another status for an archived person moves them back; `DirectReports.jsx` and
  `PersonDetail.jsx` then show a dismissable "moved to the archive" / "back in your current team" line
  (`moved` state, `.app-banner`), `pickablePeople(people, keepId)` +
  `personLabel` for dropdowns, `belongsToArchived(people)` → record test by `personId`, or by name
  for old name-only records unless a non-archived person has that name). Interviews, follow-ups and
  accomplishments are **not moved or copied**; they stay linked and are just filtered, so restoring
  (status back to `'active'`, `archivedAt` removed) brings everything back. Archive/restore: "🗄️
  Archive" / "♻️ Restore" in the profile's `.profile-actions` (confirm first; re-reads the person
  with `list({ fresh: true })` before upserting) and "♻️ Restore" on rows of the roster's archive
  view. The archived profile shows an `.archive-banner` with "♻️ Restore to active", and its back
  button returns to the archive (`navigate('/direct-reports', { state: { archive: true } })`).
  Where archived people disappear: Direct Reports (toolbar toggle "🗄️ Archive (N)" ↔ "👥 Current
  team", `.archive-note`; archived rows have Restore + Delete only), every people dropdown
  (Interviews, Follow-ups, Accomplishments — except the person a record being edited is already
  linked to, labelled "(archived)", so saving never unlinks it; the Work Schedule's swap/assign
  options, "Select employees" and its "Not listed" note), the Dashboard (`team`: the "Direct reports" stat card counts only them, its line below splits
  that number by status, e.g. "15 active · 1 on leave" — archived aren't mentioned, on request;
  anniversaries/birthdays, follow-ups due soon, recent conversations), and the
  Interviews / Follow-ups lists (their records hidden; a "🗄️ Archived (N)" toolbar toggle, shown
  only when N > 0, switches the list to just those, with a `.tag-filter-bar` to go back).
  Deliberately unchanged: past work schedules (`scheduleMembers` uses the schedule's own
  `memberIds`, so months they worked still show them, as do the Excel/PDF/email), the
  Accomplishments monthly log and its email, the interview statistics panel's totals and chart (its
  Most/Fewest lists show active reports only), the Dashboard's
  conversation count and topic cloud (all-time history), and the Copilot export (archived counts as
  "not active": only with "Include people who aren't active"). Other statuses (`leave`,
  `offboarding`) only drop someone from active-only features (1:1 cadence, world map, schedule
  preselection, leave staffing check, interview ranking, Dashboard anniversaries & birthdays). "Remove"/"Delete" on the roster still
  deletes the profile for good (its confirm points to Archive instead).
- **Birthdays**: stored as a single `birthday` string on the direct report record — `'MM-DD'`
  when only the day/month are known (the common case; most people don't share their birth
  year with their manager), or `'YYYY-MM-DD'` when the year is known too. `src/lib/birthdays.js`
  (`parseBirthday`/`formatBirthdayValue`/`nextBirthday`/`fmtBirthdayLabel`) is the single shared
  implementation — deliberately **not** duplicated across pages the way anniversary math
  already is (see the Known quirks note below); `DirectReports.jsx`'s `ReportForm`, `PersonDetail.jsx`,
  and `Dashboard.jsx` all import from it. The add/edit form uses two `<select>`s (month, day)
  plus an optional number input for the year, rather than a native `<input type="date">` —
  HTML date inputs require a year, which defeats the point when the year is usually unknown.
  `nextBirthday()` mirrors `nextAnniversary()`'s local-timezone-only approach (never round-trips
  the stored value through a Date-string constructor, since month/day/year are already plain
  numbers from `birthday.split('-')`) — see the work-schedule feature's `Date.UTC()` notes above
  for the bug class this avoids. `PersonDetail.jsx` shows a "Birthday" chip plus a colored
  days-until badge (with `turning <age>` appended when the year is known) next to the existing
  anniversary chip. On `Dashboard.jsx`, anniversaries and birthdays share one "🎉 Anniversaries &
  birthdays" section laid out as two side-by-side columns (`.grid.cols-2`, which stacks to one
  column under 760px), rendered via a shared `EventRow`. Only **active** direct reports are listed
  (on request: `eventPeople`, status `active` or none — not archived, on leave or offboarding). Each column lists the next 3 upcoming,
  preceded by one greyed-out row (`opacity: 0.5`) for the most recent one that already passed —
  `lastBirthday()` in `birthdays.js` and a Dashboard-local `prevAnniversary()` (which skips
  anyone with no full year of tenure yet). "Today" counts as upcoming, not past. In the half-width
  columns, location shows as just the flag next to the name, not the full location text.
  Directly below sits "🏖️ Upcoming national holidays": the next **6 holiday days** across all `HOLIDAYS`
  tables (PL/IN/MX/US — `US` = the company's US holiday calendar, not the federal list: 2026 from the
  intranet, 2027 provisional; Dashboard-only since there's no US center), from `upcomingHolidays(todayStr, 6)`
  in `holidays.js` (pure string compare, today inclusive). **Grouped per date** (`holidaysByDate()`):
  everything on one day is one row `{ date, countries, items: [{ name, countries }] }`. Within a day, the
  same holiday in several countries is one item, matched by `holidayKey()` (case, "'s", Labor/Labour, IN's
  May 1 "May Day" = "Labour Day", "New Year's Day" = "New Year"), labelled with the most-used spelling — so
  Christmas is one name with four flags, while 15 Aug reads "Assumption 🇵🇱 · Independence Day 🇮🇳" (small
  per-item flags only when a day has several items). The row's flag column is a fixed 52px 2×2 grid so names
  line up. Preceded by one greyed-out row for the most recent past holiday day (`lastHoliday(todayStr)`).
  Each row shows the full date (weekday in the subtitle) and an exact day count in the badge
  (`holidayCountdown`, not the rounding `daysLabel`). Rows link to the Work Schedule.
  Since it reads the same tables, it is only as complete as they are (2027 `IN` is provisional).
  An anniversary, birthday or holiday falling **today** gets `.row-card.is-today` (accent-tinted
  background via `color-mix`, accent border, solid accent badge) — `isToday` prop on `EventRow`,
  computed inside `HolidayRow`; never on the greyed-out past rows.
  **Acknowledged (on request, so none gets missed):** every anniversary/birthday row has a tick box
  (`AckCheck`, same look as the checklists' `.wf-box`; its label stops the click so the row doesn't
  open the profile). Stored in the data repo as `event-acks.json` (`eventAcksStore`), one record per
  occurrence with id `<kind>:<personId>:<year>` (`ackId()`; kind `anniversary`|`birthday`) — the year
  identifies it because each happens once a year per person, and a later edit of the date keeps the
  tick. Untick = `remove(id)`. Synced across devices like all data (not localStorage). Each column is
  built by `eventColumn()`: every **unacknowledged** event from the last `ACK_WINDOW_DAYS` (30) stays
  listed as `missed` (`.row-card.is-missed`, amber tint/border, amber "N days ago" badge, oldest
  first) until ticked; the greyed "most recent" row shows only when it isn't one of those; then the
  next 3. An acknowledged upcoming row drops its red/amber urgency badge colour. The collapsed section
  header shows "N to acknowledge" (missed + today's unticked). Ticks are optimistic and **written one
  at a time** through a promise queue (`ackQueue`) — each upsert/remove re-reads the file SHA, so
  parallel writes would 409; a failed write reverts the box and shows an error, and `beforeunload`
  warns while one is in flight.
- **New-interview defaults**: there are two separate "log a new interview" entry points — the
  standalone `InterviewForm` in `Interviews.jsx` ("+ Log entry") and the one inside
  `PersonDetail.jsx` ("+ Add interview", used from a person's profile) — genuinely two different
  components, not a shared one (per the "page components own their data" convention). Both
  independently default a brand-new entry's Date field to today (a page-local `todayDate()` in
  each file, `getFullYear()`/`getMonth()`/`getDate()` — local getters, matching `todayMonth()`'s
  existing pattern elsewhere in the app; **not** `toISOString()`, which reads the UTC date and
  can be off by a day depending on the browser's timezone) and offer the Title field as an
  `<input list=…>` + `<datalist>` autocomplete (no library — plain HTML) seeded with `['Weekly']`
  merged with whatever titles have actually been used before (org-wide in `Interviews.jsx`, this
  person's own history in `PersonDetail.jsx`), deduped via `Set`. Editing an existing interview is
  untouched — only new entries get the today-date default. **The Date is mandatory** in both forms
  (on request: `required` + a "Please pick a date." check in `submit`), since an undated entry counted
  in the Dashboard total but in no date-based view. The new-entry modal title names the
  employee (on request): "Log interview - <name>" from the profile, and "Log new entry - <name>" on
  the Interviews page once a person is picked or typed (plain "Log new entry" until then).
  Both forms also put the Type `<select>` in a narrow `.type-row` next to a "🤝 Face-to-face
  meeting" checkbox (`.check-label`), stored as a plain `faceToFace` boolean on the interview
  record (editable on existing interviews too; records without it read as `false`). Both
  interview lists and the Dashboard's "Recent conversations" show a "🤝 Face-to-face" badge next
  to the type badge when it's set.
- **Interview statistics**: a collapsible "📊 Statistics" panel at the top of `Interviews.jsx`
  (page-local `InterviewStats` + `RankList` + pure `computeStats()`), derived entirely from
  `interviews.json` — nothing stored. Period selector (last 4/8/12/26/52 weeks, default 12) and
  open/closed state are per-browser prefs in `localStorage` (`peopleos.interviewStats.*`, wrapped in
  try/catch). It follows the page's Type filter but ignores the search box. Shows: this week vs last
  week, total + Ø/week + peak week, active reports covered; a Monday–Sunday weekly bar chart (plain
  CSS flex bars, `.iv-*` classes in `styles.css`, ISO week labels); and "Most" / "Fewest interviews"
  lists (top 5 each, never the same person in both). Ranking lists **active direct reports only**
  (on request: not archived, not on leave/offboarding; matched by `personId` or case-insensitive name,
  like `cadence.js`); active reports with zero interviews in the period are included so they surface
  under "Fewest"; externals and non-active reports count toward the totals and chart only.
  Future-dated entries are excluded (scheduled, not conducted). Date math is split-string + local
  `Date`, same as `cadence.js`.
  **Per person (on request):** "📊 Statistics", left of "+ Add interview" on `PersonDetail.jsx`, opens
  the page-local `InterviewStatsModal` (`DraggableModal`; on request only one orange "Close" at the bottom, no
  title-bar `closeButton`), derived from that person's
  interviews by the pure `computePersonStats(interviews, today)` — nothing stored. Shows total
  (since + Ø days between), last interview, face-to-face share; "By type" bars (count + %); "Per
  month" stacked columns from the first interview's month to now (empty months included, scrolls
  sideways on long histories, hover/tap/focus a month for a tooltip with each type's dates); and
  "Dates" — every date per type, newest first (24 shown, "+ N more"). A date chip closes the modal
  and expands that interview in the list. Future-dated and undated entries are only counted in a
  note. **Team meetings count too (on request):** they're logged with free text in `person` (a
  participant list like "Shankar S, Sakshi Sharma and Sid Agasti", a team name like "OPS Team", or
  nothing with the team in the title, "Weekly - 24/7 Core operations"), so most never reach the person
  page's list. `src/lib/teamMeetings.js`'s pure `teamMeetingsFor(person, interviews, people)` finds
  them: linked directly; named among the participants (split on , ; & + "and"; tolerant of a short
  first name "Sid" = "Sidharth", first name only, one-letter typos "Darseh" = "Derseh" — but only
  when no other direct report fits that participant as well, a tie counts for nobody); or logged for
  the person's `team` (whole `person` = team name, "team" suffix ignored; or empty `person` and the
  title contains the team name) on/after their `startDate`. `load()` keeps those not already in the
  list as `teamMeetings` and passes them to the modal, which counts them everywhere; their date chips
  carry ↗ and open the Interviews page (`state: { expandInterview }`), and a note says how many came
  in by participant / by team. The person page's own list is unchanged. Each type has a **fixed** colour (`--ivt-1` = 1:1 … `--ivt-6` = team meeting, the
  `INTERVIEW_TYPES` order; unknown types `--ivt-other`), separate dark/light steps under `.ivs` /
  `body.light .ivs` in `styles.css`; the set was checked for colour-blind separation on both card
  surfaces — keep the order if you change them. Light-mode hues are below 3:1 contrast, which is
  why every type is also named in text. Styles `.ivs*`; on phones the three stat cards stay in one
  row.
- **Collapsible Dashboard sections**: every section (24/7 on duty, Follow-ups due soon, Anniversaries &
  birthdays, Upcoming national holidays, 1:1s overdue, Conversation topics, Recent conversations) renders
  through `Dashboard.jsx`'s `Section` (`id`, `title`, optional `meta` inside the header button, `right` for
  links/controls outside it). The whole title is one `<button aria-expanded>` with a ▾ chevron that rotates
  when collapsed; collapsed ids persist per browser as `peopleos.dashboard.collapsed` (`{ [id]: true }`,
  try/catch, `useCollapsedSections()`). Header links ("Work schedule →", "View all →") stay visible when
  collapsed (`rightWhenCollapsed`); the tag cloud's period toggle hides. Collapsed follow-ups / 1:1s show a
  count in the header (`1 due`, `2 overdue`). Styles: `.dash-section*`, `.dash-chevron`. The stat cards on top
  aren't a section and always show. New dashboard sections should use `Section` too.
- **Topic tag cloud (Dashboard)**: "🏷️ Conversation topics", just above "Recent conversations",
  derived from every interview's comma-separated `tags` — nothing stored. `src/lib/interviewTags.js`
  is the one place tags are split/normalised (`splitTags`, `tagKey` = lower-case, spaces → hyphens,
  so "Career Growth"/"career-growth" are one tag; `hasTag`) and `computeTagCloud(interviews, { days,
  limit: 40 })` counts conversations per tag (once per interview), keeps the 40 most frequent,
  log-scales a 0–1 `weight` (font size 12–28px, weight 400–700, colour `color-mix` dim → `--text` → `--accent`) and returns
  them in centre-out order (biggest in the middle), labelled with the most-used spelling. Period toggle 30d/90d/1y/All is a
  per-browser pref (`peopleos.tagCloud.period`). Clicking a tag navigates to `/interviews` with
  `state: { tag }`; `Interviews.jsx` keeps a `filterTag` (exact normalised match, combined with the
  type filter and search) shown as a removable chip, and its tag badges are clickable too.
- **1:1 cadence**: derived entirely from `interviews.json` — no stored field. `src/lib/cadence.js`
  (`lastOneOnOne`/`cadenceBadge`/`isOverdue`, `CADENCE_DAYS = 14`, i.e. a fortnightly rhythm) finds each person's most recent
  interview of type `'1:1'` (matched by `personId` or case-insensitive name, same as
  `PersonDetail.jsx`, so older name-only interviews still count; other types like performance
  reviews don't). Badge is green ≤14 days, amber ≤28, red beyond that (bands are 1× and 2× `CADENCE_DAYS`) or "No 1:1 yet". Shown only
  for `status === 'active'` people (nobody on leave gets nagged): a badge on each
  `DirectReports.jsx` roster row (which now loads `interviewsStore` too), and a "🗣️ 1:1s overdue"
  section on `Dashboard.jsx` (never-had-one first, then most overdue, top 5). Date math splits the
  `'YYYY-MM-DD'` string into numbers and uses local `Date` construction — no ISO-string parsing.
- **Monthly accomplishments email**: `.github/workflows/accomplishments-email.yml` runs
  `scripts/send-accomplishments-email.mjs` every Thursday 07:00 UTC; the script only actually
  sends on the **last Thursday of the month** (Europe/Vienna), reading `accomplishments.json`
  from the data repo, decrypting with the same AES secret, and sending via the Resend API.
  `src/lib/githubActions.js` lets the "Send this month's email" button in `Accomplishments.jsx`
  trigger that same workflow on demand (`workflow_dispatch` with `force: true`), so the
  Resend key never ships in the browser bundle.
  The Accomplishment textarea auto-bullets: Enter starts a new `• ` line (turning the current
  line into a bullet too), Enter on an empty bullet removes it, Shift+Enter is a plain newline
  (`handleTextKeyDown` in `AccomplishmentForm`). The text is stored as-is with `\n`s; the list
  renders it with `white-space: pre-line` and the email script turns `\n` into `<br>`.
- **Work-schedule generator**: `src/lib/scheduleGenerator.js` builds a monthly homeoffice/
  office rota for three support centers (`CENTERS`: Bangalore, Warsaw, Mexico City — array order is the
  display order everywhere: tabs, default tab, print view, Excel sheets, PDF pages), matching
  people to a center by free-text `location`. Holiday awareness and month/weekend helpers
  come from `src/lib/holidays.js` (`getHoliday`, `isWeekend`, `getDaysInMonth`; hardcoded
  PL/IN/MX holiday tables for 2024–2027, plus a `US` table the generator never uses). **The `IN` table is the Bangalore center's official
  company holiday calendar** (from 2026): the intranet "Holiday Calendar" lists for "India" plus
  "India - Bangalore", combined — so it includes Karnataka/Bangalore location holidays (Sankranthi,
  Ugadi, Rajyotsava, Deepavali…), not just national days. Always add a new year from that company
  calendar (ask the user for it), never from a generic India or Karnataka list. `PL` includes 24 Dec
  (Christmas Eve, a public holiday since 2025). **From 2027 `PL` is the company's Poland calendar**
  (supplied by the user): a holiday on a Saturday is listed as its day off in lieu instead of the
  Saturday (1 May → 30 Apr, 25 Dec → 23 Dec, named "… (observed)"); never list both, or Rule 4 cuts
  that week's regular time twice. It also has the calendar's "observance" days for Sunday holidays
  (14 Aug, 28 Dec) and Easter Sunday. Add later years from that calendar too. 2027 `IN` is
  provisional (on request): the 2026 company holidays with 2027 dates from Karnataka's 2027
  government list; replace it with the company calendar once that is published. `MX` = LFT Art. 74 federal rest days plus Nov 2 (Día de
  Muertos), Dec 12 (Day of the Virgin of Guadalupe, a UL holiday, from 2026), Dec 24 (Christmas Eve)
  and Dec 31 (New Year's Eve), company days off. **From 2027 `MX` is the company's Mexico calendar**
  (supplied by the user), which also has Holy Thursday, Good Friday, Mother's Day (10 May) and 15 Sep;
  add later years from that calendar too. Key rota rules, encoded in `generateSchedule`:
  weekdays need ≥2 people, weekends/holidays exactly 1; **work history (Rule 7)**: `WorkSchedule.jsx`
  passes *every* saved schedule as `generateSchedule`'s 5th param `pastSchedules`, and
  `computeWorkHistory(schedules, beforeMonth)` counts what's actually saved for months before this
  one (manual swaps/moves/removals included, cleared shifts excluded, weekend/holiday from the date +
  center country). **Each center is compared only with itself**: per month, a person's days and
  weekend/holiday days are set against the average of that center's full-month colleagues, and the
  differences add up into `dayBalance`/`specialBalance` (negative = worked less than colleagues).
  A month in which someone worked < `PARTIAL_MONTH_SHARE` (50%) of the center average (joined
  mid-month, long leave) is a *partial month* and skipped, so it never becomes a debt.
  **Regular working time (Rule 4, on request):** 40h per Mon–Sun week minus 8h for every national
  holiday of the center's country on **Mon–Sat** (a Sunday holiday doesn't reduce it — Polish rule,
  Labour Code Art. 130 §2) and minus 8h per leave weekday: `regularWeek(monday, center, person)` →
  `{ hours, shifts, holidays, leave }`. The month's regular days = `nominalDays(month, center)` (Mon–Fri
  days minus Mon–Sat holidays). Day target = `targetDaysFor(dayBalance, nominal)`: the regular days, or
  one less for someone ahead of colleagues — **never above regular time to catch up** (catching up =
  getting full regular time while those ahead get a day less). `STANDARD_DAYS` (21) only labels
  schedules generated before `nominalDays`. **24/7 coverage beats the reduced week:** `canWork(person,
  date, { coverage, overtime })` — the special-day pick and weekday pass A are *coverage* (a day's
  first person) and may, if nobody has regular time left, go above a holiday-reduced week up to 40h
  (`overtime`, ceiling = 5 shifts minus leave days); pass B (2nd weekday person) and top-up stay within
  regular time, so a holiday week can have 1 person on some weekdays. Never above 40h, never on leave,
  rest rule unchanged; a day nobody can cover lands in the returned `gaps` (only happens with ~2 people
  and one on leave all week). **Month-boundary reserve:** in the month's last week, if it runs into the
  next month, non-coverage shifts keep `tailReserve` = ⌈next-month days in that week ÷ people not on
  leave⌉ shifts of *regular* time free per person — without it, top-up filled everyone to 40h by the
  31st and the 1st–3rd had nobody (seen in simulation). **Look-ahead:** a Sunday/holiday (costs the
  next day off) never goes to someone whose rest day would leave the next day with nobody, if anyone
  else can take it; and someone on leave the next day takes it first (their rest day is free).
  **Overtime limits (Rule 9, on request)** — `OVERTIME_RULES` in `scheduleGenerator.js`, per center:
  **Bangalore** (`kind: 'special'`): every weekend or national-holiday shift is overtime (8h; still inside
  the 40h week — confirmed by the user), max **50h per calendar quarter** → 6 such shifts
  (`quarterMonths()`/`quarterLabel()`; quarters = Jan–Mar…, same boundaries as India's Apr–Mar fiscal
  year). The generator seeds `qUsed` from the quarter's *earlier* saved months (`pastSchedules`, months
  deduped) and counts as it assigns. **Warsaw** (`kind: 'aboveRegular'`): overtime = hours above
  `regularWeek()`, max **8h per week** → the coverage `overtime` tier is limited to `r.shifts + 1`.
  **Mexico City**: no rule (coverage may still use up to 40h). `canWork(…, { beyondCap })`: the limits
  hold for every pick; only when no one can cover a day under them does coverage go beyond (special
  days: extra tiers sorted by least `qUsed`; weekday pass A: `choose(true, true)`) — **coverage wins**,
  an assumption made because the user didn't answer that question (they had stressed 24/7 coverage).
  Capacity check: Bangalore has 26–31 weekend/holiday days per quarter, so the 50h limit can only hold
  with ≥5–6 people there; with 3 it's ~72–88h each (simulated). Page: `quarterOther` (the quarter's other
  saved months, loaded in `load()`) + on-screen schedule → `quarterOt` per Bangalore person, shown on the
  stat chip as `OT 40/50h Q4` (amber when one more shift would break it, red above) and in the stats
  modal's "Overtime" line; Warsaw weeks get `otLimit`/`overOt` in `personWeekRows()` (red chip/badge
  "⚠ +16h overtime/wk (max 8h)"). `overtimeBreaches` feeds a red "⚠ Overtime limit exceeded" banner
  above the coverage-gap banner. (The separate "🏖️ Overtime holidays" Excel export is unchanged: it
  still lists only national-holiday shifts.)
  Each special day goes to the lowest `specialBalance` + this month's `specialUsed`; among equals,
  Sundays/holidays (which cost the next day off) go to whoever is owed the fewest days and Saturdays
  to whoever is owed the most (otherwise Sunday rest days block the catch-up), then whoever worked a
  weekend/holiday least recently (`lastSpecial`, seeded from history). Weekday slots go to the
  lowest `used/target` (progress towards their *own* target), then least recently worked, then most
  owed, then name — no pool-order bias. Top-up goes biggest gap first, onto the least-staffed
  weekdays. A soft preference skips whoever worked the day before (so a Saturday worker isn't also
  given the Sunday) unless nobody else is free; working a Sunday or holiday hard-blocks that person
  the next calendar day (a day is left short-staffed rather than broken; a Sunday/holiday on last
  month's final day is seeded from `prevAssignments` too); **hard cap of 40h per person per Mon–Sun
  week** (`MAX_WEEKLY_HOURS = 40`, 8h shifts → 5 shifts/week; `weekStart()` exported) — also
  enforced on the special-day and top-up steps, and seeded with last month's shifts
  (`generateSchedule`'s 4th param `prevAssignments`, passed by `WorkSchedule.jsx`'s
  `generateFor`) so a week straddling the month boundary still caps at 40h.
  Like the rest rule, the cap leaves a day short-staffed rather than breaking it: with only 2
  people at a center (≈53 shifts needed/month vs 2×40h/week) some weekdays get 1 person instead of
  2 — 3+ people per center covers everything. Before the cap, the generator routinely handed out
  48h weeks. `generateSchedule` returns `balances` (per person: `center`, `nominalDays`, `targetDays`,
  `dayBalance`, `specialBalance`, `months`), stored on the schedule record and shown on the stat
  chips as `🎯20d` (accent + `(−1)` when it differs from `nominalDays`; tooltip = `balanceTitle()`).
  `fairnessSnapshot` is still written (totals now rebuilt from the saved schedules) for older
  readers and the `∑Nwe` chip on schedules generated before `balances`; the generator only falls
  back to it (weekend balance only) when `pastSchedules` isn't passed. **Leave (Rule 8)** — see
  "Vacation & sick days" below — is a hard block; leave weekdays (Mon–Fri non-holidays at the
  center) count as worked: `balances.targetDays` is the *credited* target, `shiftTarget` =
  `targetDays − leaveDays`. The weekend/holiday share scales with the share of the month someone is
  present (`avail`; a weekend shift weighs `1 / avail` in the ranking), and `computeWorkHistory`'s
  3rd param `people` credits past leave the same way (credited days = shifts + leave weekdays;
  expected weekends = center rate per available day × `avail`), so leave never becomes owed days or
  owed weekends. `generateSchedule`'s 6th param `allPeople` (everyone, not just members) feeds that,
  so a colleague's past leave counts even after they leave the team. **Nobody is scheduled on their own birthday** (Rule 6, via `isBirthdayOn()` from
  `birthdays.js`, pure string math, 29 Feb → 28 Feb in non-leap years). Unlike the rest rule
  and the 40h cap, this is a strong *preference*, not a hard block: every pick tries non-birthday
  candidates first and only falls back to the birthday person when nobody else can cover the day,
  so coverage never drops because of it. The top-up step never adds a shift on a birthday.
  (`scheduleGenerator.js` now imports `birthdays.js`, which is also free of `import.meta.env`/browser
  globals, so the CI email script can still import the generator.)
  Schedules saved *before* the 2026-09-15 `getDaysInMonth` fix (see Excel export below) are
  shifted by a day in CET — e.g. October stored as Sep 30–Oct 30, so Oct 31 shows empty. Fix by
  assigning the empty day (click "—" / "+") or regenerating the month.
- **Vacation & sick days**: stored on the direct report as `leave: [{ id, from, to, type, note }]`
  (`to` inclusive; type `vacation` | `sick` | `other`). `src/lib/leave.js` is the one implementation
  (`LEAVE_TYPES` with icon/label/export code V/SL/L, `leaveList`, `leaveOn`, `leaveMap`,
  `addLeave` — merges touching same-type ranges, `removeLeave`, `removeLeaveDay` — splits a range;
  pure string math, no `import.meta.env`, imported by the generator, `scheduleExcel.js` and so the
  CI email script). Entered two ways: the **"🌴 Vacation" button** — under "Edit profile" on the
  person page (`.profile-actions`, a column; a row on phones; removed from the Direct Reports rows
  on request, whose only buttons are now an orange "Edit" and "Remove") — opens `LeaveModal` (`components/LeaveEditor.jsx`, a `DraggableModal`), which edits a
  local copy and on Save re-reads the person (`list({ fresh: true })`, so a profile edit made
  elsewhere isn't overwritten) and upserts them with the new `leave`; Cancel with changes asks to
  discard. It is deliberately **not** part of `ReportForm` any more (moved out on request). Inside it,
  `LeaveEditor` lists entries (older than a year collapse) and, while
  picking dates it warns if the person's center would drop below 2 people on a weekday / 1 on a
  weekend or holiday, counting active `SCHEDULE_TEAM` colleagues at that center not on leave), and
  `ShiftModal`'s "🌴 Vacation" / "🤒 Sick leave" buttons ("Not working that day?"), which clear the
  shift and save a one-day leave to the person **immediately** (`markLeave`/`savePersonLeave` in
  `WorkSchedule.jsx`, `directReportsStore.upsert`, then `allPeople` is updated in place). The
  calendar shows dashed `.ws-chip-leave` chips (✕ = `removeLeaveDay`, after a confirm), hides the
  cleared chip of someone on leave that day, and flags a shift that clashes with leave with ⚠️ on
  the chip; swap/assign options say "🌴 on leave" (still allowed). Stat chips add `+N🌴` (leave
  weekdays this month), the "Select employees" rows a `🌴 Nd` badge. Excel and the emailed PDF show
  **every** leave type as V (`FILL_LEAVE`, `LEAVE_LEGEND` = "Vacation") via `dayCode()`'s optional 5th
  param `person` — on request, since both files are shared with the team, sick and other leave aren't
  told apart there (the old SL / L codes and the "SL Sick · L Other leave" legend text are gone); a
  shift wins over leave there. Leave is read live from the person, not snapshotted on the schedule, so
  editing old leave changes past history too (intended: it should reflect the truth). The person's
  `status: 'leave'` is unrelated and still just means "on long leave" (unticked by default).
  **Leave vs the saved schedule (on request):** `src/lib/leaveCoverage.js` (pure) checks newly added
  leave days (`addedLeaveDays(before, after)`) against every saved schedule: `dutyConflicts()` lists
  the person's non-cleared shifts on those days and who else covers each (same center + day, `isWorked`,
  not on leave themselves). **Vacation needs at least one other person on duty** (`NEEDS_COVER`): with
  nobody, it's refused ("Vacation cannot be granted: …", `blockedMessage()` in `LeaveEditor.jsx`).
  Sick/other leave is never refused, an uncovered day is only flagged. Where: `LeaveEditor` checks the
  picked range live (red error, "+ Add" disabled; green "covered by …" note otherwise); `LeaveModal`'s
  Save re-checks with fresh people + schedules, saves the leave, then `clearDutyDays()` takes the person
  off those days (`cleared: true`, like "Remove from this day"; one `schedulesStore.upsert` per changed
  month, in sequence). `ShiftModal`'s 🌴/🤒 go through `requestLeave()`: a refused vacation keeps the
  modal open with the error. Both then show `LeaveSavedModal` (added days, duty days removed + who
  covers, months without a schedule yet, a SharePoint upload reminder). From the person page its
  "🗓️ Open Work Schedule · <month>" navigates with route state `{ month, uploadReminder }`; the Work
  Schedule opens that month and shows an amber "Schedule changed — upload" banner (`uploadReminder`,
  cleared after a successful upload or Dismiss; the route state is dropped on mount). On the Work
  Schedule the modal offers "☁️ Upload to SharePoint now" instead.
- **No-show (`WorkSchedule.jsx`)**: someone scheduled who didn't turn up. Stored on the *assignment*
  (`noShow: true`), not on the person like leave, because it's about one planned shift and must not
  count as worked (unlike sick days). `ShiftModal`'s "🚷 No-show" button (next to Vacation / Sick
  leave) calls the page's `setNoShow()`; the chip stays on the calendar (`.ws-chip-noshow`: red dashed
  border, name struck through, 🚷, not draggable, ↩ undoes it), and the modal shows a note with
  "↩ Undo no-show". A replacement is recorded by assigning someone with "+" on that day. Removing the
  shift (✕/Remove), marking leave or swapping resets `noShow`. **Counting:** `scheduleGenerator.js`'s
  `isWorked(a)` (`!cleared && !noShow`) is the one test for "worked". It's used by `computeWorkHistory`
  (so a no-show becomes owed time, made up in later months), the generator's previous-month seeding
  (40h week, rest rule) and Bangalore's quarter overtime, the page's hours/week rows, stat chips
  (`🚷N`), the coverage-gap banner (a day whose only person didn't show is a gap), Overview, Employee stats
  ("🚷 No-shows" row + dates; not credited), the Dashboard's on-duty view (`onDuty.js`), the holiday
  overtime export (no pay for a no-show). Deliberately unchanged: the SharePoint On-duty calendar (it
  shows the plan), the swap/assign dropdown (a no-show is still "already on this day"), and — on
  request, since they're shared with the team — the Excel file and the emailed PDF: `dayCode()` shows
  a no-show as the planned shift **S** and row 3's legend has no NS entry (the old `FILL_NOSHOW` /
  `NOSHOW_LEGEND` are gone).
- **Who's on the schedule ("Select employees")**: "✦ Generate schedule"/"↻ Regenerate Schedule" no longer
  just confirms; it opens `SchedulePeopleModal` (`WorkSchedule.jsx`, a `DraggableModal`) listing every
  direct report at a support center (`getCenter(p)` non-null), grouped by center with a checkbox each,
  a per-center "N of M" count (amber below 2, plus a "weekdays need 2 people" note), and an All/None
  toggle. Other-team and non-active people show a badge. 24/7 team members whose location isn't a
  center are named in a "Not listed…" note rather than silently missing. Preselection is
  `scheduleGenerator.js`'s `defaultScheduleSelection(allPeople, ref)`: active `SCHEDULE_TEAM`
  ('24/7 Core Operations') members, minus `ref.excludedIds`, plus other-team people in
  `ref.memberIds`; `ref` = this month's schedule when regenerating, else last month's. So someone
  unticked stays unticked next month, new team members start ticked, and anyone on leave starts
  unticked (still tickable). The schedule record stores `memberIds` (ticked) and `excludedIds`
  (candidates left unticked). Everything downstream uses `scheduleMembers(allPeople, schedule)`:
  the stat chips, swap/assign candidates, Excel export, SharePoint upload and the CI email script.
  Schedules saved before this existed (no `memberIds`) fall back to the whole 24/7 team, as before.
  `WorkSchedule.jsx` loads all direct reports (`allPeople`) and derives `people` from that; its old
  local `TEAM_NAME` is gone, and `send-schedule-email.mjs` imports `SCHEDULE_TEAM` too.
  **Regenerate per center (on request):** when the month already has a schedule, "↻ Regenerate
  Schedule" first opens `RegenerateScopeModal` ("Regenerate <month>": one button per `CENTERS` entry
  with its current shift count, the open tab marked, plus "🌍 All centers at once"); a first
  "✦ Generate schedule" skips it and covers every center. The choice (`picker.scope`: a center id or
  `'all'`) limits `SchedulePeopleModal` to that center's candidates (title "Select employees · Warsaw
  · …", warning names the centers that stay) and goes to `generateFor(ids, scope)`. For one center it
  **merges** into the on-screen schedule: other centers' assignments are kept as they are (manual
  edits included), that center's are replaced; `balances` entries of that center replaced; other
  centers' `memberIds`/`excludedIds` kept (schedules without `memberIds` start from
  `scheduleMembers`' 24/7-team fallback). The generator already plans each center independently,
  so the result there is the same as a full run. `generateFor` also drops a pending auto-save first
  (`pendingSave`/timer), since the merged record already contains it and a later flush would write
  the older version over the new one.
- **Toolbar / "⚙️ Schedule Action" (`WorkSchedule.jsx`)**: once a month has a schedule, Regenerate,
  Delete, Print PDF, Export Excel and Email live in one dropdown, the page-local `ScheduleActionsMenu`
  (items "↻ Regenerate Schedule", "🗑️ Delete Schedule", "🖨️ Print PDF", "📊 Export Excel",
  "📧 Email Schedule"; renamed on request). It opens on click (not hover, for phones) and closes on an
  item click, a click/touch outside or Escape; while generating/exporting/queuing, the button shows
  that state and is disabled. Without a schedule there's just "✦ Generate schedule". Save, Overtime
  holidays, Overview and Upload to SharePoint stay separate buttons. Styles: `.ws-menu*`.
- **"📈 Overview" (`WorkSchedule.jsx`)**: a toolbar button (shown once a month has a schedule) that
  opens `ShiftOverviewModal`: everyone on this month's schedule (`people`, i.e. `scheduleMembers`),
  grouped by center, with three column groups — last month, **this month** (framed: `.ws-ov-cur*`,
  accent border + tint, same look as the Employee stats) and this year (Jan → this month) — each split
  into **Days / Wknd / Hol / Total** (on request): Days = shifts on workdays (Mon–Fri, not a
  holiday), Wknd = on a weekend day that isn't a holiday, Hol = on a holiday, Total = all shifts
  (bold, `.ws-ov-total`) — disjoint, so Days + Wknd + Hol = Total. On the location row, Total = the
  calendar days in the period. (A "Days 19 (18)" bracket variant was tried and replaced.)
  Each location heading row shows that center's **calendar** for the same three periods in orange
  (`.ws-ov-ref`, `var(--accent)`): public holidays of the center's country (any weekday), weekend days
  that aren't a holiday, and workdays (Mon–Fri, not a holiday) — disjoint, so they add up to the days in
  the period (a weekend holiday once counted in both and PL December showed 21+8+3 = 32), from
  the page-local pure `calendarDays(from, to, country)` — a reference for the people's counts below.
  Counting is the page-local `countShifts(assignments)`: non-cleared assignments per
  `personId`; weekend/holiday come from the *date* (`isWeekend`, `getHoliday` with the center's
  country), not the stored `isWeekend`/`isHoliday` flags, because a drag-and-drop move doesn't update
  those. A holiday on a weekend counts **only as Hol**, not Wknd (Wknd = weekend days that aren't a
  holiday; changed on request, same rule as the location row and `personPeriodStats`). "This month" uses the on-screen `schedule` (unsaved
  edits included). Last month and the year are cut by assignment *date* from every saved schedule
  *before* this month (`schedulesStore.list()`, fetched when the button is clicked) plus this month,
  so viewing October never counts an already-generated November. On phones the table scrolls
  sideways inside `.ws-ov-wrap`, with the name column and center headings `position: sticky`.
  This is display-only, but it counts the same way as the generator's `computeWorkHistory`.
  **Fits without scrolling** (on request): no explanatory footnote any more (the header/cell
  tooltips explain the columns), no inner scroll box (`.ws-ov-wrap.ws-ov-full`: no max-height),
  tighter rows, and the modal itself may use 96vh (`DraggableModal`'s optional `className` prop →
  `.modal.ws-ov-modal`). Don't add the footnote back.
- **Employee stats (`WorkSchedule.jsx`)**: clicking a person's stat chip (under the center tabs;
  `.ws-stat-chip.is-clickable`, also Enter/Space) opens `EmployeeStatsModal` after loading every saved
  schedule (`openPersonStats`, same loading pattern as the Overview). A table with three columns —
  last month, **this month** (framed: `.ws-ps-cur`, accent border + tint) and this year (Jan → this
  month). An "All" column (everything on record) was removed on request — don't add it back —
from the page-local pure `personPeriodStats(person, assignments, from, to)`: shifts (+ hours),
  weekend shifts (not on a holiday), national-holiday shifts (from the date + center country, like `countShifts`),
  vacation / sick / other leave **weekdays** (Mon–Fri non-holidays at their center, from
  `person.leave`) and credited days (shifts + leave). This month uses the on-screen schedule (unsaved
  edits included), earlier months the saved ones. Below: the month's regular time (`nominalDays`), hours
  per week as `32/32h` badges (grey ok, amber above regular, red above 40h; same rows as the chip), this month's
  weekend/holiday shift dates and leave ranges, and the balance vs colleagues at the same center
  before this month (`computeWorkHistory`, the numbers the generator plans with; |x| < 0.5 shows as
  "level"). Layout reuses the Overview's `.ws-ov*` table classes plus `.ws-ps-*`; rows stack on phones.
  It has a "Close" button in the title bar (on request; `DraggableModal`'s opt-in `closeButton` prop)
  as well as the one at the bottom.
  **"On duty last week" (on top of the modal, on request):** the person's last *finished* week
  **Sunday → Saturday** before the viewer's local today (`todayDate()`), listing **only the days they
  were on duty** (a worked shift per `isWorked`: no cleared shifts, no no-shows) — no clock times,
  both on request (a first version listed all 7 days with local/viewer shift hours; don't add those
  back). Each row: the date, a small line for holiday / weekend / "N shifts" / leave on the same day,
  assignment comments, and hours; then "N days on duty" + week total (no-shows only as a count,
  "not listed"). With no on-duty day it says "Not on duty in this week."; days whose month has no
  saved schedule are named in an amber note so an empty list isn't read as "didn't work".
  **Sun–Sat is deliberate and only here** — it's checked against a US system whose weeks start on
  Sunday; every other week in the app stays Mon–Sun. Data: every saved schedule, with the on-screen
  schedule for the month shown (unsaved edits included). Pure page-local
  `lastUsWeek(person, assignments, savedMonths, today)` + `LastWeekSection`; styles `.ws-lw*`.
- **Work-schedule editing (`WorkSchedule.jsx`)**: clicking a person's chip in a day cell opens a
  `ShiftModal` (`DraggableModal`) with a "Swap with" dropdown of the other people at that center —
  plain names, no day counts (removed on request); anyone already on that day is disabled, and anyone who
  worked the Sunday/holiday before is flagged "⚠ rest day" (mirrors the generator's rest rule;
  still allowed, it's the manager's call), and anyone whose birthday it is is flagged "🎂 birthday"
  (plus a warning line when picked; also still allowed). Chips of people working on their birthday
  show 🎂 in the calendar (e.g. schedules saved before the birthday rule, or last-resort picks) — plus "Remove from this day" (sets `cleared: true`,
  restorable with ↩, same as the chip's ✕). `swapAssignment()` rewrites the assignment's
  `personId`/`personName` in place (date/center/flags/comment kept) and drops any *cleared* entry
  the replacement already had that day, so nobody is listed twice. Drag-and-drop (move to another
  day), ✕ and 💬 still work as before; their buttons `stopPropagation` so they don't open the modal.
  The comment button shows the page-local `NoteIcon` (inline SVG speech bubble, outlined = no comment,
  filled orange = has one); the old "○" placeholder looked like an empty, unloaded icon on iOS.
  Clicking an empty day's "—", or the "+" that appears on hover in every day header, opens the
  same modal in **assign mode** (`personId: null`: "Assign shift", no current person, no remove
  button) → `addAssignment()` adds a full assignment record (same fields as the generator's
  `makeAssignment`). Each stat chip shows month hours plus `max Nh/wk`, or amber "⚠ +8h above regular"
  when a week exceeds that person's regular week (coverage overtime), or red "⚠ over 40h/wk" (e.g.
  after manual edits — manual swaps/assigns aren't blocked, only flagged). Weeks come from the page-level
  `personWeekRows(person, assignments, month)` over this month **plus the previous/next month's saved
  assignments** (`adjacent`, loaded in `load()`), so boundary weeks are counted whole; tooltip lines are
  `weekRowText()` ("Week of 9 Nov: 32h of 32h regular (1 holiday)"). A red `.ws-gap-banner` above the
  center tabs lists every day with nobody on duty per center (`coverageGaps`, live from the on-screen
  schedule; the center name switches tabs). Both red banners (coverage gaps, overtime) render through the page-local
  `CollapsibleBanner`: the title row is a button that collapses the banner to one line with a short
  summary ("5 days · Warsaw", "2 issues"); collapsed ids persist per browser in
  `peopleos.ws.collapsedBanners`.
  Edits don't recompute the saved `fairnessSnapshot`/`balances`, but the next month's generation
  reads the saved assignments directly, so manual edits do count towards everyone's history.
  **Auto-save** runs 1.5s after an *edit* only (swap, assign, remove, move, comment, leave): `lastSaved`
  (ref) holds the schedule object as loaded / generated / manually saved, and the effect skips it, so
  just opening a month writes nothing (it used to upsert on every open). Every edit builds a new
  schedule object, which is how a change is detected. A pending edit is flushed (`flushAutoSave()`)
  before another month loads, so switching months within 1.5s no longer drops it; manual Save and
  Delete cancel a pending auto-save. A failed auto-save shows "Auto-save failed: …".
- **24/7 on-duty view (Dashboard)**: the three centers' shifts are each in *local* time and chain
  "follow the sun" (Bangalore 07:00–15:00 IST → Warsaw 11:30–19:30 → Mexico City 11:30–19:30), so
  every `CENTERS` entry now carries a `tz` (IANA name). **Warsaw has winter hours**
  (`winterHours: '10:30 – 18:30'`): Poland is the only one of the three that changes clocks (India
  has no DST, Mexico City dropped it in 2022), so with fixed local hours winter time left a 1-hour
  gap after Bangalore and a 1-hour Warsaw/Mexico overlap. Starting Warsaw an hour earlier in winter
  pins its shift to 09:30–17:30 UTC year-round and makes the chain seamless (checked minute-by-minute
  over 2026–2027: no gaps, no overlaps). The manager agreed this with the Warsaw team. Always read
  hours through `scheduleGenerator.js`'s `centerHours(center, date)` (picks `winterHours` when
  `worldClock.js`'s `isWinterTime(tz, date)` says the zone is on winter time that day) or
  `centerHoursForMonth(center, month)` → `{ label, mixed }` (October/March label reads
  "11:30 – 19:30, from 25 Oct 10:30 – 18:30"), never `center.hours` directly. Users: `shiftWindow`,
  the Dashboard cards (`shift.hours`), the On-duty calendar description, the Work Schedule tabs,
  print header and ShiftModal, and the Excel/PDF titles (their legend says "Shift (hours above)" in
  a mixed month). `src/lib/onDuty.js`'s
  `getShiftTimeline(schedules, now)` builds concrete shift instances for each center for its own
  local yesterday/today/tomorrow, converts start/end to absolute instants via `Intl` offsets (no
  timezone library; a two-pass `zonedToUtc`, imported from `worldClock.js`, handles DST), attaches non-cleared assignments by
  `date|center` (date = that center's local date, so Mexico City's evening shift belongs to its own
  calendar day), and returns `{ current[], previous, next, hasSchedule }`. `current` is an array
  so overlaps and gaps still show honestly if the hours ever change again: with no shift running,
  the "On duty now" card says "gap in coverage" (and when the next shift starts) rather than hiding it. `Dashboard.jsx` shows Before (greyed) / On duty
  now (accent border) / Up next cards, each with the center's local hours plus the same window in
  the viewer's own browser time, and re-evaluates every 60s. While a shift is running, the On duty
  now card also gets `.card.is-now` (the same accent-tinted background as `.row-card.is-today`). Empty shifts show "No one scheduled".
- **Excel export**: `src/lib/scheduleExcel.js`'s `downloadScheduleExcel(month, people,
  schedule)` builds a multi-sheet `.xlsx` (one sheet per center, named e.g. `Warsaw` —
  matches `CENTERS[].id`) via `exceljs`, styled to mirror the app's own on-screen colors
  (`--accent`-tint for on-shift, `--bad`-tint for holiday, neutral for day off) rather than
  the arbitrary palette in the reference sheet this was modeled on. `exceljs` is ~270KB
  gzipped, so it's **dynamically imported** inside that function (`await import('exceljs')`)
  instead of statically at the top of the file — it lands in its own chunk that only
  downloads when someone actually clicks "Export Excel" on `WorkSchedule.jsx`, rather than
  bloating every page's bundle. Per person per day: `'S'` (on shift — a non-cleared
  assignment exists for that date/center/person), else `'H'` (public holiday for that
  center's country), else `'V'` for any leave (see "Vacation & sick days"), else `'D'` (day
  off, including weekends and cleared assignments). Row 3 is the legend: S Shift · D Day Off ·
  H Holiday · V Vacation (`addLegend()`; the PDF draws the same items). The date
  header row (day 1, day 2, …) uses real `Date` objects with `numFmt: 'd-mmm'`, not text, so
  they render as "1-Nov" while staying genuine dates. Day columns are 7 chars wide, not the
  ~5.5 that fits just the S/D/H letter — narrower than that and Excel renders the `d-mmm`
  header as `####` instead of truncating. Each person's "Employee name" cell also gets a
  distinct fill from a small cycling pastel palette (`EMPLOYEE_COLORS`), purely so adjacent
  rows are easier to tell apart — it never touches the S/D/H day-cell fills further right.
  `getDaysInMonth()` (in `holidays.js`, used here and by `scheduleGenerator.js`) used to build
  its month via a LOCAL-timezone `Date` constructor round-tripped through `.toISOString()`
  (UTC), which shifted every date back by one day in any positive-UTC-offset timezone — the
  export visibly ran "30 Sep – 30 Oct" instead of "1–31 Oct" for a browser in, e.g., CET. Fixed
  by building the day list from pure string/number arithmetic with no `Date`/ISO round-trip at
  all; the small remaining `Date` usages in `scheduleExcel.js` itself (`monthLabel`, the
  weekday-abbreviation label) pass `timeZone: 'UTC'` for the same reason. If you touch date
  logic anywhere in the work-schedule feature, prefer `Date.UTC()`/`getUTC*()` (or
  `timeZone: 'UTC'`, or plain string parsing) over local-timezone `Date` methods — see the same
  fix applied to `isWeekend`/`getDaysInMonth` in `holidays.js`, `dow`/`addOneDay`/`prevDay` in
  `scheduleGenerator.js`, and `fmtDate`/`fmtDay`/`fmtWeekday`/month-header labels in
  `WorkSchedule.jsx`.
- **"🏖️ Overtime holidays" (`WorkSchedule.jsx`)**: toolbar button (next to the "⚙️ Schedule Action" menu) that downloads
  `ULS_Overtime_247_<Month><Year>.xlsx` (e.g. `ULS_Overtime_247_November2026.xlsx`), an overtime payment request modelled on the Mexico HR template
  ("Solicitud de pago de horas extra", translated to English): one sheet per center (all three, an empty
  one says so), red title "Overtime payment request - <center>", columns ID / Full name / Overtime date
  (dd/mm/yyyy) / Overtime hours / Comments. One row per non-cleared shift on a national holiday of
  that center's country (`getHoliday` by date, not the stored `isHoliday` flag), from the on-screen
  schedule. ID = the profile's `personalNumber` (as text, keeps leading zeros; missing → blank cell with a
  note, plus a warning toast naming those people), hours = `OVERTIME_HOURS_PER_SHIFT` (8), comment =
  `OVERTIME_COMMENT` ("24/7 Ops duty"). Pure `holidayOvertimeRows()` + `buildOvertimeExcelFile()` in
  `scheduleExcel.js`.
- **Work-schedule email**: unlike accomplishments, there's no cron — the "📧 Email Schedule"
  item in the "⚙️ Schedule Action" menu on `WorkSchedule.jsx` (`handleSendEmail`) calls
  `sendScheduleEmailNow(month)` in `src/lib/githubActions.js`, which fires
  `.github/workflows/schedule-email.yml` (`workflow_dispatch` only) on demand. That workflow
  runs `scripts/send-schedule-email.mjs`, which re-reads `direct-reports.json` and
  `schedules.json` from the data repo, decrypts them, and emails **both** a `.pdf` and a
  `.xlsx` of the schedule (one page/sheet per center) as attachments via Resend — to a
  hardcoded `henry.ai.server@gmail.com` (`SCHEDULE_EMAIL_TO` env var in the workflow,
  mirroring `ACCOMPLISHMENTS_EMAIL_TO`'s pattern). The recipient isn't configurable from the
  UI; change the workflow's `SCHEDULE_EMAIL_TO` line to redirect it.
  **That address is a hard requirement, not a preference**: with the default
  `onboarding@resend.dev` sender (`FROM_EMAIL`/`SCHEDULE_EMAIL_FROM`), Resend rejects any
  recipient other than the Resend account's own verified address with a 403
  (`validation_error`, "You can only send testing emails to your own email address") — hit for
  real the first time this workflow ran, when `SCHEDULE_EMAIL_TO` was still
  `maximilian.bielecki@ul.com`. Sending to any other address requires verifying a domain at
  resend.com/domains and setting `SCHEDULE_EMAIL_FROM` to an address on that domain — until
  then, `SCHEDULE_EMAIL_TO` must stay `henry.ai.server@gmail.com`. The same restriction applies
  to the accomplishments email (same account, same default sender), so
  `ACCOMPLISHMENTS_EMAIL_TO` in `accomplishments-email.yml` was fixed to
  `henry.ai.server@gmail.com` too, before its first real send ever had the chance to hit the
  same 403 (every completed cron run up to that point had hit the "not the last Thursday" early
  exit, so the old `maximilian.bielecki@ul.com` default had never actually been exercised).
  The `.xlsx` reuses the exact same rendering code as the "Export Excel" button: `scheduleExcel.js`
  exports `buildScheduleWorkbook(workbook, month, people, schedule)` — the sheet-building half of
  what used to be all inside `downloadScheduleExcel` — plus `dayCode`, `FILL_SHIFT`,
  `FILL_HOLIDAY`, `FILL_DAYOFF`, and `EMPLOYEE_COLORS`, so the email script (which constructs
  its own `ExcelJS.Workbook` via a plain top-level `import ExcelJS from 'exceljs'`, no dynamic
  import needed — that's only a browser-bundle-size concern) never duplicates the sheet layout
  or the S/D/H classification logic; `downloadScheduleExcel` itself now just constructs the
  workbook, calls `buildScheduleWorkbook`, and handles the browser download.
  The `.pdf` has no browser equivalent to reuse (the "Print PDF" button just calls
  `window.print()` on the on-screen calendar) — `send-schedule-email.mjs` draws it from
  scratch with `pdfkit` (one A4-landscape page per center, drawn manually with `doc.rect`/
  `doc.text` — no table plugin), importing `dayCode`/`FILL_*`/`EMPLOYEE_COLORS` from
  `scheduleExcel.js` so its colors and S/D/H codes exactly match the Excel/on-screen versions.
  `pdfkit` is a normal `dependencies` entry (like `crypto-js`) even though only this CI-only
  script imports it — since nothing under `src/` ever imports it, Vite never bundles it into
  the browser build.
  **Fonts:** the PDF uses Liberation Sans (Regular/Bold/Italic TTFs in `scripts/fonts/`, SIL OFL 1.1,
  license file alongside), registered per document as `Sans`/`Sans-Bold`/`Sans-Italic`
  (`registerFonts()`, `FONT*` constants). Don't go back to pdfkit's built-in Helvetica: it only
  covers Latin-1 (WinAnsi), so Polish names (ś, ł, ż, ą…) came out garbled. Liberation Sans has the
  same letter widths as Helvetica/Arial, so the layout didn't change; pdfkit embeds only used
  glyphs. `scripts/fonts/` is CI-only (checked out by the workflow), never part of the web build.
  One pdfkit gotcha hit while building this: placing text at exactly
  `pageHeight - marginBottom` (the writable area's precise bottom edge) makes pdfkit think the
  text doesn't fit and silently insert a blank extra page, even though the coordinates were
  passed explicitly — the footer is drawn a few points higher (`pageHeight - 32`) with
  `{ lineBreak: false }` to avoid it. If you add more per-page text near a page edge, stay
  clear of that exact boundary.
  `scripts/send-schedule-email.mjs` can otherwise import `scheduleGenerator.js`/`holidays.js`/
  `scheduleExcel.js` directly (no reimplementation needed, unlike `dataStore.js`/`crypto.js`)
  because none of those three modules touch `import.meta.env` or any browser global.

## Directory layout

```
src/
  main.jsx            HashRouter + StrictMode entry point
  App.jsx             Auth gate, sidebar/nav shell, route table, theme + collapse prefs
                       (localStorage: peopleos-theme-light, peopleos-sidebar-collapsed),
                       plus an inline World Clock component (one compact line per city;
                       date + time-zone name live in the row tooltip, a "+1d"/"−1d" marker
                       only when the day differs — keep it that short: the full sidebar needs ~610px; two
                       `max-height` tiers in styles.css (≤760px, ≤540px, desktop only) compact
                       it so it fits windows down to ~430px — laptops with 125–150% Windows
                       scaling give Chrome only ~580–700px. Re-check those tiers when adding a
                       nav item. Below that the nav scroll area fades/scrolls rather than
                       running under the clock)
  lib/
    auth.js            Firebase Auth wrapper — used by App.jsx (VITE_ALLOWED_EMAIL)
    dataStore.js       GitHub-repo-as-database CRUD layer, one store per collection
    crypto.js          AES encrypt/decrypt helpers
    ai.js              chat() helper — the only LLM call site (AI proxy → OpenRouter, or
                        OpenRouter directly when VITE_AI_PROXY_URL is unset)
    autoTags.js        Prompts on top of ai.js: tags / takeaways / follow-up topics
    msGraph.js         Microsoft Graph: follow-ups ↔ Microsoft To Do sync, plus
                       uploadFileToSharePoint() for the Work Schedule's SharePoint upload
    githubActions.js   Fires the accomplishments-email and schedule-email workflows via
                       workflow_dispatch
    scheduleGenerator.js  CENTERS + generateSchedule() rota builder for WorkSchedule, plus
                       centerHours()/centerHoursForMonth() (season-aware shift hours: Warsaw's
                       winterHours) and SCHEDULE_TEAM/scheduleMembers()/defaultScheduleSelection()
                       (who's on a month's schedule, and who the "Select employees" step ticks)
    scheduleExcel.js   buildScheduleWorkbook() (shared with scripts/send-schedule-email.mjs)
                       + buildScheduleExcelFile() (→ { buffer, filename, mimeType }, shared by
                       "Export Excel" and "Upload to SharePoint") + downloadScheduleExcel() —
                       multi-sheet .xlsx of the work schedule via exceljs (dynamically imported,
                       its own chunk)
    holidays.js        Hardcoded PL/IN/MX holiday tables + date helpers used by the generator
    leave.js           Vacation / sick / other leave on direct reports (`leave` ranges): lookups,
                       add/merge, remove, remove-one-day — used by the generator, exports and UI
    leaveCoverage.js   New leave vs saved schedules: duty days, who covers, vacation refused when
                       nobody else is on duty, clearing the person off those days (pure)
    onDuty.js          getShiftTimeline — who's on 24/7 duty now / before / next, from saved
                       schedules + each center's local shift hours (Dashboard); shiftWindow()
                       (one center-day's shift as UTC instants) is shared with onDutyCalendar.js
    onDutyCalendar.js  buildOnDutyEntries()/calendarMarker()/planCalendarDiff() — the SharePoint
                       On-duty calendar entries for a month and the create/update/delete plan
                       against what's there (pure; msGraph.js's syncOnDutyCalendar() writes them)
    interviewTags.js   splitTags/tagKey/hasTag/computeTagCloud — interview tag parsing shared by
                       the Dashboard tag cloud and the Interviews page's tag filter
    teamMeetings.js    teamMeetingsFor() — team meetings a direct report took part in (participant
                       names, fuzzy; or logged for their team), for PersonDetail's Statistics (pure)
    cadence.js         lastOneOnOne/cadenceBadge/isOverdue — 1:1 cadence derived from
                       interviews, used by Dashboard.jsx and DirectReports.jsx
    archive.js         isArchived/archivedPerson/syncArchivedAt/pickablePeople/personLabel/
                       belongsToArchived — archived direct reports (hidden from active views and
                       dropdowns, restorable); pure, see "Archived direct reports"
    birthdays.js       parseBirthday/formatBirthdayValue/nextBirthday/fmtBirthdayLabel —
                       shared by DirectReports.jsx (ReportForm), PersonDetail.jsx, and
                       Dashboard.jsx, rather than duplicated the way anniversary math is
    locationFlag.js    Free-text location → ISO country code (getCountryCode) → flag image
                        URL, and → [lat, lon] city centroid (getCoords, used by WorldMapModal)
    sunPosition.js     Approximate subsolar point + terminator latitude, for WorldMapModal's
                        day/night shading
    worldContinents.js `LAND_POLYGONS` — real coastlines WorldMapModal draws inline as its
                        base map (no external image/network dependency). One-time generated
                        from `world-atlas`'s `land-110m.json` (Natural Earth 1:110m, public
                        domain) via `topojson-client`, flattened to plain [lon, lat] rings;
                        `world-atlas`/`topojson-client` are NOT runtime deps, only used to
                        produce this static file (`npm install --no-save world-atlas
                        topojson-client`, then `topojson.feature(...)` on `land-110m.json`'s
                        `land` object — see git history for the exact one-off script if this
                        ever needs regenerating at a different resolution). Each entry is one
                        polygon's rings (`[outer, ...holes]`) — WorldMapModal draws it as a
                        single `<path fill-rule="evenodd">` so holes (e.g. the Caspian/Aral
                        Sea inside Asia) render as open water. Don't flatten rings into
                        independent filled shapes again — that silently paints holes as land.
    worldClock.js      CLOCKS (Warsaw/Chicago/Bangalore/Mexico City, each with a converter
                        `region` label) + fmtTime/fmtDate/fmtTzAbbr/fmtTzFull, shared by
                        App.jsx's sidebar widget and WorldMapModal's clocks table + time
                        converter; also the one Intl wall-clock↔instant helper set
                        (zonedToUtc/localDateStr/localTimeStr/isWinterTime) that onDuty.js and
                        scheduleGenerator.js import too
    imageUtils.js      Client-side avatar photo resizing before storing as base64
    tokenSync.js       pullMsGraphToken()/pushMsGraphToken() — shares the Graph token across
                        devices via app-settings.json (newer `exp` wins)
    settings.js        Browser-local (localStorage) user settings — getMsGraphToken()/
                        setMsGraphToken() (read by msGraph.js, written by the Settings page),
                        plus getMsGraphTokenInfo()/tokenHasAnyScope() + TODO_SCOPES/
                        SHAREPOINT_WRITE_SCOPES: decodes the token's scopes/expiry for display
    copilotExport.js   buildExportModel() (pure) + buildExportDocx() (docx, dynamic import) — the
                        Settings page's "Export for Copilot" Word file for the user's OneDrive
    healthChecks.js    CONNECTIONS + runConnectionCheck() — the Settings page's "🔌 Connections"
                        card: one cheap read-only live check per external service (AI proxy GET
                        health, Firebase getIdToken(true), data repo GET /repos, Graph GET /me,
                        Actions token GET workflows) → { status: ok|warn|error|off, detail, ms }
    pwa.js             Service-worker registration + update banner state, install prompt
                        capture (subscribePwa/applyUpdate/promptInstall/isStandalone/isIOS)
  sw-template.js       Service-worker source; NOT imported — vite.config.js's serviceWorker()
                       plugin fills in the precache list/version and emits dist/sw.js
  pages/
    Dashboard.jsx      Team stats, then collapsible sections: 24/7 on duty (before/now/next), follow-ups, anniversaries | birthdays (two columns,
                       unacknowledged recent ones + last-passed row greyed + next 3, each with an "acknowledged" tick), 1:1s overdue, recent conversations (5 newest by
                       interview `date`, not storage order; same day → latest `createdAt` first)
    DirectReports.jsx  Team roster CRUD, grouped by team, plus the archive view; also exports `Avatar`,
                       `ReportForm`, `StatusBadge`
    PersonDetail.jsx   Per-person profile + interview history + AI follow-up topics, plus the
                       "📊 Statistics" modal (interviews by type, per month, every date)
    Interviews.jsx     1:1 / skip-level / hiring / exit / performance / team-meeting log,
                       plus the statistics panel (weekly chart, most/fewest interviews)
    FollowUps.jsx      Action-item tracker, optional person link (dropdown sorted A–Z by
                        first name, i.e. `localeCompare` on the stored "First Last" name), optional Outlook sync
                        (per-row one-way push, or "Sync with Outlook" for a full two-way
                        reconciliation across every follow-up);
                        exports `urgencyLabel`
    Notes.jsx          Freeform scratchpad; pin, archive/unarchive, search
    Accomplishments.jsx  Monthly wins log, per person or per team; "send this month's email"
    WorkSchedule.jsx   Monthly office/homeoffice rota with country holiday awareness
    Checklists.jsx     Checklist templates + runs (list page, TemplateForm editor, ChecklistRun
                        checklist used in-app and as the /checklist/:id pop-out window; exports
                        popOutRun)
    Settings.jsx       "🔌 Connections" card first (ConnectionsCard: a green/amber/red/grey
                        light per external service via healthChecks.js, all run on open and
                        via "↻ Check again", the Graph row re-runs when the token changes;
                        `.conn-*` styles), then browser-local settings — the Microsoft Graph token form
                        (backs msGraph.js via settings.js), with instructions for generating
                        one from Graph Explorer, the "Export for Copilot" card (OneDrive export,
                        see Architecture), plus the "Install on your phone" PWA card and the
                        "Teams caption grabber" card (Open / Copy link for the bookmarklet page, the
                        Windows exe release download and its IT sheet)
  components/
    DraggableModal.jsx  Shared draggable modal shell used by every "add/edit" form
    LeaveEditor.jsx    LeaveModal ("🌴 Vacation" button) + LeaveEditor (entries, add form, staffing
                       warning); fmtLeaveRange is shared with the Work Schedule stats modal
    WorldMapModal.jsx  Full-screen world map (opened from the sidebar's World Clock):
                        day/night terminator + a dashed solar-noon meridian line through the
                        sun position, a pin per active direct report's resolved location
                        (hover tooltip with photo/name; pins sharing a city cluster into one
                        badge), and a clocks table (same cities as `worldClock.js`'s CLOCKS)
                        alongside the map. Under the clocks table, a "Convert a time" form
                        (`TimeConverter`): pick a region (India/Poland/Mexico/USA, i.e.
                        `CLOCKS[].region`; USA = Chicago), enter a date + time, and every
                        other city shows the same instant (with a ±day badge when the date
                        changes). Conversion uses `zonedToUtc`/`localDateStr`/`localTimeStr`
                        from `worldClock.js` (Intl, DST-correct on both ends); a time skipped
                        by a spring-forward change is called out rather than silently moved.
                        The base map itself is drawn inline from
                        `src/lib/worldContinents.js`'s real coastline data (Natural Earth,
                        generated once — see that file's header) — deliberately not an
                        external image. An earlier version hotlinked a
                        Wikimedia map image; that rendered as a black rectangle for at least
                        one user on a restrictive/corporate network, so don't reintroduce an
                        external image dependency here. It renders via `createPortal(…,
                        document.body)`: it's opened from inside the sidebar, which is
                        `position: sticky` (= its own stacking context), so rendered in place its
                        z-index only ranked it within the sidebar and any faded (`opacity < 1`)
                        main-content element — e.g. the Dashboard's greyed "last passed"
                        anniversary/birthday rows and "Before" duty card — painted on top of it.
                        Portal any future overlay launched from the sidebar the same way.
                        Draggable by its header via `useDraggable()` (exported from
                        `DraggableModal.jsx`, the same hook DraggableModal itself uses) — it
                        isn't a DraggableModal because of its wide custom layout. The hook
                        ignores mousedowns on buttons inside the handle, so the × still clicks.
public/
  manifest.webmanifest PWA manifest (relative paths, no repo-name dependency)
  icons/               App icons — icon.svg source + 192/512/maskable/apple-touch PNGs
  404.html             GitHub Pages deep-link redirect
scripts/
  send-accomplishments-email.mjs   CI-only Node script; re-implements dataStore's read+decrypt
  fonts/               Liberation Sans TTFs + OFL license for the schedule email's PDF
  send-schedule-email.mjs   CI-only Node script; imports scheduleGenerator.js/holidays.js/
                       scheduleExcel.js directly (they're import.meta.env-free) but still
                       re-implements dataStore's read+decrypt like the script above; builds
                       and emails a .pdf (via pdfkit) + .xlsx (via buildScheduleWorkbook)
.github/workflows/
  deploy.yml               Build + deploy to GitHub Pages on push to main
  accomplishments-email.yml Thursday cron + manual dispatch for the monthly email
  schedule-email.yml       Manual dispatch only — "📧 Email Schedule" on WorkSchedule.jsx
```

Data collections (each a JSON file in the **separate, private** data repo — default name
`people-os-data` — encrypted at rest): `direct-reports.json`, `interviews.json`, `notes.json`,
`follow-ups.json`, `schedules.json`, `accomplishments.json`, `workflows.json`,
`workflow-runs.json`, `app-settings.json` (synced app settings; currently only the Graph token),
`event-acks.json` (Dashboard: acknowledged anniversaries/birthdays).

## Conventions to follow when editing

- **Page components own their data fetching.** Each `src/pages/*.jsx` calls the relevant
  store(s) directly in a `useEffect`/`load()` pattern — there's no global state manager
  (no Redux/Zustand/Context for data). Follow that pattern for new pages rather than
  introducing one.
- **Forms use `DraggableModal`.** Add/edit forms across the app render inside
  `<DraggableModal title=... onClose=...>`; reuse it rather than building a new modal shell.
  `closeButton` adds an orange (`btn primary`, on request) "Close" button to the title bar (`.modal-head`/`.modal-close`; the drag
  hook ignores clicks on it) — opt-in, currently only Employee stats.
  A modal that genuinely needs its own shell (e.g. `WorldMapModal`) should still be draggable
  via the exported `useDraggable()` hook rather than a copy of the drag logic.
- **Cross-page exports are normal here.** `DirectReports.jsx` exports `Avatar` and
  `ReportForm`; `FollowUps.jsx` exports `urgencyLabel`. `Dashboard.jsx`, `PersonDetail.jsx`,
  and `WorkSchedule.jsx` import these directly. It's a small app — don't over-abstract this
  into a shared `components/` file unless asked.
- **New persisted collections** go through `makeStore()` in `dataStore.js` and get a `.json`
  filename. Export a `<name>Store` alongside the existing ones.
- **`base: '/people-os/'` in `vite.config.js`** must keep matching the GitHub Pages repo
  name — don't change one without the other. (The PWA manifest and service worker derive
  everything from `base`/their own scope, so they need no change when it moves.) `githubActions.js`'s `APP_OWNER`/`APP_REPO`
  constants (and, cosmetically, `ai.js`'s `APP_URL`) are also hardcoded to
  `HenryAI-stack/people-os`; update them together if the repo moves.
- **Everything must work on a phone** (the app is installed as a PWA). Check new UI at ~390px
  wide: wrap row buttons in `.row-actions`, don't rely on hover-only affordances (add them to the
  `@media (hover: none)` block), and launch any new overlay from the sidebar via `createPortal`
  (the drawer is `position: fixed` and its own stacking context, like the sticky desktop
  sidebar).
- **Edit buttons carry a pencil icon** (on request): every "Edit" / "Edit profile" button has the
  `btn-edit` class, whose `::before` is a CSS-mask pencil in `currentColor` (white on orange, dim on
  ghost). Add the class to any new Edit button rather than an emoji or an inline SVG.
- Styling is hand-rolled CSS variables (`var(--accent)`, `var(--bad)`, `var(--border)`,
  `var(--text-dim)`, `var(--text-faint)`, …) in `src/styles.css` — match the existing look
  rather than adding a UI library. Dark is the default; `body.light` is the light theme.

## Known quirks worth knowing

- **Auth is a single allowed email, not a domain.** `auth.js` checks `result.user.email`
  against `VITE_ALLOWED_EMAIL` exactly; there is no domain-allowlist mode. `deploy.yml`,
  `.env.example`, and `INSTALLATION.md` all agree on this. (An older `VITE_ALLOWED_DOMAIN`
  is fully gone — don't reintroduce it.)
- `scripts/send-accomplishments-email.mjs` re-implements `dataStore.js`'s GitHub read +
  base64 + AES-decrypt by hand (it can't import browser code that uses `import.meta.env`).
  If you change the storage format, encryption, or file layout in `dataStore.js`/`crypto.js`,
  update this script to match.
- Anniversary-date math is duplicated (`nextAnniversary` in `Dashboard.jsx` vs.
  `getNextAnniversary` in `PersonDetail.jsx`) with slightly different return shapes. If you
  touch one, check whether the other needs the same fix. Birthday math deliberately avoided
  repeating this mistake — `src/lib/birthdays.js` is the one implementation both pages import.
- `msGraph.js` and `githubActions.js` both rely on tokens that are either short-lived
  (the Microsoft Graph token, ~1h) or narrowly scoped (`VITE_GH_ACTIONS_TOKEN` —
  "Actions: write" on this repo only). Both features degrade to a clear error string when
  the token is absent or expired; that's intended. The Graph token is the one exception to
  "env vars are build-time only": it's normally set at runtime from the Settings page
  (`localStorage`, via `settings.js`), specifically so refreshing the ~1h-lived token doesn't
  need a rebuild+redeploy. `VITE_MS_GRAPH_TOKEN` still works as a build-time fallback when
  nothing is stored locally.

## Environment variables

Local dev: `cp .env.example .env` and fill in. `.env.example` lists all 14 build vars and is
kept in sync with `import.meta.env.*` usage in `src/` and with `deploy.yml` (verified — no
gaps in any direction). Production: the same names are stored as GitHub Actions repository
secrets and injected at build time. `deploy.yml` is the definitive list of what the app build
consumes; `accomplishments-email.yml` and `schedule-email.yml` list what those two email jobs
consume (`RESEND_API_KEY`, `ACCOMPLISHMENTS_EMAIL_TO`, and `SCHEDULE_EMAIL_TO` are server-side
only and not in `.env.example`).

| Variable | Used by | Purpose |
|---|---|---|
| `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID` | app build | Firebase project config (auth only) |
| `VITE_ALLOWED_EMAIL` | app build (`auth.js`) | The single Google account allowed to log in |
| `VITE_GITHUB_OWNER`, `VITE_GITHUB_REPO`, `VITE_GITHUB_TOKEN`, `VITE_GITHUB_BRANCH` | app build + both email jobs | Data-repo access — the PAT is bundled client-side, scope it narrowly |
| `VITE_ENCRYPTION_SECRET` | app build + both email jobs | AES passphrase for all records — never rotate once real data exists |
| `VITE_AI_PROXY_URL` | app build (`ai.js`) | URL of the Vercel AI proxy (`…/api/chat`) — the intended way to enable AI features (tags, takeaways, follow-up topics, exec summary, AI improve). When set, `VITE_OPENROUTER_API_KEY` is unused and should be removed |
| `VITE_OPENROUTER_API_KEY` | app build (`ai.js`) | Fallback only (no proxy URL): OpenRouter key used straight from the browser; account needs credit |
| `VITE_OPENROUTER_MODEL` | app build (`ai.js`) | Optional model-slug override; falls back to `ai.js`'s `MODEL` default. Set when OpenRouter retires the current slug (with the proxy, its `OPENROUTER_MODEL` wins) |
| `OPENROUTER_API_KEY`, `FIREBASE_PROJECT_ID`, `ALLOWED_EMAIL` (+ optional `OPENROUTER_MODEL`, `ALLOWED_ORIGINS`) | Vercel env of `ai-proxy/` | Server-side only, set in the Vercel project, never in GitHub secrets — see `ai-proxy/README.md` |
| `VITE_MS_GRAPH_TOKEN` | app build (`msGraph.js`) | Build-time fallback Graph token for Outlook / Microsoft To Do sync; expires ~1h. Normally set instead from the Settings page at runtime (`localStorage`, no rebuild needed) — see `src/lib/settings.js` |
| `VITE_GH_ACTIONS_TOKEN` | app build (`githubActions.js`) | Fine-grained PAT, "Actions: write" on this repo only, for the manual "send email now" button and the "Email Schedule" menu item |
| `RESEND_API_KEY` | both email jobs | Server-side Resend API key, shared by both the accomplishments and work-schedule emails |
| `ACCOMPLISHMENTS_EMAIL_TO` | accomplishments email job (workflow env) | Recipient of the monthly summary (currently hardcoded in the workflow) |
| `SCHEDULE_EMAIL_TO` | schedule email job (workflow env) | Recipient of the work-schedule PDF+Excel email (hardcoded to `henry.ai.server@gmail.com` in `schedule-email.yml` — the Resend account's own verified address; see the note under Work-schedule email above before changing it) |

**Security note**: the data-repo PAT, encryption secret, Graph token, and Actions token all
ship inside the client-side JS bundle (and the OpenRouter key too, but only in the no-proxy
fallback). That's an accepted, documented tradeoff for this single-user tool (see
`INSTALLATION.md`) — don't "fix" it by moving secrets around without understanding the intended
threat model first. Keys kept server-side: `RESEND_API_KEY` (which is why the email send goes
through a GitHub Actions workflow rather than the browser) and, with the AI proxy, the
OpenRouter key (in Vercel).

## Commands

```bash
npm install
npm run dev       # vite dev server
npm run build     # production build to dist/
npm run preview   # preview the production build locally
```

There is no `npm test` or `npm run lint` script — don't assume either exists when writing
CI steps or pre-commit instructions.

`package-lock.json` is committed and both workflows run `npm ci`, so keep the lockfile in
sync with `package.json` (run `npm install` locally after changing deps and commit the
lockfile change).

To exercise the monthly email script locally, set the env vars from the table above
(`VITE_GITHUB_*`, `VITE_ENCRYPTION_SECRET`, `RESEND_API_KEY`) plus `FORCE_SEND=true`
(optionally `FORCE_MONTH=YYYY-MM`) and run `node scripts/send-accomplishments-email.mjs`.

## Deployment

Push to `main` → `.github/workflows/deploy.yml` builds with Node 22, injects the secrets
above, and deploys `dist/` to GitHub Pages via `actions/deploy-pages`. There's no staging
environment or preview-deploy step — `main` is production. The `accomplishments-email.yml`
and `schedule-email.yml` workflows are independent of deploy: the former is a Thursday cron
plus manual `workflow_dispatch`, the latter `workflow_dispatch`-only — both fired from the
app via `githubActions.js`.

## Standalone tools (`public/tools/`)

Plain HTML pages that ship next to the app but are not part of the React SPA, served at
`/people-os/tools/…`. The service worker deliberately skips this path (see `src/sw-template.js`),
so these pages always load from the network instead of being replaced by the app shell.

- `caption-grabber.html` — install page for the Teams caption grabber bookmarklet (captures Teams
  web live captions during a call and copies the transcript for interview notes). The bookmarklet
  is embedded as a minified, URI-encoded `javascript:` string in the page's script; the readable
  source is `caption-grabber.js`. After editing the source, re-minify it (e.g. terser) and replace
  the `BM` string in the HTML. Teams enforces Trusted Types, so the bookmarklet builds its panel
  with DOM APIs only (no `innerHTML`).

## AI proxy (`ai-proxy/`)

A separate **Vercel** project (Root Directory `ai-proxy`, free Hobby plan), not part of the
Vite build or GitHub Pages. One function, `POST /api/chat` (`api/chat.js` →
`lib/handler.js`'s `createHandler()`), forwards PeopleOS's chat completions to OpenRouter with
the server-side `OPENROUTER_API_KEY`. Added because the company laptop's network filter blocks
`openrouter.ai`; the proxy is meant to sit on `ai.cloudplay.at` (CNAME at the existing DNS
provider — `cloudplay.at` is **not** on Cloudflare, hence Vercel rather than a Cloudflare Worker).
Checks, in order: CORS origin (`ALLOWED_ORIGINS`, default github.io + cloudplay.at + localhost),
config present, Firebase ID token verified with `jose` against Google's securetoken JWKS
(issuer/audience = `FIREBASE_PROJECT_ID`, a comma-separated list since RecruitOS shares the proxy; issuer and audience must name the same project), `email_verified` and email == `ALLOWED_EMAIL`
(case-insensitive) — the same single-account rule as `auth.js`. It forwards only
`model`/`max_tokens` (capped at 4000)/`messages`, rewrites an upstream 401 to 502 (proxy key
problem, not the user's sign-in) and passes other statuses through. `GET` (after the same auth) is a free
health ping for Settings → Connections: it calls OpenRouter's `GET /api/v1/key` (key info, no
model call) and returns `{ ok, model, openrouter: { ok, status, label, usageMonthly,
limitRemaining, isFreeTier, message } }` with 200 whenever the proxy itself works. (OpenRouter's
`/api/v1/credits` account balance needs a *management* key, so it isn't shown.) A proxy deployed
before this answered GET with 405 "Use POST."; the client treats that as "reachable, redeploy". `createHandler({ env, jwks,
fetchImpl })` takes its dependencies so `test/handler.test.js` runs offline (`cd ai-proxy && npm
test`, Node's built-in runner). Its own `package.json`/lockfile (`jose` only); the app's
`package.json` is untouched. `vercel.json` sets `maxDuration: 60` and an `ignoreCommand` so
Vercel only redeploys when `ai-proxy/` changed. Setup steps: `ai-proxy/README.md`.

## Desktop tools (`desktop/`)

- `desktop/caption-grabber/` — Windows (.NET 10 WinForms) version of the caption grabber for the Teams
  desktop app. Reads Teams live captions through UI Automation (WebView2 exposes the page: HTML id →
  AutomationId, class → ClassName); parsing lives in `Capture/CaptionParser.cs` and is unit-tested on
  fake trees in `CaptionGrabber.Tests`. Not part of the web build. `.github/workflows/caption-grabber-desktop.yml`
  tests and publishes one self-contained `CaptionGrabber.exe` on `windows-latest`; on `main` it creates
  or updates the release `caption-grabber-v<Version>` (bump `<Version>` in the csproj for a new release).
  The install page links `releases/latest/download/CaptionGrabber.exe`. Its README doubles as the
  IT-approval sheet (what it reads, no network, no admin rights, local files only).
