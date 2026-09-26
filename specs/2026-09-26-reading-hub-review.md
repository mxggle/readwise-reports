**Readwise Reports: engineering review and personal reading hub proposal**

Review date: 2026-09-26, Asia/Tokyo. Code baseline: `4ff84e9`.

This is a review and proposed design, not an implemented migration. Application code, subscriptions, credentials, scheduled jobs, and publication settings were not changed.

**1. Product direction confirmed in this conversation**

The intended product is a personal hub for comprehensive RSS and high-quality reading. Coverage should extend to general news and personal interests. AI and programming remain useful categories, rather than defining all relevance. The user did not select a daily time or item limit; the hub must support browsing independently of a digest.

The core experience should support three different intentions:

- **Catch up:** browse recent news, social posts, and subscriptions in a complete, filterable timeline.
- **Read deeply:** open selected articles with original text, optional translation, evidence-bounded summaries, and reading progress.
- **Keep:** save articles, highlights, and notes in a searchable personal library; export durable material when desired.

A daily digest becomes one view over that collection. Selection for a digest must never be the condition for retaining or finding an item.

**2. What the current project actually provides**

| Component | Verified behavior | Implication |
|---|---|---|
| `hn` | 92 configured blog RSS feeds; last 48 hours; up to 15 selected articles | The manifest/comment says 90 and the skill title says HackerNews, but this is a curated blog digest, not an HN front-page feed |
| `readwise` | Reader documents and highlights, updated within 24 hours; classification; up to 8 article analyses | Reader can already contain RSS, newsletters, and saved social content; this integration is broader than its name suggests |
| `note-com-jp` | Four AI hashtags, popular/new listings, free readable articles, up to 5; Chinese summary and simplified Japanese | Useful learning channel, but narrow coverage and popularity-driven selection |
| `github-trends` | Newly created repositories within a date window, sorted by total stars, up to 10 | Does not measure daily star growth or discover older repositories becoming popular |
| Website | Markdown reports and indexes rendered by MkDocs | A useful archive; lacks persistent per-item reading state and a complete reading inbox |
| Local panel | Skill configuration, source-code/prompt editor, run history, report viewer | An operator interface, not a subscription or reading interface |
| Kernel | Plugin discovery, AI abstraction, SQLite dedup, writers | A useful base that can be extended without replacing every skill |

The source count alone is not the main bottleneck. The project has many technical blogs, but relatively few content categories and presentation modes. Source lists, topic preferences, scoring, and report layout are also coupled to code.

**3. Confirmed engineering findings**

Priorities below are scoped to this personal application. P1 means address before expanding the pipeline substantially; P2 means address in the first hub iteration.

**P1 — Items can disappear from the report workflow without ever being shown.**

The Readwise renderer limits `READ` to 3, `SKIM` to 5, and `SAVE` to 5, but the skill subsequently marks every fetched fresh item as processed. Excess items in those categories are absent from the report and skipped on later dates. They may remain in Readwise and local raw snapshots, so this is not deletion of the original content; it is loss of discoverability in this product.

Evidence: [rendering limits](/Users/harry/code/readwise-reports/skills/readwise/lib/markdown.ts:63), [marking all fresh items](/Users/harry/code/readwise-reports/skills/readwise/index.ts:64). A local fixture with 6 `READ` items rendered only 3 item URLs.

Proposed correction: persist all ingested entries, and separate `ingested`, `enriched`, `selected for digest`, and `read by user`. For a short-term report repair, include a complete backlog/list and do not treat invisible items as delivered.

**P1 — Repeated AI failures are being published as completed runs.**

All seven HN reports dated September 18–24 have `degraded: true`. September 24 contains placeholder scores of 15/30; equal scores preserve input order, allowing early-listed feeds to dominate selection. The September 24 note report says all 5 articles failed summary or rewriting. Six of its seven reports in this window are degraded; the remaining report contains no selected articles, which is not evidence of a successful AI run.

