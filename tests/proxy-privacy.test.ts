import { expect, test } from "bun:test";

test("provider proxy discards unscoped context and isolates clients and sessions", async () => {
  const path = "../deploy/opencode-proxy/proxy.mjs";
  const proxy = await import(path);
  const scope = (session: string, key: string) => proxy.cacheScope({ "x-opencode-session": session, authorization: key });
  const a = scope("alpha", "fake-a");
  const calls = [{ id: "shared" }];
  proxy.rememberReasoning(a, calls, "synthetic");
  for (const other of [scope("beta", "fake-a"), scope("alpha", "fake-b"), scope("", "fake-a"), scope("alpha", "")]) {
    expect(proxy.restoreReasoning(other, [{ role: "assistant", tool_calls: calls }])).toBe(false);
  }
  expect(proxy.restoreReasoning(a, [{ role: "assistant", tool_calls: calls }])).toBe(true);
  const marker = "PRIVATE_PROVIDER_ERROR";
  for (const send of [async () => new Response(marker, { status: 400 }), async () => { throw new Error(marker); }]) {
    const output: string[] = [];
    const capture = (message: string) => output.push(message);
    const res = { writeHead() {}, on() {}, off() {}, end: capture };
    await proxy.forward({ method: "GET", headers: {}, url: "/v1/models" }, res, send, capture);
    expect(output).toHaveLength(2);
    expect(output.join(" ")).not.toContain(marker);
    expect(output[0]).toMatch(/Provider (unavailable|request failed)/);
  }
});
