export interface HubSource {
  id: string;
  title: string;
  url: string;
  category: string;
  enabled: boolean;
  lastFetchedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  entryCount: number;
  unreadCount: number;
}

export interface HubEntry {
  id: string;
  sourceId: string;
  sourceTitle: string;
  category: string;
  title: string;
  url: string;
  author: string | null;
  publishedAt: string | null;
  ingestedAt: string;
  contentText: string;
  contentKind: "feed-content" | "excerpt";
  read: boolean;
  saved: boolean;
}

export interface FeedEntry {
  externalId: string;
  title: string;
  url: string;
  author: string | null;
  publishedAt: string | null;
  contentText: string;
  contentKind: HubEntry["contentKind"];
}

export interface EntryQuery {
  view?: "all" | "today" | "saved";
  sourceId?: string;
  category?: string;
  q?: string;
  unread?: boolean;
  limit?: number;
  offset?: number;
}

export interface RefreshResult {
  sourceId: string;
  status: "ok" | "not-modified" | "failed" | "busy";
  added: number;
  error?: string;
}

export type FeedFetcher = (
  url: string,
  options: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<Response>;
