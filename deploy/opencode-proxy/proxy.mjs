import http from "node:http";
import { pathToFileURL } from "node:url";
import crypto from "node:crypto";
import { Readable } from "node:stream";

const PORT = Number(process.env.PORT || 4000);
const UPSTREAM_BASE = (process.env.UPSTREAM_BASE_URL || "https://opencode.ai/inference/go/openai/v1").replace(/\/+$/, "");
const USER_AGENT = process.env.PROXY_USER_AGENT || "openhack/2.1.0";
const REQUEST_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 600_000);
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const MAX_REASONING_CACHE = 2000;

// Bind every cache entry to a provider credential and an explicit client session.
// Do not guess identity from a prompt or store credentials as map keys.
const cacheKey = crypto.randomBytes(32);
const reasoningCache = new Map();
const ttl = 5 * 60_000;
setInterval(() => {
  const now = Date.now();
  for (const [key, value] of reasoningCache) if (value.expires <= now) reasoningCache.delete(key);
}, 60_000).unref();
export function cacheScope(headers) {
  const session = headers["x-opencode-session"]?.trim();
  if (!session || !(headers.authorization || headers["x-api-key"])) return;
  return crypto.createHmac("sha256", cacheKey)
    .update(JSON.stringify([UPSTREAM_BASE, headers.authorization, headers["x-api-key"], session])).digest("hex");
}

export function rememberReasoning(scope, toolCalls, reasoning) {
  if (!scope || typeof reasoning !== "string" || !reasoning || reasoning.length > 65536 || !Array.isArray(toolCalls)) return;
  for (const call of toolCalls) {
    if (typeof call?.id !== "string" || !call.id) continue;
    const key = scope + ":" + call.id;
    reasoningCache.delete(key);
    reasoningCache.set(key, { reasoning, expires: Date.now() + ttl });
    while (reasoningCache.size > MAX_REASONING_CACHE) reasoningCache.delete(reasoningCache.keys().next().value);
  }
}

export function restoreReasoning(scope, messages) {
  if (!scope || !Array.isArray(messages)) return false;
  let modified = false;
  for (const msg of messages) {
    if (msg?.role !== "assistant" || !Array.isArray(msg.tool_calls) || msg.reasoning_content !== undefined) continue;
    for (const call of msg.tool_calls) {
      if (typeof call?.id !== "string") continue;
      const key = scope + ":" + call.id;
      const saved = reasoningCache.get(key);
      if (!saved) continue;
      if (saved.expires <= Date.now()) { reasoningCache.delete(key); continue; }
      msg.reasoning_content = saved.reasoning;
      modified = true;
      break;
    }
  }
  return modified;
}

function buildUpstreamUrl(reqUrl) {
  const url = new URL(reqUrl || "/", "http://localhost");
  let pathname = url.pathname;
  // Normalize /v1/... so both http://host:4000/v1 and http://host:4000 work cleanly
  if (pathname === "/v1") pathname = "";
  else if (pathname.startsWith("/v1/")) pathname = pathname.slice(3);
  return `${UPSTREAM_BASE}${pathname}${url.search}`;
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", chunk => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks, total)));
    req.on("error", reject);
  });
}

export const providerError = status => "Provider request failed (HTTP " + status + ").";

export async function forward(req, res, send = fetch, log = console.error) {
  const method = req.method || "GET";
  const reqUrl = req.url || "/";

  if (method === "GET" && reqUrl === "/health") {
    const body = JSON.stringify({ ok: true });
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
    res.end(body);
    return;
  }

  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.on("close", onClose);

  try {
    const hasBody = !["GET", "HEAD"].includes(method);
    const rawBody = hasBody ? await readRequestBody(req) : undefined;

    let payload;
    let outBody = rawBody;
    let isStreaming = false;
    const scope = cacheScope(req.headers);

    if (rawBody && rawBody.length > 0 && (req.headers["content-type"] || "").toLowerCase().includes("application/json")) {
      try {
        payload = JSON.parse(rawBody.toString("utf8"));
        isStreaming = payload?.stream === true;
        if (restoreReasoning(scope, payload?.messages)) {
          outBody = Buffer.from(JSON.stringify(payload), "utf8");
        }
      } catch {
        // Forward non-JSON or malformed body untouched
      }
    }

    const sessionId =
      (typeof req.headers["x-opencode-session"] === "string" && req.headers["x-opencode-session"].trim()) ||
      `ses_${crypto.randomBytes(12).toString("hex")}`;

    const headers = new Headers();
    for (const key of ["authorization", "content-type", "accept", "x-api-key"]) {
      const value = req.headers[key];
      if (typeof value === "string" && value.length > 0) headers.set(key, value);
    }
    headers.set("user-agent", USER_AGENT);
    headers.set("x-opencode-session", sessionId);

    const upstreamUrl = buildUpstreamUrl(reqUrl);
    const upstream = await send(upstreamUrl, {
      method,
      headers,
      body: hasBody ? outBody : undefined,
      redirect: "error",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });

    const responseHeaders = {};
    for (const key of ["content-type", "retry-after", "x-request-id", "cache-control"]) {
      const value = upstream.headers.get(key);
      if (value) responseHeaders[key] = value;
    }

    const contentType = upstream.headers.get("content-type") || "";
    const streamResponse = isStreaming && upstream.ok && contentType.includes("text/event-stream") && upstream.body;

    if (streamResponse) {
      res.writeHead(upstream.status, responseHeaders);
      Readable.fromWeb(upstream.body).pipe(res);
      return;
    }

    if (!upstream.ok) {
      await upstream.body?.cancel().catch(() => {});
      const message = providerError(upstream.status);
      log(message);
      res.writeHead(upstream.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { type: "provider_error", message } }));
      return;
    }
    const responseBuffer = Buffer.from(await upstream.arrayBuffer());

    if (upstream.ok && contentType.includes("application/json") && responseBuffer.length > 0) {
      try {
        const parsed = JSON.parse(responseBuffer.toString("utf8"));
        if (Array.isArray(parsed?.choices)) {
          for (const choice of parsed.choices) {
            rememberReasoning(scope, choice?.message?.tool_calls, choice?.message?.reasoning_content);
          }
        }
      } catch {
        // Ignore parse failures on non-chat JSON responses
      }
    }

    responseHeaders["content-length"] = String(responseBuffer.length);
    res.writeHead(upstream.status, responseHeaders);
    res.end(responseBuffer);
  } catch {
    if (controller.signal.aborted) return;
    const message = "Provider unavailable.";
    log(message);
    const body = JSON.stringify({ error: { type: "proxy_error", message: `OpenCode proxy error: ${message}` } });
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
    }
    res.end(body);
  } finally {
    res.off("close", onClose);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = http.createServer(forward);
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 65_000;
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`[opencode-proxy] Listening on 0.0.0.0:${PORT}`);
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
