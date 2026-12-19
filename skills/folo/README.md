# Folo source collection

QMReader/Folo are **source-discovery references only**. At runtime, this Skill
reads the local [sources.json](sources.json) and fetches RSS/Atom directly from
publishers, including their publishing platforms such as Substack and podcast
hosting. It never calls QMReader/Folo article, source, discovery, or preview APIs.
No API key, login, AI provider, or watcher is required.

This is an initial collection from the Folo public source directory and publisher URLs observed during discovery, not an exhaustive export or personal subscription sync. Folo share links are provenance only; runtime source IDs are local names.

## Run and configure

~~~sh
pnpm generate --skill folo --dry-run
pnpm generate --skill folo
pnpm build:index
~~~

Set **FOLO_SOURCE_IDS** in .env to comma-separated local IDs from sources.json, or leave
it empty to fetch every enabled feed. Unknown or disabled IDs are logged and
skipped; they never trigger a fallback to either aggregator.

Edit **feedUrls**, **name**, **siteUrl**, and **enabled** in sources.json to manage
subscriptions. Each record also retains its discovery reference and initial
verification result. Proxy-only sources, absent native feeds, and failed checks
remain disabled with a reason. No automatic remote catalog refresh occurs.

## Behavior

- Reads RSS 2.0, RSS 1.0, and Atom. No AI scoring, summaries, translation, or rewriting.
- Keeps original titles, authors, dates, publisher links, and actual feed URLs
  (**sourceUrl**). Click a title to read the original website. Article bodies and
  descriptions are not displayed or saved.
- The default window is 48 hours, with up to 100 links ordered newest first,
  configurable via **schedule.lookbackHours** and **digest.maxItems**.
- Historical dates filter the current feed snapshot; native feed retention limits
  the available history.
- Uses within-run URL dedup and the existing SQLite cross-day dedup. Only written
  articles are marked processed after both report and metadata writes succeed.
  Excess articles remain unprocessed; same-day reruns follow the kernel policy.
- Fetches six sources concurrently, with 20-second timeouts, bounded redirects,
  an 8 MiB response limit, and fallback between configured native feed URLs.
  Individual feed failures are logged and do not stop other sources.
- Writes docs/folo/{date}.md and generated/raw/folo/{date}.json
  with mode **direct-rss**. Dry runs call neither writer nor markProcessed.
  Empty/failed runs preserve existing reports.
- The manifest omits AI configuration. The existing kernel can display its default
  AI mode, but this Skill never calls the supplied lazy AI client.

See [SOURCES.md](SOURCES.md) for publisher and feed links, and sources.json for exact
provenance and verification timestamps. Publisher-owned hosting/CDN redirects are
supported; reader API endpoints and RSSHub proxy redirects are rejected.
