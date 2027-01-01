import { NextRequest } from "next/server";

const BACKEND_API_BASE_URL = process.env.API_INTERNAL_BASE_URL ?? "http://localhost:8000/api";

// Answer before Netlify's own function timeout (~30s) so a sleeping Render
// backend produces a clear 503 the page can handle, not an opaque 502.
const BACKEND_TIMEOUT_MS = 20_000;

let cachedToken: string | null = null;
let cachedTokenExpiresAt = 0;
let pendingToken: Promise<string | null> | null = null;

type RouteContext = {
  params: Promise<{ path?: string[] }>;
};

function serverAutoLoginEnabled(): boolean {
  const configured = process.env.SERVER_AUTO_LOGIN;
  if (configured !== undefined) {
    return configured === "true";
  }
  return process.env.NODE_ENV !== "production" || Boolean(process.env.DEMO_USER_PASSWORD);
}

async function getAccessToken(): Promise<string | null> {
  const staticToken = process.env.API_BEARER_TOKEN;
  if (staticToken) {
    return staticToken;
  }
  if (!serverAutoLoginEnabled()) {
    return null;
  }
  if (cachedToken && cachedTokenExpiresAt - Date.now() > 60_000) {
    return cachedToken;
  }
  if (pendingToken) {
    return pendingToken;
  }

  pendingToken = (async () => {
    const email = process.env.DEMO_USER_EMAIL ?? "demo@3x.local";
    const password =
      process.env.DEMO_USER_PASSWORD ?? (process.env.NODE_ENV === "production" ? "" : "demo-password");
    if (!password) {
      return null;
    }

    try {
      const response = await fetch(`${BACKEND_API_BASE_URL}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
        cache: "no-store",
        signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS),
      });
      if (!response.ok) {
        return null;
      }
      const body = (await response.json()) as { access_token: string };
      cachedToken = body.access_token;
      cachedTokenExpiresAt = Date.now() + 10 * 60 * 1000;
      return cachedToken;
    } finally {
      pendingToken = null;
    }
  })();

  return pendingToken;
}

function filteredResponseHeaders(source: Headers): Headers {
  const headers = new Headers(source);
  for (const key of ["content-encoding", "content-length", "transfer-encoding"]) {
    headers.delete(key);
  }
  return headers;
}

// Read-only endpoints whose responses are identical for every anonymous
// visitor (the proxy injects the shared demo token). These can sit in the
// CDN cache so repeat views don't invoke this function or wake the
// free-tier backend. Anything user-specific (decisions, auth, risk runs)
// is deliberately absent.
const CDN_CACHEABLE_PATHS = /^(markets(\/|$)|radar$|events(\/|$)|news(\/|$)|dashboard\/|measured\/|grid\/gb$)/;
const CDN_CACHE_SECONDS = 300;
// After that the CDN still answers with its copy and asks the backend for a new
// one behind it, for up to a week. So a page opens with the last figures while
// Render wakes. `DATA_AT` tells the browser how old the copy is; if it is old,
// `useLiveData` asks again with `?fresh=`, which is a different cache entry.
const CDN_KEEP_SECONDS = 7 * 24 * 3600;
const DATA_AT = "x-data-at";
const FRESH = "fresh";

function isCdnCacheable(request: NextRequest, path: string[], status: number): boolean {
  return (
    request.method === "GET" &&
    status === 200 &&
    !request.headers.has("authorization") &&
    CDN_CACHEABLE_PATHS.test(path.join("/"))
  );
}

function backendStarting(): Response {
  return Response.json(
    { detail: "The data service is starting up. Try again in a minute." },
    { status: 503, headers: { "cache-control": "no-store", "retry-after": "15" } },
  );
}

async function proxy(request: NextRequest, context: RouteContext): Promise<Response> {
  try {
    return await proxyToBackend(request, context);
  } catch {
    // Timeout or connection failure: almost always Render waking from sleep.
    return backendStarting();
  }
}

async function proxyToBackend(request: NextRequest, context: RouteContext): Promise<Response> {
  const { path = [] } = await context.params;
  const targetUrl = new URL(`${BACKEND_API_BASE_URL}/${path.join("/")}`);
  const query = new URLSearchParams(request.nextUrl.search);
  const wantsFresh = query.has(FRESH);
  query.delete(FRESH);
  targetUrl.search = query.toString();

  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("content-length");
  // The health check needs no login, and it is what wakes the backend.
  if (!headers.has("authorization") && path.join("/") !== "health") {
    const token = await getAccessToken();
    if (token) {
      headers.set("authorization", `Bearer ${token}`);
    }
  }

  const body = request.method === "GET" || request.method === "HEAD"
    ? undefined
    : await request.arrayBuffer();

  let response = await fetch(targetUrl, {
    method: request.method,
    headers,
    body,
    cache: "no-store",
    signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS),
  });

  if (response.status === 401) {
    cachedToken = null;
    cachedTokenExpiresAt = 0;
    const token = await getAccessToken();
    if (token) {
      headers.set("authorization", `Bearer ${token}`);
      response = await fetch(targetUrl, {
        method: request.method,
        headers,
        body,
        cache: "no-store",
        signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS),
      });
    }
  }

  const responseHeaders = filteredResponseHeaders(response.headers);
  if (isCdnCacheable(request, path, response.status)) {
    // Browsers revalidate after a minute; the CDN serves its copy for 5
    // minutes, so bursts of traffic cost one backend request instead of one
    // per viewer. `durable` shares the copy between all of Netlify's servers.
    responseHeaders.set("cache-control", "public, max-age=60");
    responseHeaders.set(
      "netlify-cdn-cache-control",
      wantsFresh
        ? `public, durable, s-maxage=${CDN_CACHE_SECONDS}`
        : `public, durable, s-maxage=${CDN_CACHE_SECONDS}, stale-while-revalidate=${CDN_KEEP_SECONDS}`,
    );
    // Without this, Netlify's Next.js plugin ignores the query string, so every
    // date range of a chart, and `?fresh=`, would share one stored copy.
    responseHeaders.set("netlify-vary", "query");
    responseHeaders.set(DATA_AT, String(Date.now()));
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  });
}

export const GET = proxy;
export const POST = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