The latest seven available Readwise reports contain the exact fallback conclusion template. That confirms fallback content in the output, not the underlying cause. The publisher increments its failure counter only when a skill throws; caught AI errors and degraded results can therefore appear operationally successful. These skills also mark degraded items processed, limiting automatic recovery on a later day.

Evidence: [HN September 24 report](/Users/harry/code/readwise-reports/docs/hn/2026-09-24.md:1), [note September 24 report](/Users/harry/code/readwise-reports/docs/note-com-jp/2026-09-24.md:14), [Readwise fallback](/Users/harry/code/readwise-reports/skills/readwise/index.ts:112), [publisher result handling](/Users/harry/code/readwise-reports/scripts/src/publish-daily.ts:33).

Proposed correction: expose structured `ok / partial / failed / empty` statuses for fetching and AI separately; retain failed enrichment jobs for retry; label fallback content explicitly; show provider/model/error category and last successful enrichment. Preserve usable raw entries during AI outages. Do not display placeholder rankings as a recommended reading order.

The checkout does not contain historical provider/run logs or raw report snapshots beyond the placeholder directory. Whether the observed failures came from credentials, quota, model compatibility, networking, or another cause remains unverified.

**P1 — Invalid but parseable AI output can be reported as healthy.**

HN scoring accepts a `results` array without checking that every requested index is present or every score is finite and valid. An empty array produces zero scores and zero failed batches; the digest then inserts default scores while its AI status remains `ok`. Summarization failure is also not included in the digest's scoring-derived health status.

Evidence: [score ingestion](/Users/harry/code/readwise-reports/skills/hn/lib/scoring.ts:135). A local stub returning `{"results":[]}` reproduced `scores=0`, `failedBatches=0`, and `status=ok`.

Proposed correction: validate the result schema and index coverage; track per-item failures; separate scoring, summary, and highlights status. Cache successful enrichment using content hash, task kind, and prompt version.

**P2 — The RSS parser can select an Atom API link instead of the article.**

The regular expression for `rel="alternate"` assumes attribute order. With a self link first and an alternate link whose `href` precedes `rel`, parsing falls back to the self link. A local fixture reproduced this with `https://example.com/api/entry` returned instead of `https://example.com/article`.

Evidence: [Atom link extraction](/Users/harry/code/readwise-reports/skills/hn/lib/feeds.ts:183).

Proposed correction: use a maintained RSS/Atom parser and test attribute order, namespaces, stable GUIDs, encoded markup, missing dates, enclosures, and invalid XML. Choose dependencies during implementation after compatibility checks.

**P2 — Short excerpts are being asked to support long-form conclusions.**

HN descriptions are truncated to 500 characters on ingestion. AI scoring receives at most 300 characters; summary prompts ask for 4–6 sentences including technical findings and conclusions. Readwise analysis prefers an existing summary over full text and caps input at 1,200 characters. This is insufficient evidence for reliable deep-reading analysis and can encourage unsupported detail. This review did not establish that every current summary is incorrect.

Evidence: [RSS truncation](/Users/harry/code/readwise-reports/skills/hn/lib/feeds.ts:190), [summary requirements](/Users/harry/code/readwise-reports/skills/hn/lib/scoring.ts:170), [Readwise analysis input](/Users/harry/code/readwise-reports/skills/readwise/lib/analyze.ts:38).

Proposed correction: record `full text / excerpt / metadata only`; preserve available full content; fetch selected article bodies when accessible; label excerpt-based summaries and avoid claims beyond their evidence. Translation, paraphrase, and factual summary should be separate actions.

**P2 — Configuration contains controls that do not govern execution.**

`filters.excludeTags`, `filters.blockDomains`, `dedup.enabled`, and `dedup.keyField` are accepted by the manifest schema but are not applied by the current runtime/skills. `schedule.cron` is displayed, while actual invocation is external and runs all enabled skills. Some language/tone/item settings are also implemented only by particular skills.

