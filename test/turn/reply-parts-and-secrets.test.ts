// §4.59. Check the reply hold setting and the note displayed beside it.

import { describe, expect, test } from "bun:test";
import type { VNode } from "preact";
import { groupOf } from "../../src/app/setting-list";
import type { SettingView, SettingsReply } from "../../src/shared/api";
import { TURN_DEFAULTS, TURN_SETTINGS } from "../../src/turn";
import { CHAT } from "./bed";
import { SettingsView } from "../../src/ui/pages/settings";

describe("reply.wholeHoldSeconds setting and Settings page note (4.59 (b), §4.2, §5.1)", () => {
  test("reply.wholeHoldSeconds defaults to 540, carries advice above 590, and SettingsView renders the exact §5.1 note beside stream/hold settings", () => {
    const def = TURN_SETTINGS.find((s) => s.key === "reply.wholeHoldSeconds");
    expect(def).toBeDefined();
    expect(def!.default).toBe(540);
    expect(TURN_DEFAULTS.wholeHoldSeconds).toBe(540);
    expect(def!.name).toBe("A reply asked for whole: how long the chat is held");
    expect(def!.about).toBe(
      "For a chat set to receive its reply whole and not as a stream: the seconds after which RPE ends the generation with one line saying the turn is still at work. The turn goes on, and Go on, on the turn's page, brings the reply. Lumiverse ends a generation that has shown nothing for ten minutes, so a value past 600 means nothing.",
    );
    expect(def!.advice).toEqual([
      {
        above: 590,
        says: "Lumiverse ends a generation that has shown nothing for ten minutes. At this value its own limit comes first, and the reply is lost to it.",
      },
    ]);
    expect(groupOf(def!)).toMatchObject({ group: "The reply", section: "Turns and replies" });

    const makeSetting = (key: string, name: string, value: number | boolean): SettingView => ({
      key,
      pattern: key,
      name,
      about: def!.about,
      section: "Turns and replies",
      group: "The reply",
      effect: "turn",
      effectWords: "from the next turn",
      takes: typeof value === "number" ? { type: "number", least: 1 } : { type: "yesNo" },
      takesWords: typeof value === "number" ? "a number" : "yes or no",
      orNone: false,
      none: null,
      unset: null,
      unit: typeof value === "number" ? "seconds" : null,
      default: value,
      value,
      from: "shipped",
      file: null,
      joined: false,
      levels: ["shipped", "global", "chat"],
      set: [],
      passed: null,
      advice: [],
      row: null,
    });
    const reply: SettingsReply = {
      chat: CHAT,
      sections: [{ title: "Turns and replies", about: "Turns and replies." }],
      settings: [
        makeSetting("reply.releaseParts", "Release a reply part by part", false),
        makeSetting("reply.wholeHoldSeconds", def!.name, 540),
      ],
      files: [],
      facts: [],
      unread: [],
    };
    const collectText = (node: unknown): string => {
      if (node === null || node === undefined || typeof node === "boolean") return "";
      if (typeof node === "string" || typeof node === "number") return String(node);
      if (Array.isArray(node)) return node.map(collectText).join(" ");
      if (typeof node === "object" && "type" in node && "props" in node) {
        const vn = node as VNode<Record<string, unknown>>;
        if (typeof vn.type === "function") {
          const fn = vn.type as (props: Record<string, unknown>) => unknown;
          try {
            return collectText(fn(vn.props));
          } catch {
            // Stateful child components (like SettingRow with useState) carry `aside` directly on their props!
            return collectText(vn.props.aside) + " " + collectText(vn.props.children);
          }
        }
        return collectText(vn.props.children);
      }
      return "";
    };
    const rendered = collectText(
      SettingsView({
        chat: CHAT,
        shown: { reply, loading: false, problem: null, busy: null, refusal: null },
        level: "chat",
        onLevel: () => undefined,
        query: "",
        onQuery: () => undefined,
        changedOnly: false,
        onChangedOnly: () => undefined,
        section: "Turns and replies",
        onSection: () => undefined,
        openKey: null,
        connections: [],
        definitions: [],
        books: null,
        switches: null,
        switchesProblem: null,
        onWrite: () => undefined,
        onTakeAway: () => undefined,
        onGo: () => undefined,
      }),
    );
    expect(rendered).toContain("With streaming off, a reply that takes longer than the hold arrives by Go on, on the turn's page.");
  });
});
