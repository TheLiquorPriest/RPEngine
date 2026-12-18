// Build 4.13: the World and Rules pages follow their own sealed cursors through the real HTTP client.
// A filtered list has its own positions even when two filters would include the same row.

import { expect, test } from "bun:test";
import { render, type ComponentChildren } from "preact";
import { act } from "preact/test-utils";
import { STORE_OPS } from "../../src/store/types";
import { AppContext, type UiApp } from "../../src/ui/app";
import { createClient, webConnector } from "../../src/ui/client";
import { RulesPage } from "../../src/ui/pages/rules";
import { History } from "../../src/ui/pages/world/tools";
import { browserDeps } from "../../src/ui/roads";
import { createUiSettings, UiSettingsContext } from "../../src/ui/ui-settings";
import { inventedWorld, play } from "../store/fixtures";
import { CHAT, openTurnBed, playsWorld, USER } from "../turn/bed";
import { openPage } from "./kept/dom";

test("Older changes and Older firings append once, stop at the end and refuse cursors outside their list", async () => {
  const b = await openTurnBed({ answers: [] });
  let token: string | null = (await b.app.auth.mintPageToken(USER, "extension")).token;
  const client = createClient(webConnector(b.listening.url, { get: () => token, set: (next) => (token = next) }, browserDeps()));
  const page = openPage();
  const root = page.document.createElement("div");
  const settings = createUiSettings(null);
  settings.take({ "pages.rowsPage": 2 });
  const draw = (view: ComponentChildren) => act(() => {
    render(<UiSettingsContext.Provider value={settings}><AppContext.Provider value={{ client } as UiApp}>{view}</AppContext.Provider></UiSettingsContext.Provider>, root as unknown as HTMLElement);
  });
  try {
    await playsWorld(b, inventedWorld());
    const turns: string[] = [];
    await b.app.writes.run(async () => {
      for (let n = 1; n <= 9; n++) {
        const t = await play(b.turns.store.user(USER), CHAT, `m-${n}`, `Tide ${n}`, n, [
          { lane: "engine", op: STORE_OPS.value, value: { at: "world", key: "tide", value: `mark-${n}` }, by: "gm", source: "gm" },
        ]);
        turns.push(t.id);
        const rule = n % 2 ? "harbor" : "other";
        const body = JSON.stringify({ rule, path: `@shipped/.rules/${rule}.md`, level: "shipped", moment: "run-end", agent: { id: "a", definition: "author" }, action: "remind" });
        await b.turns.store.db.run('INSERT INTO rule_firing ("user", chat, rule, body, at) VALUES (?, ?, ?, ?, ?)', [USER, CHAT, rule, body, n]);
      }
    });
    const path = `/api/v1/chats/${CHAT}`;
    const history = `${path}/state/history?at=world&part=tide`;
    const firings = `${path}/rules/firings?rule=harbor`;
    const get = async (url: string) => {
      const res = await b.page<{ items: { id: string }[]; next: string | null }>("GET", url);
      expect(res.status).toBe(200);
      return res.body;
    };
    const walk = async (row: string, label: string, url: string) => {
      const all = await get(url);
      expect(all.items).toHaveLength(5);
      const selector = `[${row}]`;
      for (const count of [2, 4, 5]) {
        await b.until(label, () => root.querySelectorAll(selector).length >= count);
        expect(root.querySelectorAll(selector).map((item) => item.getAttribute(row))).toEqual(all.items.slice(0, count).map((item) => item.id));
        const older = root.querySelectorAll("button").find((button) => button.textContent === label);
        if (count < 5) await act(() => older!.click());
        else expect(older).toBeUndefined();
      }
    };
    const turn = turns[4]!;
    await draw(<History chat={CHAT} at="world" part="tide" turn={turn} onClose={() => {}} />);
    await walk("data-change", "Older changes", `${history}&turn=${turn}`);
    expect(root.textContent).toContain("mark-5");
    expect(root.textContent).not.toContain("mark-6");
    await draw(<RulesPage chat={CHAT} at={["~log", "harbor"]} />);
    await walk("data-firing", "Older firings", firings);
    expect(root.textContent).not.toContain("other");

    const h = (await get(`${history}&limit=2`)).next!;
    const f = (await get(`${firings}&limit=2`)).next!;
    const more = await get(`${path}/state/history?part=tide&at=world&limit=3&cursor=${h}`);
    expect(more.items).toEqual((await get(history)).items.slice(2, 5));
    for (const [url, cursor, foreign] of [[history, h, f], [firings, f, h]] as const) {
      for (const bad of ["", "2", "broken", `${cursor}x`, foreign]) {
        expect((await b.page("GET", `${url}&cursor=${bad}`)).status).toBe(400);
      }
      expect((await b.page("GET", `${url.replace(path, "/api/v1/chats/elsewhere")}&cursor=${cursor}`)).status).toBe(400);
      expect((await b.page("GET", `${url}&limit=0`)).status).toBe(400);
    }
    for (const url of [history.replace("world", "place:pier"), history.replace("tide", "wind"), `${history}&turn=${turns[8]}`]) {
      expect((await b.page("GET", `${url}&cursor=${h}`)).status).toBe(400);
    }
    expect((await b.page("GET", `${path}/rules/firings?cursor=${f}`)).status).toBe(400);
    expect((await b.page("GET", `${path}/rules/firings?rule=other&cursor=${f}`)).status).toBe(400);
  } finally {
    await act(() => render(null, root as unknown as HTMLElement));
    page.close();
    client.close();
    await b.close();
  }
});
