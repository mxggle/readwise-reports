import { mkdirSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { publicFeedUrl } from "./network.js";
import type { EntryQuery, FeedEntry, HubEntry, HubSource } from "./types.js";

const sourceSelect = `SELECT s.*, COUNT(e.id) AS entryCount,
  COALESCE(SUM(CASE WHEN e.id IS NOT NULL AND e.read = 0 THEN 1 ELSE 0 END), 0) AS unreadCount
  FROM hub_sources s LEFT JOIN hub_entries e ON e.source_id = s.id`;
const entrySelect = `SELECT e.*, s.title AS sourceTitle, s.category FROM hub_entries e JOIN hub_sources s ON e.source_id = s.id`;
const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);

function source(row: any): HubSource {
  return { id: row.id, title: row.title, url: row.url, category: row.category, enabled: !!row.enabled,
    lastFetchedAt: row.last_fetched_at, lastSuccessAt: row.last_success_at, lastError: row.last_error,
    entryCount: Number(row.entryCount), unreadCount: Number(row.unreadCount) };
}
function entry(row: any, preview = false): HubEntry {
  return { id: row.id, sourceId: row.source_id, sourceTitle: row.sourceTitle, category: row.category,
    title: row.title, url: row.url, author: row.author, publishedAt: row.published_at,
    ingestedAt: row.ingested_at, contentText: preview ? row.content_text.slice(0, 400) : row.content_text,
    contentKind: row.content_kind, read: !!row.read, saved: !!row.saved };
}
function localDate(value: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
}