Evidence: [manifest schema](/Users/harry/code/readwise-reports/scripts/src/kernel/types.ts:25), [runtime](/Users/harry/code/readwise-reports/scripts/src/kernel/runtime.ts:17), [publisher loop](/Users/harry/code/readwise-reports/scripts/src/publish-daily.ts:35).

Proposed correction: distinguish descriptive metadata from enforced controls, implement shared filters once, and add configuration behavior tests. Source polling intervals should be owned by an actual scheduler, with visible next-run and last-success times.

**P2 — Dedup recovery does not match the current output layout.**

`backfill:processed` scans only JSON files directly under `generated/raw/`, whereas the writer stores files under `generated/raw/{skill}/{date}.json`. It also assumes the Readwise report shape for every file. HN currently writes no raw snapshot, so its processed set cannot be reconstructed with this path either.

Evidence: [backfill scanner](/Users/harry/code/readwise-reports/scripts/src/backfill-processed.ts:7), [writer](/Users/harry/code/readwise-reports/scripts/src/kernel/services/writer.ts:19), [HN output](/Users/harry/code/readwise-reports/skills/hn/index.ts:13).

Proposed correction: version raw formats, support each skill explicitly, and verify backup/restore of state. A hub needs backups of reading state and saved content, not only committed Markdown reports.

**P2 — Daily files are not a durable collection model.**

Writers replace a file identified only by date. Fetch windows use the current clock even when `--date` supplies a historical label. Repeated runs can select different content and overwrite earlier output. The design has no per-source cursor or persistent store for all unselected HN candidates. GitHub Trends additionally does not invoke dedup or return its output path.

Evidence: [writer](/Users/harry/code/readwise-reports/scripts/src/kernel/services/writer.ts:12), [HN time window](/Users/harry/code/readwise-reports/skills/hn/lib/digest.ts:59), [GitHub selection](/Users/harry/code/readwise-reports/skills/github-trends/index.ts:33).

Proposed correction: durable entries and source cursors first; reports become snapshots of entry IDs. Historical generation needs an explicit time window and stored inputs. Use atomic report replacement and a process-level run lock when introducing frequent polling.

**4. Product gaps that additional feeds alone will not solve**

- A user needs to add one URL or import OPML without creating an executable skill.
- Content type and subject must be separate: an X post can concern science, culture, Japan, or software.
- Current Readwise categories and relevance rules strongly favor technical practice, careers, and language learning. A real international-news article is labeled `Programming` in the September 24 report. News value, literary interest, entertainment, and curiosity should not require an actionable engineering takeaway.
- Reader documents under 80 characters are discarded, and HTML conversion removes images. This treatment is unsuitable for short posts, image-led posts, or concise announcements.
- Existing dedup can match IDs, URLs, and hashes, but it is not event clustering. Reader URLs may be used ahead of original source URLs, reducing matching across connectors. Same-news coverage should be grouped without erasing distinct reporting or viewpoints.
- The complete subscribed stream must remain available chronologically. Recommendation rules should control the curated view rather than silently remove material from that stream.
- Read/unread, saved, reading progress, highlights, and recommendations need independent states. A dedup flag cannot represent them all.

**5. What to borrow from the supplied references**

I inspected both public websites through the built-in browser and consulted their project sources. I did not inspect the user's authenticated accounts.

