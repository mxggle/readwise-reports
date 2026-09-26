# Reading Hub MVP

Implementation scope: durable local RSS/Atom subscriptions, an independent reading stream,
read/save state, search, source management and OPML import, plus the confirmed report
visibility and AI-status repairs. Existing report generation and subscriptions remain available.
X authentication, AI enrichment of hub items, cross-device hosting, highlights and full-text
web extraction are later milestones. Feed-provided content is explicitly labelled.

## Shared integration contract

- The existing local Hono server serves `/hub`, `/hub/app.js`, `/hub/styles.css`.
- UI files: `panel/hub/index.html`, `panel/hub/app.js`, `panel/hub/styles.css`.
- HTML token placeholder: `__PANEL_TOKEN__`; mutations send `x-panel-token`.
- Backend: `scripts/src/hub/routes.ts` exports `hubRoutes(options?)` returning Hono.
  Parent mounts it at `/api/hub` behind existing guards. Options allow a temporary DB path
  and injected fetcher for tests. Production data: `generated/reading-hub.sqlite`, configurable
  with `READING_HUB_DB`. No private contents are exported to `docs/`.
- Responses: `{success:true,data:...}` or `{success:false,error:string}`.
- All IDs are strings. All timestamps are ISO strings or null. Source shape:
  `{id,title,url,category,enabled,lastFetchedAt,lastSuccessAt,lastError,entryCount,unreadCount}`.
- Entry shape: `{id,sourceId,sourceTitle,category,title,url,author,publishedAt,ingestedAt,
  contentText,contentKind,read,saved}`. `contentKind`: `feed-content` or `excerpt`.
  Render content as text, never trust feed HTML. List may omit contentText (or provide preview).
- `GET /sources` -> Source[]. `POST /sources` body `{url,title?,category?}` -> Source.
- `PATCH /sources/:id` body `{title?,category?,enabled?}` -> Source. Disabling keeps entries.
- `GET /catalog` -> `{id,title,url,category}[]` of the eight reviewed broad feed candidates.
  No automatic subscription on server boot. UI supports subscribing from catalog.
- `POST /import` body `{opml:string}` -> `{added:number,duplicates:number,errors:string[]}`.
  Validate each feed independently; no remote fetch necessary to import.
- `POST /refresh` body `{sourceId?:string}` -> `{results:[{sourceId,status,added,error?}]}`.
  Status: `ok`, `not-modified`, `failed`, or `busy`. Bound concurrency and response time.
- `GET /entries?view=all|today|saved&sourceId=...&category=...&q=...&unread=true&limit=50&offset=0`
  -> `{items:Entry[],total:number}`. Today uses local configured timezone, no AI filtering.
- `GET /entries/:id` -> Entry including full available contentText.
- `PATCH /entries/:id` body `{read?:boolean,saved?:boolean}` -> Entry.
- Search must support literal Chinese/Japanese substrings and must not interpolate SQL.
- Persist all valid feed entries; repeated ingestion updates content without resetting read/save.
  Stable source identity + guid (URL fallback), no silent cap or age-based selection on ingestion.
- A failed refresh preserves entries and previous validators. Conditional HTTP headers advance
  only after successful persistence. Fetches need timeout, body-size limit and redirect checks.
- User-supplied feeds must be public HTTP(S) URLs. Reject credentials/private network targets.
  XML parser must reject document types/entities; image-only or short entries remain valid.

## Validation gates

Focused storage/ingestion/API tests, feed outage and malformed AI regressions; full typecheck
and existing test suite; browser workflows for add/refresh/read/save/search/OPML and responsive
layout; real public feed smoke checks kept separate from fixture checks. No publishing required.

## Implemented delivery

Three subagents implemented the ingestion/store/API, reader UI, and report reliability changes;
the parent integrated the server, CLI status, documentation and note.com status handling, then
performed browser acceptance. A separate review pass checked the backend for loss of saved
content and transport/parser edge cases before delivery.

- Launch with `pnpm hub`; reader `/hub`, existing administration panel `/`.
- Local starter library: the eight reviewed catalog feeds were added through the UI and refreshed.
  Initial live collection returned 205 entries; a second collection in an isolated test library
  added zero duplicates. All eight sources responded successfully during acceptance.
  The final refresh after parser fixes collected one newly available item, bringing the
  delivered local library to 206 entries. All sources remained healthy.
- SQLite close/reopen retained read/save state. Browser reload also retained saved state.
  Temporary browser test read/save changes were restored to unread/unsaved.
- Final local validation: `pnpm typecheck`, all 154 tests across 25 files, `node --check
  panel/hub/app.js`, all four skills listed as ready, and `git diff --check` passed. The strict
  MkDocs build passed using the isolated Python environment from the review; its two existing
  informational documentation notices remain.
- Desktop 1280 × 720 and mobile 390 × 844 views were inspected. Source selection, article reading,
  excerpt disclosure, saved view, Japanese search, mobile navigation and mixed OPML import
  (one duplicate, one invalid private URL) were exercised. No browser errors remained.
- The legacy 92-feed blog list can be exported using `pnpm --silent hub:legacy-opml` and
  explicitly imported. Existing subscriptions, reports and dedup history are not migrated or erased.

### Boundaries

Refresh is manual in this MVP. The collector uses three concurrent workers, a 15-second source
timeout and a 45-second refresh budget; deferred sources are attempted ahead of recently checked
ones on the next refresh. Feeds are limited to 5 MB and OPML imports to 1 MB / 500 subscriptions.
These limits report errors or deferral rather than removing existing entries.

The reader renders feed text, not extracted full web articles. Social cards/X access, hub AI
translation and ranking, automatic refresh scheduling, highlights, private remote access and
cross-device sync remain subsequent work. Existing report AI failures are now visible and newly
degraded items remain retryable within source lookback windows; their historical provider failure
root cause, raw-snapshot replay/backfill, old hidden processed entries and taxonomy/filter settings
are not fully repaired by this MVP. No live paid AI call, report publication, commit or push was made.