export class HubStore {
  readonly db: DatabaseSync;
  constructor(readonly dbPath: string) {
    if (dbPath !== ":memory:") mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS hub_sources (
        id TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'Uncategorized', enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, last_fetched_at TEXT, last_success_at TEXT, last_error TEXT,
        etag TEXT, last_modified TEXT
      );
      CREATE TABLE IF NOT EXISTS hub_entries (
        id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES hub_sources(id), external_id TEXT NOT NULL,
        title TEXT NOT NULL, url TEXT NOT NULL, author TEXT, published_at TEXT, ingested_at TEXT NOT NULL,
        updated_at TEXT NOT NULL, content_text TEXT NOT NULL, content_kind TEXT NOT NULL,
        read INTEGER NOT NULL DEFAULT 0, saved INTEGER NOT NULL DEFAULT 0,
        UNIQUE(source_id, external_id)
      );
      CREATE INDEX IF NOT EXISTS hub_entries_source ON hub_entries(source_id);
      CREATE INDEX IF NOT EXISTS hub_entries_time ON hub_entries(published_at, ingested_at);
      CREATE INDEX IF NOT EXISTS hub_entries_saved ON hub_entries(saved);
    `);
    this.db.function("hub_local_day", { deterministic: true }, (value, timezone) => localDate(String(value), String(timezone)));
  }

  close(): void { this.db.close(); }

  listSources(): HubSource[] {
    return this.db.prepare(`${sourceSelect} GROUP BY s.id ORDER BY s.created_at, s.id`).all().map(source);
  }

  getSource(id: string): HubSource | undefined {
    const row = this.db.prepare(`${sourceSelect} WHERE s.id = ? GROUP BY s.id`).get(id);
    return row ? source(row) : undefined;
  }

  addSource(input: { url: string; title?: string; category?: string }): { source: HubSource; added: boolean } {
    const url = publicFeedUrl(input.url);
    const id = hash(url);
    const title = input.title?.trim() || new URL(url).hostname;
    const category = input.category?.trim() || "Uncategorized";
    const result = this.db.prepare(`INSERT OR IGNORE INTO hub_sources(id, url, title, category, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(id, url, title, category, new Date().toISOString());
    return { source: this.getSource(id)!, added: Number(result.changes) > 0 };
  }

  updateSource(id: string, patch: { title?: string; category?: string; enabled?: boolean }): HubSource | undefined {
    const current = this.getSource(id);
    if (!current) return undefined;
    this.db.prepare("UPDATE hub_sources SET title = ?, category = ?, enabled = ? WHERE id = ?")
      .run(patch.title?.trim() || current.title, patch.category?.trim() || current.category,
        Number(patch.enabled ?? current.enabled), id);
    return this.getSource(id);
  }

  validators(id: string): { etag: string | null; lastModified: string | null } {
    const row = this.db.prepare("SELECT etag, last_modified FROM hub_sources WHERE id = ?").get(id) as any;
    return { etag: row?.etag ?? null, lastModified: row?.last_modified ?? null };
  }

  /** Entries and validators commit together; read/save/first-ingestion are never reset. */
  ingest(id: string, entries: FeedEntry[], validators: { etag: string | null; lastModified: string | null }, now = new Date().toISOString()): number {
    const exists = this.db.prepare("SELECT 1 FROM hub_entries WHERE source_id = ? AND external_id = ?");
    const upsert = this.db.prepare(`INSERT INTO hub_entries
      (id, source_id, external_id, title, url, author, published_at, ingested_at, updated_at, content_text, content_kind)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_id, external_id) DO UPDATE SET title = excluded.title, url = excluded.url,
      author = COALESCE(excluded.author, hub_entries.author), published_at = COALESCE(excluded.published_at, hub_entries.published_at),
      updated_at = excluded.updated_at,
      content_text = CASE WHEN length(trim(hub_entries.content_text)) > 0 AND
        (length(trim(excluded.content_text)) = 0 OR (hub_entries.content_kind = 'feed-content' AND excluded.content_kind = 'excerpt'))
        THEN hub_entries.content_text ELSE excluded.content_text END,
      content_kind = CASE WHEN length(trim(hub_entries.content_text)) > 0 AND
        (length(trim(excluded.content_text)) = 0 OR (hub_entries.content_kind = 'feed-content' AND excluded.content_kind = 'excerpt'))
        THEN hub_entries.content_kind ELSE excluded.content_kind END`);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      let added = 0;
      for (const item of entries) {
        if (!exists.get(id, item.externalId)) added++;
        upsert.run(hash(`${id}\u0000${item.externalId}`), id, item.externalId, item.title, item.url, item.author,
          item.publishedAt, now, now, item.contentText, item.contentKind);
      }
      this.db.prepare("UPDATE hub_sources SET last_fetched_at = ?, last_success_at = ?, last_error = NULL, etag = ?, last_modified = ? WHERE id = ?")
        .run(now, now, validators.etag, validators.lastModified, id);
      this.db.exec("COMMIT");
      return added;
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  recordFetch(id: string, error: string | null, now = new Date().toISOString()): void {
    if (error) this.db.prepare("UPDATE hub_sources SET last_fetched_at = ?, last_error = ? WHERE id = ?").run(now, error, id);
    else this.db.prepare("UPDATE hub_sources SET last_fetched_at = ?, last_success_at = ?, last_error = NULL WHERE id = ?").run(now, now, id);
  }

  listEntries(query: EntryQuery = {}, timezone = "Asia/Tokyo", now = new Date()): { items: HubEntry[]; total: number } {
    const clauses: string[] = [];
    const values: SQLInputValue[] = [];
    if (query.view === "saved") clauses.push("e.saved = 1");
    if (query.unread) clauses.push("e.read = 0");
    if (query.sourceId) { clauses.push("e.source_id = ?"); values.push(query.sourceId); }
    if (query.category) { clauses.push("s.category = ?"); values.push(query.category); }
    if (query.view === "today") {
      clauses.push("hub_local_day(COALESCE(e.published_at, e.ingested_at), ?) = ?");
      values.push(timezone, localDate(now.toISOString(), timezone));
    }
    if (query.q) {
      // instr gives literal CJK substring search; SQL LIKE wildcard characters stay literal.
      clauses.push("instr(lower(e.title || char(10) || e.content_text || char(10) || COALESCE(e.author, '') || char(10) || s.title), lower(?)) > 0");
      values.push(query.q);
    }
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const count = this.db.prepare(`SELECT COUNT(*) AS total FROM hub_entries e JOIN hub_sources s ON e.source_id = s.id${where}`).get(...values) as any;
    const rows = this.db.prepare(`${entrySelect}${where} ORDER BY COALESCE(e.published_at, e.ingested_at) DESC, e.id ASC LIMIT ? OFFSET ?`)
      .all(...values, Math.max(1, Math.min(100, query.limit ?? 50)), Math.max(0, query.offset ?? 0));
    return { items: rows.map((row) => entry(row, true)), total: Number(count.total) };
  }

  getEntry(id: string): HubEntry | undefined {
    const row = this.db.prepare(`${entrySelect} WHERE e.id = ?`).get(id);
    return row ? entry(row) : undefined;
  }

  updateEntry(id: string, patch: { read?: boolean; saved?: boolean }): HubEntry | undefined {
    const current = this.getEntry(id);
    if (!current) return undefined;
    this.db.prepare("UPDATE hub_entries SET read = ?, saved = ? WHERE id = ?").run(Number(patch.read ?? current.read), Number(patch.saved ?? current.saved), id);
    return this.getEntry(id);
  }
}

export const openHubStore = (dbPath: string): HubStore => new HubStore(dbPath);