| Reference | Observed or documented behavior | Useful adaptation |
|---|---|---|
| [QMReader](https://rss.qiaomu.ai/) and its [repository](https://github.com/joeseesun/qmreader) | Source groups, original/processed reading views, reading aids; separate fetch and AI workers | Fast ingestion first; source catalog with health; optional processing per item |
| [Folo](https://app.folo.is/) and its [repository](https://github.com/RSSNext/Folo) | Separate article/social/image/video views; social cards with author, timestamp, media, and quoted content | Render each content type appropriately; make scanning comfortable before asking for AI analysis |
| [RSSHub X route source](https://github.com/DIYgod/RSSHub/blob/master/lib/routes/twitter/namespace.ts) | Configurable reply/repost display and authentication-dependent collection | Treat X collection as a replaceable connector with explicit capabilities and health |

QMReader's live public source API returned 88 catalog entries, of which 65 were enabled during this review. Several familiar technical writers overlap with the existing 92-feed collection. Its list is useful for discovery, but copying it wholesale would preserve much of the current subject bias.

Folo's public social timeline visibly included an X post with author information and quoted content. This confirms the reading experience, not the existence of an authorized export API for all Folo-held X content. OPML transfers subscriptions where supported; it does not automatically transfer proprietary feed access, content history, or read state.

**6. Recommended architecture: evolve this project into the hub**

Keep the TypeScript code, AI abstraction, existing integrations, local-first operation, and Markdown archive. Add a persistent ingestion layer and a reading UI. Avoid creating a separate skill for every publisher.

```mermaid
flowchart LR
  R[RSS and Atom] --> C[Source connectors]
  X[X connector] --> C
  W[Readwise and newsletters] --> C
  C --> E[Persistent entries and provenance]
  E --> U[Complete reading stream]
  E --> J[Optional AI jobs]
  J --> Q[Curated reading]
  U --> L[Saved items and notes]
  Q --> L
  E --> D[Daily and weekly snapshots]
```

The present principle that SQLite holds automation state only would deliberately change: SQLite becomes the local collection and reading-state store; Markdown remains a portable export and report format. This is a product-level design change, not a silent alteration of the existing skill contract.

Suggested initial entities:

| Entity | Important fields or relationships |
|---|---|
| Source | Connector kind, URL, subject groups, language, enabled state, polling interval, credential reference, health, cursor/ETag |
| Entry | Connector-scoped external ID, source, author, original/canonical URL, publication and ingestion times, type, body, content completeness, content hash |
| Entry relations | Repost, quote, reply, thread membership, links to articles; preserve provenance when deduplicating |
| Media | Image/video/audio URLs, alt text, dimensions and accessible metadata |
| Reading state | Unread/read, saved, progress, personal tags, notes/highlights |
| Enrichment | Task kind, prompt version, model, content hash, status, result, error category, attempt count, usage |
| Run/snapshot | Per-source fetch outcome, report entry IDs, generation/publication status |

Start with SQLite, its supported full-text search capability, a bounded job queue, and Hono APIs. The existing server makes a lightweight TypeScript reading frontend a reasonable fit; Vite/React is a candidate, not a dependency decision already made. Keep administration separate from reading screens. Search indexing needs explicit Japanese/Chinese acceptance examples rather than assuming English tokenization will work well.

Ingestion should use conditional HTTP requests, per-host concurrency limits, response-size limits, timeouts covering body reads, and retry/backoff. Entries should remain readable during AI outages. Fetch cursors advance after entries are stored, not after enrichment succeeds.

Use exact identity/canonical-URL dedup first. Add reversible related-story groups later. Preserve URL path case and meaningful parameters; only strip known tracking parameters. Preserve updates and new highlights on existing articles.

AI should run on selected, opened, or saved items, with optional cheap title translation for the stream. It should not generate a full analysis for every news update. Record spending and allow a per-day budget.

A local authenticated/private reading service should own personal content and state. Existing GitHub Pages reports can remain an explicitly selected export. Before enabling cross-device access, choose a private deployment and state-sync approach; a static Pages build cannot provide server-side read-state synchronization. Do not automatically publish imported newsletters, personal notes, or saved reading material through the current `docs/` publication path.

**7. Navigation and reading behavior**

Start with these entrances: **Today**, **All subscriptions**, **Long reads**, **Social**, **Saved**, and **Search**. Within them, filter by subject, source, language, unread state, and content type.

Suggested initial subject groups are World/Japan, Business/Society, Science/Humanities, Culture/Life, Technology/AI, and personal interest folders. These are editable starting points; the user's specific hobbies have not yet been established.

For articles, preserve the original title and content, provide optional Chinese translation/summary, show source and content completeness, and offer save/highlight actions. Keep a stable link back to the source.

For social posts, show author identity, timestamp, full available text, images, quoted-post context, reply/thread relationships when supplied, and an original-post link. Missing context must be visible. A post with a photo and little text is still a valid item. AI translation should be optional; long-form analysis should be exceptional.

For the curated view, rank by the appropriate combination of source quality, user interest, freshness, depth, and novelty. Apply a configurable author/source cap and topic diversity. Preserve a small exploration area for unfamiliar subjects. Do not use popularity as a substitute for reliability or treat every social statement as verified news.

**8. Source expansion plan and verified starter candidates**

Keep the existing subscriptions while moving them into a catalog. Add a small set of broad sources first and observe usefulness before adding dozens more. A reasonable first trial is 15–25 additional sources across several subjects, plus a separate small X pilot. These are proposed trial sizes, not a user-selected quota.

Prefer original RSS/Atom feeds; use RSSHub where needed; reserve custom scraping for sources with enough value to justify maintenance. Newsletters with a public feed can use the RSS connector. Email-only newsletters should initially continue through Reader or an explicitly configured dedicated intake, rather than broad mailbox ingestion.

The following URLs returned HTTP 200 and parseable RSS with entries on 2026-09-26. This is a point-in-time transport/parser check, not a guarantee of future availability or full-text access.

| Subject | Candidate | Verified feed |
|---|---|---|
| International news | BBC World | https://feeds.bbci.co.uk/news/world/rss.xml |
| International news, complementary reporting | The Guardian World | https://www.theguardian.com/world/rss |
| Japan news | NHK | https://news.web.nhk/n-data/conf/na/rss/cat0.xml |
| Culture | The Guardian Culture | https://www.theguardian.com/uk/culture/rss |
| Science | Quanta Magazine | https://www.quantamagazine.org/feed/ |
| Humanities and ideas | Aeon | https://aeon.co/feed.rss |
| Thinking and decision-making | Farnam Street | https://fs.blog/feed/ |
| Habits and personal development | James Clear | https://jamesclear.com/feed |

The NHK URL was the redirect target of its former `www.nhk.or.jp/rss/news/cat0.xml` address; Guardian Culture also redirected to the listed URL. Preserve canonical feed updates in the catalog. Source-specific viewpoint and coverage differences should remain visible.

The supplied QMReader catalog also offers candidates such as One Useful Thing, Import AI, Interconnects, Wait But Why, and podcasts. Evaluate those by subject gap and existing overlap. Neither all catalog entries nor all external article bodies were tested in this review.

**9. X: ingestion and rendering must be evaluated separately**

| Route | Benefit | Limitation / acceptance condition |
|---|---|---|
| Folo as a companion reader | Its social reading experience is already visible and usable | A connector to this project requires a documented, authorized export path; not verified here |
| RSSHub with an appropriate backend | Feeds can fit the common ingestion path | Requires backend configuration; returned fields, freshness, rate limits, and account dependencies need testing |
| Official X API | Explicit provider API and identifiable post relations | Usage cost and access configuration; set a budget before connecting |
| Manual save/share to the hub or Reader | Useful fallback for selected posts | Does not provide comprehensive automatic timeline coverage |

Current [RSSHub documentation in source](https://github.com/DIYgod/RSSHub/blob/master/lib/routes/twitter/namespace.ts) describes web authentication cookies and the developer API; it explicitly notes that an older username/password mobile method no longer works. This is not a plug-and-play anonymous public feed.

The checked [X pricing page](https://docs.x.com/x-api/getting-started/pricing) lists post reads at $0.005 per resource. As an illustration, 100 new post reads per day for 30 days is $15 before other billable resources and additional reads across billing dedup windows. Rates can change; actual cost depends on requests and returned resources. No paid API access was configured or used.

Recommended first step: implement the common social entry/card model, then pilot one connector against roughly 10–20 explicitly chosen public accounts. Test original posts, replies, reposts, quotes, multi-image posts, deleted/unavailable posts, repeated fetches, and gaps. Do not promise complete thread reconstruction when the provider returns only partial context. If access fails, keep RSS and saved reading fully usable and show source-specific status.

**10. Delivery sequence and acceptance gates**

| Stage | Deliverable | Acceptance evidence |
|---|---|---|
| A: repair trust and visibility | AI statuses and retryable enrichment; correct parser behavior; visible backlog; truthful source labels and configuration | Fixtures cover empty AI JSON, partial batches, AI outage, excess Readwise items, and Atom attribute order; a controlled live AI check identifies the actual provider failure before claiming it fixed |
| B: usable RSS hub | Persistent source/entry/state model; RSS/Atom catalog and OPML; timeline, reader, saved items, search; initial broad feed pack | Add a feed without code changes; ingest and display entries without AI; read/save state survives restart; repeated fetches do not duplicate items; imports report invalid feeds individually |
| C: social reading | Social cards and one X ingestion route | A pilot demonstrates fresh entries and preserved available context; failure and missing context are visible; budgets and auth dependencies are documented |
| D: high-quality reading | Evidence-aware summaries, translation, topic-aware selection, explicit interest feedback, optional digest | Users can see why an item was selected, find unselected items, distinguish excerpts from full text, and change interests without editing source code |
| E: durable daily use | Backup/restore, retention controls, private cross-device access if needed, source health and operating costs | Restore saved state in a test instance; simulate feed and AI outages; verify mobile reading and actual synchronization separately |

For Stage A, do not turn a bad AI response into a false success, but also do not block the entire reading stream because AI is down. For Stage B, historical Markdown can be imported as report records with whatever links/metadata it actually contains; missing original full text must not be invented. Keep old reports and migrate a copy of state before changing storage contracts.

The suggested first product milestone is Stage B: a working, broad personal RSS reading hub with reliable retention. X is important, so its access pilot should begin early, but it should not block that milestone.

**11. Alternatives and recommendation**

| Direction | When it fits | Main tradeoff |
|---|---|---|
| Use Folo/Reader as the entire reading frontend and retain this repo only for reports | Fastest route if the user primarily wants a configured reading tool | The hub and its state live elsewhere; integration/export limits still need verification |
| Evolve this repository into a lightweight hub | Best fit when the personal collection, filtering, reading state, and report pipeline should work together | Requires a real item store, reader UI, and ongoing connector maintenance |
| Fork a full reader | Useful if most product behavior should follow that reader exactly | Adds migration and upstream maintenance work before the existing pipeline's failures are addressed |

Recommendation: evolve the existing repository incrementally, borrowing the interaction patterns from Folo and QMReader. Keep Reader as an input and optional deep-reading companion. Make reliable collection and browsing the foundation, then add selective intelligence and X integration.

**12. Validation completed and limits**

- Working tree was clean at the start. The only authored repository artifact in this review is this proposal.
- Installed the existing frozen JavaScript lockfile with lifecycle scripts disabled, since this checkout had no `node_modules`; no dependency versions or lockfile content were changed.
- `pnpm typecheck`: passed.
- `pnpm test`: 18 files, 86 tests passed. Passing tests do not establish live feed or AI health.
- MkDocs strict build: passed using an isolated temporary Python environment with the pinned `requirements.txt`; build output remained under `/tmp/readwise-reports-review-20260926/site`. It reported an unlisted design page and an existing unrecognized relative link as informational messages.
- Local behavioral probes reproduced the three-item Readwise visibility cap, falsely healthy empty AI scoring output, and the Atom alternate-link parsing defect.
- Examined actual recent committed reports, all four skills, kernel persistence/AI/runtime behavior, publisher, CI, and local panel structure. No full security audit or exhaustive browser QA of this repository was performed.
- Browsed QMReader and Folo public interfaces, read relevant primary project sources, and checked eight candidate feeds.
- Did not invoke generation/publishing, send notifications, change subscriptions, access a paid X API, or test the historical cron/provider environment. Root cause of existing live AI failures and future unattended operation remain open verification items.
