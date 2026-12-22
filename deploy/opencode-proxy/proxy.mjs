import http from "node:http";
import crypto from "node:crypto";
import { Readable } from "node:stream";

const PORT = Number(process.env.PORT || 4000);
const UPSTREAM_BASE = (process.env.UPSTREAM_BASE_URL || "https://opencode.ai/inference/go/openai/v1").replace(/\/+$/, "");
const USER_AGENT = process.env.PROXY_USER_AGENT || "openhack/2.1.0";
const REQUEST_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 600_000);
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const MAX_REASONING_CACHE = 2000;

const BOOT_SESSION_ID = `ses_${crypto.randomBytes(12).toString("hex")}`;

// Bounded FIFO/LRU-ish cache mapping assistant tool_call.id -> reasoning_content.
// OpenHack drops reasoning_content between multi-turn tool calls; restoring it prevents
// HTTP 400 errors on reasoning models (e.g. DeepSeek V4) that require it on follow-up turns.
const reasoningCache = new Map();

function rememberReasoning(toolCalls, reasoning) {
  if (typeof reasoning !== "string" || reasoning.length === 0 || !Array.isArray(toolCalls)) return;
  for (const call of toolCalls) {
    if (typeof call?.id !== "string" || !call.id) continue;
    if (reasoningCache.has(call.id)) reasoningCache.delete(call.id);
    reasoningCache.set(call.id, reasoning);
    while (reasoningCache.size > MAX_REASONING_CACHE) {
      const oldest = reasoningCache.keys().next().value;
      reasoningCache.delete(oldest);
    }
  }
}

function restoreReasoning(messages) {
  if (!Array.isArray(messages)) return false;
  let modified = false;
  for (const msg of messages) {
    if (!msg || msg.role !== "assistant" || !Array.isArray(msg.tool_calls) || msg.reasoning_content !== undefined) {
      continue;
    }
    for (const call of msg.tool_calls) {
      const saved = typeof call?.id === "string" ? reasoningCache.get(call.id) : undefined;
      if (saved !== undefined) {
        msg.reasoning_content = saved;
        modified = true;
        break;
      }
    }
  }
  return modified;
}

function deriveSessionId(payload) {
  if (!payload || typeof payload !== "object") return BOOT_SESSION_ID;
  const hash = crypto.createHash("sha256");
  hash.update(String(payload.model || ""));
  hash.update("\0");
  if (Array.isArray(payload.messages) && payload.messages.length > 0) {
    // OpenHack keeps messages[0] (system) and messages[1] (initial task prompt) constant
    // across all tool rounds of a single agent pass.
    hash.update(JSON.stringify(payload.messages[0] ?? null));
    hash.update("\0");
    hash.update(JSON.stringify(payload.messages[1] ?? null));
    return `ses_${hash.digest("hex").slice(0, 24)}`;
  }
  if (payload.input !== undefined) {
    hash.update(String(payload.instructions || ""));
    hash.update("\0");
    const first = Array.isArray(payload.input) ? payload.input[0] : payload.input;
    hash.update(JSON.stringify(first ?? null));
    return `ses_${hash.digest("hex").slice(0, 24)}`;
  }
  return BOOT_SESSION_ID;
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

function summarizeError(text) {
  try {
    const parsed = JSON.parse(text);
    const err = parsed?.error ?? parsed;
    const type = typeof err?.type === "string" ? `${err.type}: ` : "";
    const msg = typeof err?.message === "string" ? err.message : text;
    return `${type}${msg}`.replace(/\s+/g, " ").trim().slice(0, 300);
  } catch {
    return text.replace(/\s+/g, " ").trim().slice(0, 300);
  }
}

const server = http.createServer(async (req, res) => {
  const method = req.method || "GET";
  const reqUrl = req.url || "/";

  if (method === "GET" && reqUrl === "/health") {
    const body = JSON.stringify({ ok: true, upstream: UPSTREAM_BASE });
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
    let modelName = "-";

    if (rawBody && rawBody.length > 0 && (req.headers["content-type"] || "").toLowerCase().includes("application/json")) {
      try {
        payload = JSON.parse(rawBody.toString("utf8"));
        if (typeof payload?.model === "string") modelName = payload.model;
        isStreaming = payload?.stream === true;
        if (restoreReasoning(payload?.messages)) {
          outBody = Buffer.from(JSON.stringify(payload), "utf8");
        }
      } catch {
        // Forward non-JSON or malformed body untouched
      }
    }

    const sessionId =
      (typeof req.headers["x-opencode-session"] === "string" && req.headers["x-opencode-session"].trim()) ||
      deriveSessionId(payload);

    const headers = new Headers();
    for (const key of ["authorization", "content-type", "accept", "x-api-key"]) {
      const value = req.headers[key];
      if (typeof value === "string" && value.length > 0) headers.set(key, value);
    }
    headers.set("user-agent", USER_AGENT);
    headers.set("x-opencode-session", sessionId);

    const upstreamUrl = buildUpstreamUrl(reqUrl);
    const upstream = await fetch(upstreamUrl, {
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

    const responseBuffer = Buffer.from(await upstream.arrayBuffer());

    if (upstream.ok && contentType.includes("application/json") && responseBuffer.length > 0) {
      try {
        const parsed = JSON.parse(responseBuffer.toString("utf8"));
        if (Array.isArray(parsed?.choices)) {
          for (const choice of parsed.choices) {
            rememberReasoning(choice?.message?.tool_calls, choice?.message?.reasoning_content);
          }
        }
      } catch {
        // Ignore parse failures on non-chat JSON responses
      }
    } else if (upstream.status >= 400) {
      const summary = summarizeError(responseBuffer.toString("utf8"));
      console.error(`[opencode-proxy] HTTP ${upstream.status} ${method} ${reqUrl} model=${modelName} session=${sessionId} :: ${summary}`);
    }

    responseHeaders["content-length"] = String(responseBuffer.length);
    res.writeHead(upstream.status, responseHeaders);
    res.end(responseBuffer);
  } catch (error) {
    if (controller.signal.aborted) return;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[opencode-proxy] ERROR ${method} ${reqUrl} :: ${message}`);
    const body = JSON.stringify({ error: { type: "proxy_error", message: `OpenCode proxy error: ${message}` } });
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
    }
    res.end(body);
  } finally {
    res.off("close", onClose);
  }
});

server.requestTimeout = 0;
server.headersTimeout = 60_000;
server.keepAliveTimeout = 65_000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[opencode-proxy] Listening on 0.0.0.0:${PORT} -> ${UPSTREAM_BASE} (User-Agent: ${USER_AGENT})`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
