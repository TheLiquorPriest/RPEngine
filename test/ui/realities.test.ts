// The realities on the World, GM and Map pages, as drawn (plan §6.6): a chat of one reality shows no picker and no note; with more, the
// picker offers each, the scene's first, a pick the chat no longer holds falls back to the scene's, and while another is shown the page
// says it only looks; Browse names where one away went and, looking into another reality, offers no search. Every name is invented.

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import { LookingNote, RealityPicker, type RealityOffered, realityLook } from "../../src/frontend/realities";
import { BrowseView, type BrowseViewProps } from "../../src/ui/pages/world/browse";
import { NO_FILTER } from "../../src/ui/pages/world/read";
import { banners, elements, expand, textOf } from "./vnodes";

const HOLLOW: RealityOffered = { id: "r1", name: "The Hollow", world: "The Hollow", scene: true };
const MIRROR: RealityOffered = { id: "r2", name: "The Mirror", world: "Mirror Vale", scene: false };

describe("the realities a page offers", () => {
  test("a chat of one reality shows no picker and no note, whatever was picked", () => {
    const look = realityLook([HOLLOW], "r2");
    expect(look).toEqual({ shown: null, looking: false, named: null });
    expect(expand(h(RealityPicker, { offered: [HOLLOW], look, onPick: () => undefined }))).toBeNull();
    expect(expand(h(LookingNote, { look }))).toBeNull();
  });

  test("with more, the scene's is shown first and by default, another is looked into when picked, and a pick no longer held falls back to the scene's", () => {
    const offered = [HOLLOW, MIRROR];
    expect(realityLook(offered, null)).toMatchObject({ shown: "r1", looking: false });
    expect(realityLook(offered, "r3")).toMatchObject({ shown: "r1", looking: false });
    const look = realityLook(offered, "r2");
    expect(look).toMatchObject({ shown: "r2", looking: true });
    const picked: string[] = [];
    const picker = expand(h(RealityPicker, { offered, look, onPick: (id: string) => picked.push(id) }));
    expect(elements(picker).filter((e) => e.type === "option").map((e) => textOf(e.props.children))).toEqual(["The Hollow (the scene)", "The Mirror · Mirror Vale"]);
    const note = banners(expand(h(LookingNote, { look })));
    expect(note.map((b) => b.title)).toEqual(["Looking at The Mirror"]);
    expect(note[0]?.text).toContain("The scene is in The Hollow");
    expect(expand(h(LookingNote, { look: realityLook(offered, null) }))).toBeNull();
  });
});

describe("Browse looking into another reality", () => {
  const props = (over: Partial<BrowseViewProps>): BrowseViewProps => ({
    kind: "people",
    onKind: () => undefined,
    filter: NO_FILTER,
    onFilter: () => undefined,
    draft: "",
    onDraft: () => undefined,
    words: "",
    onSearch: () => undefined,
    onClear: () => undefined,
    searchKind: "any",
    onSearchKind: () => undefined,
    list: {
      items: [{ ref: "entity:wren", id: "wren", name: "Wren Ashdown", what: "Person", where: "place:mill", whereName: "The mill", place: "place:mill", placeName: "The mill", tier: "principal", gone: true, away: "The Mirror", open: null, stage: null }],
      total: 1,
      more: false,
      loading: false,
      problem: null,
      onMore: () => undefined,
    },
    found: { reply: null, loading: false, problem: null, onAll: () => undefined },
    onDetail: () => undefined,
    onTree: () => undefined,
    ...over,
  });

  test("one away is named away, with where they went, not gone", () => {
    const row = elements(expand(h(BrowseView, props({})))).find((e) => e.type === "li" && e.props["data-ref"] === "entity:wren");
    const text = textOf(row?.props.children);
    expect(text).toContain("away in The Mirror");
    expect(text).not.toContain("gone");
  });

  test("no search is offered, and why is said", () => {
    const tree = expand(h(BrowseView, props({ noSearch: "Search finds in the scene's reality: pick it to search." })));
    expect(elements(tree).some((e) => e.type === "form")).toBe(false);
    expect(textOf(tree)).toContain("Search finds in the scene's reality");
    expect(elements(expand(h(BrowseView, props({})))).some((e) => e.type === "form")).toBe(true);
  });
});
