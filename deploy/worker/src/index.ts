// Space Explorer on Cloudflare: the same /api as the Python backend, with keyword search only.
// Every other path is a static file (see [assets] in wrangler.toml) and never reaches this code.
import { getSource, NEWEST_FIRST, PLACES, SOURCES } from "./catalogue";
import type { History } from "./history";
import { buildIndex, search, STRONG_MATCH } from "./search";
import type { StoredSearch } from "./types";

export { History } from "./history";

interface Env {
  HISTORY: DurableObjectNamespace<History>;
}

const MAX_QUERY_LENGTH = 200;
const MAX_ID = 2_147_483_647;
const PREVIEW_THUMBS = 3;
const BODIES = ["earth", "orbit", "moon", "mars", "deep_space"];

const index = buildIndex(SOURCES);

/** An error the visitor sees. The frontend reads `detail`, as FastAPI sends it. */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", ...headers },
  });
}

/** A whole number within [min, max], or a 422. */
function integer(name: string, raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!/^-?\d+$/.test(raw) || value < min || value > max) {
    throw new HttpError(422, `${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

const pathId = (raw: string) => integer("id", raw, 0, 1, MAX_ID);

// The cursor is opaque to the client: only the id of the last row it saw.
const encodeCursor = (id: number) => btoa(String(id)).replaceAll("=", "");
function decodeCursor(cursor: string): number {
  try {
    const text = atob(cursor);
    if (/^\d+$/.test(text)) return Number(text);
  } catch {
    // Not base64: same answer as any other bad cursor.
  }
  throw new HttpError(400, "Invalid cursor");
}

function toDetail({ id, query, created_at, hits }: StoredSearch) {
  return {
    id,
    query,
    created_at,
    engine: "keyword",
    result_count: hits.length,
    results: hits.map(({ source_id, ...hit }, i) => ({
      source: getSource(source_id),
      ...hit,
      semantic_score: 0,
      rank: i + 1,
    })),
  };
}

function toSummary({ id, query, created_at, hits }: StoredSearch) {
  return {
    id,
    query,
    created_at,
    engine: "keyword",
    result_count: hits.length,
    strong_count: hits.filter((hit) => hit.confidence >= STRONG_MATCH).length,
    best_confidence: hits[0]?.confidence ?? null,
    previews: hits
      .slice(0, PREVIEW_THUMBS)
      .map((hit) => ({ thumb_url: getSource(hit.source_id)?.thumb_url, confidence: hit.confidence })),
  };
}

async function readQuery(request: Request): Promise<string> {
  const body: unknown = await request.json().catch(() => null);
  const raw = (body as { query?: unknown } | null)?.query;
  const query = typeof raw === "string" ? raw.trim() : "";
  if (query === "") throw new HttpError(422, "Type something to search for");
  if (query.length > MAX_QUERY_LENGTH) {
    throw new HttpError(422, `A search can have at most ${MAX_QUERY_LENGTH} characters`);
  }
  return query;
}

function listSources(params: URLSearchParams): Response {
  const limit = integer("limit", params.get("limit"), 24, 1, 100);
  const offset = integer("offset", params.get("offset"), 0, 0, MAX_ID);
  const center = params.get("center");
  const body = params.get("body");
  if (body && !BODIES.includes(body)) throw new HttpError(422, `body must be one of ${BODIES.join(", ")}`);
  const matches = NEWEST_FIRST.filter(
    (source) => (!center || source.center === center) && (!body || source.place?.body === body),
  );
  return json({ items: matches.slice(offset, offset + limit), total: matches.length });
}

async function route(request: Request, env: Env): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const [, , resource, id, ...rest] = pathname.replace(/\/+$/, "").split("/");
  const history = env.HISTORY.get(env.HISTORY.idFromName("global"));
  const endpoint = rest.length > 0 ? "" : `${request.method} ${resource}${id === undefined ? "" : "/:id"}`;

  switch (endpoint) {
    case "GET health":
      return json({ status: "ok", db: true, embedder: "keyword-only" });
    case "GET places":
      return json(PLACES);
    case "GET sources":
      return listSources(searchParams);
    case "GET sources/:id": {
      const source = getSource(pathId(id!));
      if (!source) throw new HttpError(404, "Source not found");
      return json(source);
    }
    case "GET searches": {
      const limit = integer("limit", searchParams.get("limit"), 20, 1, 100);
      const cursor = searchParams.get("cursor");
      const contains = (searchParams.get("q") ?? "").trim();
      if (contains.length > MAX_QUERY_LENGTH) throw new HttpError(422, "q is too long");
      const page = await history.page(limit, cursor ? decodeCursor(cursor) : null, contains);
      return json({
        items: page.items.map(toSummary),
        next_cursor: page.hasMore ? encodeCursor(page.items.at(-1)!.id) : null,
        total: page.total,
      });
    }
    case "GET searches/:id": {
      const stored = await history.get(pathId(id!));
      if (!stored) throw new HttpError(404, "Search not found");
      return json(toDetail(stored));
    }
    case "POST searches": {
      const query = await readQuery(request);
      await limitWrites(request, history);
      return json(toDetail(await history.create(query, search(index, query))), 201);
    }
    case "DELETE searches/:id": {
      const searchId = pathId(id!);
      await limitWrites(request, history);
      if (!(await history.delete(searchId))) throw new HttpError(404, "Search not found");
      return new Response(null, { status: 204 });
    }
    default:
      throw new HttpError(404, "Not found");
  }
}

async function limitWrites(request: Request, history: DurableObjectStub<History>): Promise<void> {
  const visitor = request.headers.get("CF-Connecting-IP") ?? "unknown";
  if (!(await history.allowWrite(visitor))) {
    throw new HttpError(429, "Too many requests. Try again in a minute.");
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    try {
      return await route(request, env);
    } catch (error) {
      if (error instanceof HttpError) {
        return json({ detail: error.message }, error.status, error.status === 429 ? { "Retry-After": "60" } : {});
      }
      console.error(error);
      return json({ detail: "Something went wrong" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
