// 4.1.1.2 W4. Exercise the browser road against the declared POST route
// and a real catalog, including a proxy which accepts upgrades but goes quiet.
import { expect, test } from "bun:test";
import type { Link } from "rp-harness/client";
import type { LiveHub } from "../../src/app";
import { RPH_CHORD_RELAY_PATH, rphRoutes } from "../../src/turn/rph/routes";
import type { RphService } from "../../src/turn/rph/service";
import type { LiveUpdate, Road } from "../../src/ui/roads";
import { connectRpeDaemon, createRelayChordLink } from "../../src/ui/rph/relay-link";
import { previewLink } from "../../dev/preview/ui/mock-rph";
import { callRoute } from "../app/call";

function relay(acceptLink: (link: Link) => void) {
  let listener: ((update: LiveUpdate) => void) | undefined;
  let following: string | undefined;
  const sizes: number[] = [];
  let posts = 0, events = 0, acknowledgements = 0, outstanding = 0;
  const { routes, closeLinks } = rphRoutes(() => ({ daemon: { acceptLink } } as unknown as RphService), {
    publishKind(chat: string, kind: string, data: unknown) {
      expect(following).toBe(chat);
      sizes.push(JSON.stringify(data).length);
      outstanding = Math.max(outstanding, ++events - acknowledgements);
      listener?.({ type: "events", chat, events: [{ kind, data }] } as LiveUpdate);
    },
  } as unknown as LiveHub);
  const route = routes.find(r => r.path === RPH_CHORD_RELAY_PATH) as Parameters<typeof callRoute>[0];
  const road: Road = {
    kind: "relay",
    async request(method, path, text, token) {
      expect([method, path]).toEqual(["POST", RPH_CHORD_RELAY_PATH]);
      const body = JSON.parse(text!);
      if (token === "expired" && body.op === "send") return { status: 401, text: "" };
      if (body.frame?.startsWith(":ack:")) acknowledgements++;
      sizes.push(text!.length);
      posts++;
      const reply = await callRoute(route, { user: "owner", body });
      return { status: 200, text: JSON.stringify(reply) };
    },
    onLive(fn) { listener = fn; return () => { listener = undefined; }; },
    async follow(chat) { following = chat; },
    async unfollow() { following = undefined; },
    close: closeLinks,
  };
  return { road, reset: (chat?: string) => listener?.({ type: "reset", chat }),
    stats: () => ({ posts, events, outstanding, largest: Math.max(...sizes), following }) };
}

test("a multi-window Chord frame survives token renewal and unrelated chat resets in both directions", async () => {
  const via = relay(link => link.onMessage(bytes => link.send(bytes)));
  let token = "expired", renewals = 0, closes = 0;
  const link = await createRelayChordLink(via.road, () => token, "sample", async () => {
    token = "renewed";
    renewals++;
    return true;
  });
  try {
    link.onClose(() => { closes++; });
    via.reset("switched");
    const echo = Promise.withResolvers<Uint8Array>();
    link.onMessage(echo.resolve);
    const data = Buffer.alloc(1200 * 1024, "a long snapshot\u0000\ufffd");
    link.send(data);
    expect(data.equals(await echo.promise)).toBeTrue();
    expect(renewals).toBe(1);
    expect(closes).toBe(0);
    expect(via.stats().events).toBeGreaterThan(6);
    expect(via.stats().largest).toBeLessThan(256 * 1024);
    expect(via.stats().outstanding).toBe(3);
    via.reset();
    expect(closes).toBe(1);
    expect(via.stats().following).toBeUndefined();
  } finally { link.close(); via.road.close(); }
});

test("one refused send and a lost acknowledgement recover in order without repeating the command", async () => {
  let sends = 0, acks = 0, delivered = 0;
  const via = relay(link => link.onMessage(bytes => { delivered++; link.send(bytes); }));
  const request = via.road.request;
  via.road.request = async (method, path, text, token) => {
    const frame = JSON.parse(text!).frame;
    if (frame?.startsWith(":ack:")) {
      if (++acks === 1) throw new DOMException("Suspended", "AbortError");
    } else if (frame && ++sends === 1) return { status: 429, text: "Busy" };
    return request(method, path, text, token);
  };
  const link = await createRelayChordLink(via.road, () => "current", "sample");
  try {
    const answer = Promise.withResolvers<Uint8Array>();
    link.onMessage(answer.resolve);
    link.send(new Uint8Array([7]));
    expect(await answer.promise).toEqual(new Uint8Array([7]));
    for (let n = 0; acks < 2 && n < 60; n++) await Bun.sleep(50);
    expect({ sends, acks, delivered }).toEqual({ sends: 2, acks: 2, delivered: 1 });
    via.reset("rph-chord:sample");
    expect(via.stats().following).toBeUndefined();
  } finally { link.close(); via.road.close(); }
}, 8000);

for (const mode of ["ready", "blocked", "quiet", "closed"]) {
  test("a " + mode + " Direct upgrade selects the working catalog within two seconds", async () => {
    let peer: Link | undefined;
    const via = relay(link => {
      const local = previewLink();
      local.onMessage(bytes => link.send(bytes));
      link.onMessage(bytes => local.send(bytes));
      link.onClose(() => local.close());
    });
    const paths: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(req, server) {
        paths.push(new URL(req.url).pathname);
        if (mode === "blocked") return new Response(null, { status: 502 });
        if (!server.upgrade(req, { headers: { "Sec-WebSocket-Protocol": "rpe.chord" } })) return new Response(null, { status: 400 });
      },
      websocket: {
        open(ws) {
          if (mode === "closed") ws.close();
          if (mode !== "ready") return;
          peer = previewLink();
          peer.onMessage(bytes => { ws.send(bytes); });
        },
        message(_ws, data) { if (typeof data !== "string") peer?.send(data); },
        close() { peer?.close(); },
      },
    });
    const start = performance.now();
    const choice: [string, number][] = [];
    try {
      const catalog = await connectRpeDaemon({
        road: { ...via.road, kind: "direct" }, baseUrl: server.url.href,
        getToken: () => "test", relay: () => via.road, reconnect: false,
        onRoad(kind) { choice.push([kind, performance.now() - start]); },
      });
      try {
        expect(paths).toEqual(["/api/v1/rph/chord-ws"]);
        expect(choice.map(([kind]) => kind)).toEqual([mode === "ready" ? "direct" : "relay"]);
        expect(choice[0]![1]).toBeLessThan(2000);
        expect((await catalog.listSessions({ kind: "story", limit: 1 })).length).toBe(1);
        expect(via.stats().posts > 0).toBe(mode !== "ready");
      } finally { await catalog.close(); }
    } finally { await server.stop(true); via.road.close(); }
  });
}
