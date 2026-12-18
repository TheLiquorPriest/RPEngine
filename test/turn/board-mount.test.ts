// PLAN §2. The mounted owner board still requires a page reader.
import { test, expect } from "bun:test";
import { compose } from "../../src/app/compose";
import { makeBed, OWNER, type Bed } from "../app/helpers";
const chat = "ship";
const session = "thread";
const generation = "season";
const message = "12";
const paths = {
  reader: "/api/v1/live/board-reader", chat: "/api/v1/chats/:chat/board", jobs: "/api/v1/jobs/board", run: "/api/v1/runs/:run/board",
  whole: "/api/v1/runs/:run/whole", range: "/api/v1/runs/:run/range", stream: "/api/v1/runs/:run/stream",
};

async function fixture() {
  const bed = await makeBed();
  const composition = compose();
  try {
    const app = await bed.open({ areas: composition.areas, config: { lumiverse: { url: null, user: OWNER } } });
    const turns = composition.turns()!;
    await app.writes.run(db => {
      if (!turns.store.user(OWNER).chat(chat)) turns.store.user(OWNER).createChat({ id: chat });
      db.run("INSERT OR IGNORE INTO talk(user,id,chat,opened) VALUES(?,?,?,?)", [OWNER, session, chat, 30]);
    });
    await turns.chats.place(OWNER, chat, { character: null, chat: { name: "Ship" } });
    const token = await app.auth.mintSession("web shell");
    const auth = app.auth.answer("page", token.token, "tcp")!;
    const routes = app.routes.fix();
    async function read(key: keyof typeof paths, signal = new AbortController().signal, account = auth,
      run = "missing", query: Record<string, string | number> = key === "run" ? { chat, session } : {}): Promise<unknown> {
      const route = routes.get(paths[key])?.get("GET")?.route;
      if (!route || "raw" in route) throw Error("missing route");
      return route.handle({ auth: account, user: OWNER, params: { chat, run }, signal, body: undefined, query });
    }

    return { auth, read, close: () => bed.remove() };
  } catch (error) {
    await bed.remove();
    throw error;
  }
}
test("an ordinary mount serves the owner's board and denies a non-page reader", async () => {
  const m = await fixture();
  try {
    expect(await m.read("chat")).toMatchObject({ activeComplete: true, runs: [], gaps: [] });
    expect(await m.read("jobs")).toMatchObject({ runs: [], rows: [] });
    expect(await m.read("reader")).toMatchObject({ user: OWNER, chat: null });
    for (const key of ["jobs", "reader"] as const)
      await expect(m.read(key, undefined, { ...m.auth, listener: "command" })).rejects.toMatchObject({ status: 403 });
  }
  finally { await m.close(); }
});
