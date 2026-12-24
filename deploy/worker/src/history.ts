// The search history: every search with a snapshot of its results, in one Durable Object's
// SQLite. It is shared by all visitors, as in the Docker version: there are no accounts.
import { DurableObject } from "cloudflare:workers";
import type { ScoredHit, StoredSearch } from "./types";

const WRITES_PER_WINDOW = 10;
const WINDOW_MS = 60_000;

type Row = { id: number; query: string; created_at: string; hits: string };

const toSearch = (row: Row): StoredSearch => ({ ...row, hits: JSON.parse(row.hits) as ScoredHit[] });

export class History extends DurableObject {
  private readonly sql = this.ctx.storage.sql;
  /** Recent write times per visitor. In memory only: losing them when the object sleeps is fine. */
  private readonly writes = new Map<string, number[]>();

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    // AUTOINCREMENT: a deleted search's id is never given to a new one, so old links stay dead.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS searches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      query TEXT NOT NULL,
      created_at TEXT NOT NULL,
      hits TEXT NOT NULL
    )`);
  }

  /** Counts one write for a visitor. False when they are over the limit. */
  allowWrite(visitor: string): boolean {
    const since = Date.now() - WINDOW_MS;
    for (const [key, times] of this.writes) {
      if (times.at(-1)! <= since) this.writes.delete(key);
    }
    const recent = (this.writes.get(visitor) ?? []).filter((time) => time > since);
    if (recent.length >= WRITES_PER_WINDOW) return false;
    this.writes.set(visitor, [...recent, Date.now()]);
    return true;
  }

  create(query: string, hits: ScoredHit[]): StoredSearch {
    const row = this.sql
      .exec<Row>(
        "INSERT INTO searches (query, created_at, hits) VALUES (?, ?, ?) RETURNING *",
        query,
        new Date().toISOString(),
        JSON.stringify(hits),
      )
      .one();
    return toSearch(row);
  }

  get(id: number): StoredSearch | null {
    const [row] = this.sql.exec<Row>("SELECT * FROM searches WHERE id = ?", id).toArray();
    return row ? toSearch(row) : null;
  }

  /**
   * Newest first, starting after the search `before` (null: from the top). `contains` keeps
   * only queries with that text, in any case; `total` counts those. Uses instr, not LIKE, so
   * "%" and "_" are ordinary characters.
   */
  page(limit: number, before: number | null, contains: string) {
    const filter = "(?1 = '' OR instr(lower(query), lower(?1)) > 0)";
    // One extra row tells whether there is a next page.
    const rows = this.sql
      .exec<Row>(
        `SELECT * FROM searches WHERE ${filter} AND (?2 IS NULL OR id < ?2) ORDER BY id DESC LIMIT ?3`,
        contains,
        before,
        limit + 1,
      )
      .toArray();
    const { total } = this.sql
      .exec<{ total: number }>(`SELECT count(*) AS total FROM searches WHERE ${filter}`, contains)
      .one();
    return { items: rows.slice(0, limit).map(toSearch), hasMore: rows.length > limit, total };
  }

  /** True when there was a search to delete. */
  delete(id: number): boolean {
    return this.sql.exec("DELETE FROM searches WHERE id = ?", id).rowsWritten > 0;
  }
}
