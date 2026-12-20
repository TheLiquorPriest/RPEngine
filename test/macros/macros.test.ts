// Core §§4, 9.1 and API/UX §8. A small indexed seat/era projection with invented data.
import { expect, test } from "bun:test";
import { compile } from "@earendil-works/pi-schema";
import { createHash } from "node:crypto";
import { deriveDeterministicSeed, Xoshiro128StarStar } from "../../src/kernel/sovereignty/prng";
import {
  ALLOWED_MACRO_SURFACES, AST_CACHE_LIMITS, AUTOCOMPLETE_GROUPS, FORBIDDEN_MACRO_SURFACES,
  MacroAstCache, MacroAudienceError, MacroSurfaceForbiddenError, SecretTwinIndex,
  macroAutocompleteQuerySchema, macroEvaluateRequestSchema, macroEvaluateResponseSchema,
  type MacroBinding, type MacroEvalContext, type MacroResolver,
  type MacroScope, type MacroSymbol, type MacroValue, type Visibility,
} from "../../src/macros";
import { analyzeCacheZone, assertMacroSurfaceAllowed } from "../../src/macros/zones";
import { compileMacro } from "../../src/macros/parser/cache";
import { evaluateMacro } from "../../src/macros/evaluator/evaluate";
import { evaluateMacroForAudiences, getMacroAutocomplete } from "../../src/macros/evaluator/preview";
import { normalizeSecretText, secretDigest } from "../../src/macros/secrets/twins";

const ctx: MacroEvalContext = {
  worldId: "w", branchId: "b", realityId: "r1", asOfTurnSeq: 21, viewerSeatId: "a",
  viewerRole: "owner", veilState: "down", cacheZone: 2, surface: "wiki",
  outputEncoding: "plain_text", prngSeed: 924183n,
  maxDepth: 8, maxWikiTransclusionDepth: 4, maxExpandedBytes: 131_072,
};
const open = { ...ctx, veilState: "open" } as const;
const player = { ...open, viewerRole: "seat_player" } as const;
const registry = new Map([["A", ["a"]], ["B", ["b"]], ["C", ["c"]], ["Bob", ["b", "c"]]]);

class Projection implements MacroResolver {
  readonly scopes = new Map<MacroScope, Map<string, MacroBinding>>();
  readonly learned = new Map<string, Map<string, number>>();
  readonly secretTwins = new SecretTwinIndex();
  readonly symbols: MacroSymbol[] = [];
  reads = 0;
  put(scope: MacroScope, key: string, value: MacroValue, visibility: Visibility = "public") {
    if (!this.scopes.has(scope)) this.scopes.set(scope, new Map());
    this.scopes.get(scope)!.set(key, { visibility, value, sourceRef: scope + "/" + key });
    return this;
  }
  resolveSeats(name: string) { return registry.get(name) ?? []; }
  heldSecrets(lens: MacroEvalContext) { return this.learned.get(lens.viewerSeatId) ?? new Map<string, number>(); }
  lookup(scope: MacroScope, q: Parameters<MacroResolver["lookup"]>[1], lens: MacroEvalContext): MacroBinding | undefined {
    this.reads++;
    if (lens.worldId !== "w" || lens.branchId !== "b" || lens.realityId !== "r1") return;
    if (q.kind === "call" && q.name === "name" && q.args[0] === "bird" && scope === "world")
      return { value: lens.asOfTurnSeq < 20 ? "Pip" : "Kite", visibility: "public" };
    if (q.kind === "call" && q.name === "known_name" && q.args[0] === "bird" && scope === "caller")
      return { value: lens.viewerSeatId === "a" ? "Feather" : "Wing", visibility: "public" };
    const key = q.kind === "path" ? q.path : "key" in q ? q.kind + "::" + q.key
      : [q.kind === "call" ? q.name : q.kind, ...q.args].join(":");
    return this.scopes.get(scope)?.get(key);
  }
  autocomplete({ prefix, limit }: Parameters<NonNullable<MacroResolver["autocomplete"]>>[0]) {
    return this.symbols.filter(s => s.symbol.toLowerCase().startsWith(prefix)).slice(0, limit);
  }
}

function fixture() {
  return new Projection()
    .put("caller", "pov.name", "Nia")
    .put("caller", "self.name", "nia reed")
    .put("caller", "knows:a:gate", true)
    .put("scene", "in_scene:bird", true)
    .put("scene", "scene.place.name", "  east gate  ")
    .put("scene", "scene.hour", 3)
    .put("world", "world.title", "Harbor")
    .put("world", "world.clock.date", "First Rain")
    .put("world", "world.clock.weekday", "Day Two")
    .put("world", "world.clock.time", "dawn")
    .put("world", "clock", "dawn")
    .put("world", "clock:day", "day 2")
    .put("world", "outlet::Persona/Identity", "{{pov.name}} of {{world.title}}")
    .put("world", "wiki::Tall Tower#Roof", "View of {{world.title}}")
    .put("world", "wiki::harbor", "[[Tall Tower#Roof]]")
    .put("world", "pronoun:bird:subj", "she")
    .put("world", "pronoun:bird:obj", "her")
    .put("world", "pronoun:bird:poss", "hers")
    .put("world", "pronoun:bird:refl", "herself");
}

const render = (source: string, lens: MacroEvalContext = ctx, resolver: MacroResolver = fixture()) =>
  evaluateMacro(source, lens, resolver);
const codes = (result: ReturnType<typeof render>) => result.diagnostics.map(d => d.code);

test("one compiled tree covers escapes, comments, migration hints and trim controls", () => {
  const template = ' A  {{trim}}  B \n {{- pov.name -}}\t C{{//}}D{{// Secret known="A"}}E ' + "\\{{pov.name}}";
  const result = render(template);
  expect(result.resolvedText).toBe(" ABNiaCDE {{pov.name}}");
  expect(codes(result)).toEqual(["WARN_SECRET_COMMENT_MIGRATION"]);
  expect(result.diagnostics[0].hint).toContain("{{#secret}}");
  expect(compileMacro("{{// any}}").nodes).toHaveLength(0);
  expect(render("before {{bad").resolvedText).toBe("before ");
  expect(codes(render("{{missing_function(x)}}"))).toContain("ERR_MACRO_UNKNOWN");
  expect(codes(render("{{missing}}"))).toContain("ERR_MACRO_UNKNOWN");
  expect(render('{{value | "safe"}}', ctx, fixture().put("local", "value", "{{pov.name}}")).resolvedText).toBe("safe");
});

test("five scopes shadow one another, including a restricted binding. Lookups honor turn, reality and seat", () => {
  const r = fixture();
  for (const scope of ["world", "blueprint", "scene", "caller", "local"] as const) {
    r.put(scope, "label", scope);
    expect(render("{{label}}", ctx, r).resolvedText).toBe(scope);
  }
  r.put("local", "label", "private", "hidden");
  expect(render('{{label | "safe"}}', ctx, r).resolvedText).toBe("safe");
  const text = "{{name(bird)}} {{known_name(entity=bird)}}";
  expect(render(text).resolvedText).toBe("Kite Feather");
  expect(render(text, { ...ctx, viewerSeatId: "b", asOfTurnSeq: 12 }).resolvedText).toBe("Pip Wing");
  for (const key of ["worldId", "branchId", "realityId"]) expect(render(text, { ...ctx, [key]: "away" }).resolvedText).toBe(" ");
});

test("pronouns, clock, nested outlets, display labels and chained pipes use visible sources", () => {
  expect(render(['{{pronoun(bird, "subj")}}', '{{pronoun(entity=bird, form="obj")}}',
    '{{pronoun(bird, "poss")}}', '{{pronoun(bird, "refl")}}'].join("/")).resolvedText).toBe("she/her/hers/herself");
  expect(render('{{clock()}} {{clock("day")}} {{world.clock.date}} {{world.clock.weekday}} {{world.clock.time}}').resolvedText)
    .toBe("dawn day 2 First Rain Day Two dawn");
  const result = render("{{outlet::Persona/Identity | upper}} · [[Tall Tower#Roof|Up]] · {{wiki::harbor}}");
  expect(result.resolvedText).toBe("NIA OF HARBOR · Up · View of Harbor");
  expect(result.sourceChips.map(s => s.sourceRef)).toContain("world/wiki::Tall Tower#Roof");
  expect(render('{{scene.place.name | trim | title}} {{world.title | lower}} {{none | "a|b" | upper}}').resolvedText)
    .toBe("East Gate harbor A|B");
});

test("predicate precedence, grouping, comparisons, knowledge and branches are pure and short-circuit", () => {
  for (const predicate of [
    "exists(pov.name)", "exists scene.hour", "knows(a, gate) && in_scene(bird)",
    "!(scene.hour < 3 || false)", 'world.title == "Harbor" && scene.hour != 0',
    "scene.hour >= 3 && scene.hour <= 3", "scene.hour > -0.25 && scene.hour < 4",
    "false || true && true", "true || exists(absent)",
  ]) {
    const result = render("{{#if " + predicate + "}}yes{{#else}}no{{/if}}");
    expect(result.resolvedText).toBe("yes");
    expect(result.diagnostics).toHaveLength(0);
  }
  expect(render("{{#if knows(b, gate)}}leak{{else}}{{#if !exists(x)}}ok{{/if}}{{/if}}").resolvedText).toBe("ok");
  expect(codes(render("{{#if !}}no{{/if}}"))).toContain("ERR_MACRO_SYNTAX");
});

test("receipt amounts preserve vague prose, exact units, false and genuine zero", () => {
  const r = fixture()
    .put("blueprint", "bp.coin.a.cost", { kind: "vague", band: "modest", prose: "some change" })
    .put("blueprint", "bp.coin.b.cost", { kind: "exact", value: 12.3, unit: "crowns", minorUnits: 2 })
    .put("local", "zero", 0).put("local", "flag", false).put("local", "bad", NaN);
  const result = render('{{bp.coin.a.cost | format}}, {{bp.coin.b.cost | format}}, {{zero | "?"}}, {{flag | "?"}}, {{bad | "?"}}',
    { ...ctx, surface: "receipt" }, r);
  expect(result.resolvedText).toBe("some change, 12.30 crowns, 0, false, ?");
  expect(result.resolvedText).not.toContain("$0.00");
  expect(result.resolvedText).not.toContain("NaN");
});

test("outlet and Wiki graphs enforce active-path cycles, distinct depth ceilings and re-entry after return", () => {
  const r = fixture().put("world", "outlet::ring", "[[loop]]").put("world", "wiki::loop", "{{outlet::ring}}");
  expect(codes(render("{{outlet::ring}}", ctx, r))).toContain("ERR_MACRO_RECURSION_LIMIT");
  for (let i = 0; i < 9; i++) {
    r.put("world", "outlet::o" + i, i === 8 ? "end" : "{{outlet::o" + (i + 1) + "}}");
    r.put("world", "wiki::w" + i, i === 4 ? "end" : "[[w" + (i + 1) + "]]");
  }
  expect(render("[[w1]]{{outlet::o1}}[[w1]]", ctx, r).resolvedText).toBe("endendend");
  for (const source of ["[[w0]]", "{{outlet::o0}}"])
    expect(codes(render(source, ctx, r))).toContain("ERR_MACRO_RECURSION_LIMIT");
});

test("known, excluded and learned visibility agree at the receipt turn under the active seat", () => {
  const text = '{{#secret known="A, B" hidden_from="B, C"}}red door{{/secret}}';
  const b = { ...ctx, viewerSeatId: "b" }, c = { ...ctx, viewerSeatId: "c" };
  const r = fixture();
  r.learned.set("b", new Map([[secretDigest("red door"), 22]]));
  expect(render(text, ctx, r).resolvedText).toBe("red door");
  expect(render(text, b, r).resolvedText).toBe("");
  expect(render(text, { ...b, asOfTurnSeq: 22 }, r).resolvedText).toBe("red door");
  expect(render(text, { ...c, asOfTurnSeq: 23 }, r).resolvedText).toBe("");
  expect(render('{{#secret hidden_from="B"}}safe{{/secret}}').resolvedText).toBe("safe");
  expect(render(text, open).redactedSpans).toEqual([{ start: 0, end: text.length, kind: "secret", redacted: false }]);
  expect(render('{{#secret known="B"}}outer{{#secret known="A"}}inner{{/secret}}{{/secret}}', player).resolvedText).toBe("");
});

test("malformed, unknown, ambiguous and unclosed marks stay closed, even with receipt or crossing syntax", () => {
  const r = fixture();
  r.learned.set("a", new Map([[secretDigest("sealed"), 1]]));
  for (const [source, code] of [
    ['{{#secret known="Bob"}}sealed{{/secret}}', "ERR_SECRET_MARK_AMBIGUOUS"],
    ['{{#secret known="Missing"}}sealed{{/secret}}', "ERR_SECRET_MARK_MALFORMED"],
    ['{{#secret known="A" known="B"}}sealed{{/secret}}', "ERR_SECRET_MARK_MALFORMED"],
    ['{{#secret known=A}}sealed{{/secret}}', "ERR_SECRET_MARK_MALFORMED"],
    ['{{#secret known = "A"}}sealed{{/secret}}', "ERR_SECRET_MARK_MALFORMED"],
    ['{{#secret known="A,"}}sealed{{/secret}}', "ERR_SECRET_MARK_MALFORMED"],
    ['{{#secret other="A"}}sealed{{/secret}}', "ERR_SECRET_MARK_MALFORMED"],
    ["{{#secret}}sealed{{/secret}}", "ERR_SECRET_MARK_MALFORMED"],
    ['{{#secret known="A"}}sealed', "ERR_SECRET_MARK_UNCLOSED"],
    ['{{#secret known="A" sealed', "ERR_SECRET_MARK_UNCLOSED"],
    ['{{#if true}}{{#secret known="A"}}{{/if}}sealed', "ERR_MACRO_SYNTAX"],
    ['[[bad{{#secret known="A"}}sealed', "ERR_SECRET_MARK_UNCLOSED"],
  ] as const) {
    const result = render(source, ctx, r);
    expect(result.resolvedText).toBe("");
    expect(codes(result)).toContain(code);
    expect(JSON.stringify(result)).not.toContain("sealed");
  }
  expect(render('public{{#secret known=A}}sealed{{/secret}}after').resolvedText).toBe("publicafter");
  expect(render('public{{#secret known=A}}sealed{{/secret}}after', open).resolvedText).toBe("publicsealedafter");
  expect(render('{{#secret known="A"}}sealed', open).resolvedText).toBe("sealed");
});

test("cross-entry normalized SHA-256 twins enforce the strictest gate across overlaps and pasted paragraphs", () => {
  const r = fixture();
  const source = '{{#secret known="B"}}“Ash   AT\ndawn!”{{/secret}}';
  const normalized = "ash at dawn";
  expect(normalizeSecretText(" ‟ASH   at  dawn! ” ")).toBe(normalized);
  r.secretTwins.registerTemplate(compileMacro(source), "wiki/grey", ctx, r);
  expect([...r.secretTwins.entries()]).toEqual([{
    normSha256: createHash("sha256").update(normalized).digest("hex"),
    knownSeatIds: ["b"], hiddenFromSeatIds: [], sourceRef: "wiki/grey",
  }]);
  r.secretTwins.register("at dawn", { sourceRef: "persona/east", knownSeatIds: ["a"], hiddenFromSeatIds: [] });
  r.secretTwins.prepare();
  const copy = "before\n\nAsh  at DAWN\n\nafter";
  for (const surface of ["wiki", "guidance", "persona_opening"] as const) {
    const result = render(copy, { ...ctx, surface }, r);
    expect(result.resolvedText).toBe("before\n\n\n\nafter");
    expect(codes(result)).toContain("WARN_SECRET_TWIN_UNMARKED");
    expect(JSON.stringify(result)).not.toContain("wiki/grey");
  }
  const preview = render(copy, open, r);
  expect(preview.resolvedText).toBe(copy);
  expect(preview.diagnostics[0].sourceRef).toBeDefined();
  expect(render("Ash at dawn", { ...ctx, viewerSeatId: "b" }, r).resolvedText).toBe("Ash ");
  expect(render('Ash at dawn ' + source).resolvedText).toBe(" ");
  expect(render("Ash {{hour}}", ctx, r.put("local", "hour", "at dawn")).resolvedText).toBe("");
  expect(render("{{outlet::note}}", player, r.put("world", "outlet::note", copy)).resolvedText).not.toContain("Ash");
});

test("pasted templates are gated before lookups, and marked text is never its own unmarked twin", () => {
  const r = fixture();
  const source = '{{#secret known="B"}}Meet {{name(bird)}} at dawn{{/secret}}';
  r.secretTwins.registerTemplate(compileMacro(source), "wiki/flock", ctx, r);
  const copy = "start Meet {{name(bird)}} at dawn end";
  const safe = render(copy, player, r);
  expect(safe.resolvedText).toBe("start  end");
  expect(codes(safe)).toContain("WARN_SECRET_TWIN_UNMARKED");
  expect(safe.sourceChips).toHaveLength(0);
  expect(r.reads).toBe(0);
  expect(codes(render(source, player, r))).not.toContain("WARN_SECRET_TWIN_UNMARKED");
  expect(codes(render(source, open, r))).not.toContain("WARN_SECRET_TWIN_UNMARKED");
  expect(render(copy, open, r).resolvedText).toBe("start Meet Kite at dawn end");
  expect(render(source, open, r).resolvedText).toBe("Meet Kite at dawn");
  r.secretTwins.registerTemplate(compileMacro('{{#secret known="Bob"}}Never seen{{/secret}}'), "wiki/other", ctx, r);
  expect(render("never seen", ctx, r).resolvedText).toBe("");
});

test("one storage row per digest and source combines narrower and nested audiences", () => {
  const r = fixture();
  const index = r.secretTwins;
  const source = '{{#secret known="A, B"}}paper fox{{/secret}}{{#secret known="B, C"}}Paper FOX!{{/secret}}';
  index.registerTemplate(compileMacro(source), "wiki/fox", ctx, r);
  expect([...index.entries()]).toEqual([{
    normSha256: secretDigest("paper fox"), sourceRef: "wiki/fox", knownSeatIds: ["b"], hiddenFromSeatIds: [],
  }]);
  expect(render("paper fox", ctx, r).resolvedText).toBe("");
  expect(render("paper fox", { ...ctx, viewerSeatId: "b" }, r).resolvedText).toBe("paper fox");
  const nested = '{{#secret known="A"}}outside {{#secret known="B"}}inner prose{{/secret}}{{/secret}}';
  index.registerTemplate(compileMacro(nested), "wiki/box", ctx, r);
  expect(index.size).toBe(3);
  for (const viewerSeatId of ["a", "b", "c"])
    expect(render("inner prose", { ...ctx, viewerSeatId }, r).resolvedText).toBe("");
});

test("no mutable form reaches scope resolution. Red pills carry the original promotion inputs", () => {
  const r = fixture();
  for (const name of ["setvar", "incvar", "decvar", "setglobalvar", "addvar"]) {
    const expr = name + "::score::1";
    const result = render("{{" + expr + "}}", ctx, r);
    expect(result.resolvedText).toBe("");
    expect(result.diagnostics[0]).toMatchObject({
      code: "ERR_MACRO_MUTATION_FORBIDDEN", severity: "error", color: "red",
      promotion: { suggestedFieldName: "score", suggestedScope: name === "setglobalvar" ? "blueprint" : "scene", originalExpr: expr },
    });
  }
  expect(codes(render("{{incvar}}", ctx, r))).toContain("ERR_MACRO_MUTATION_FORBIDDEN");
  expect(codes(render("{{#if setvar(x)}}stop{{/if}}", ctx, r))).toContain("ERR_MACRO_MUTATION_FORBIDDEN");
  expect(r.reads).toBe(0);
});

test("static zones include dormant branches and predicates. Nested live content raises the effective rank", () => {
  for (const [rank, source] of [
    [0, "static {{WORLD_LAW}}{{CRAFT_VOICE}}{{outlet::static/law}}"],
    [1, '{{self.name}}{{self.pronouns}}{{name(bird)}}{{pronoun(bird,"obj")}}{{world.title}}'],
    [2, "{{pov.name}} [[Tower]] {{known_name(bird)}} {{outlet::news}} {{scene.hour}}"],
    [3, "{{#if false}}{{pick::a|b}}{{else}}{{world.clock.time}}{{/if}}"],
    [3, "{{#if bp.heat.a.live}}hot{{/if}}"],
  ] as const) expect(analyzeCacheZone(compileMacro(source)).effectiveCacheZoneRank).toBe(rank);
  for (const zone of [0, 1] as const)
    expect(analyzeCacheZone(compileMacro("{{clock()}}"), zone).diagnostics[0].code).toBe("WARN_MACRO_CACHE_ZONE_BREACH");
  expect(analyzeCacheZone(compileMacro("[[Tower]]"), 1).diagnostics).toHaveLength(1);
  const r = fixture().put("world", "outlet::static/law", "{{world.clock.time}}");
  expect(render("{{outlet::static/law}}", ctx, r).cacheZoneRank).toBe(3);
});

test("the kernel supplies every draw, including omitted counts and highest dice", () => {
  for (const [source, count, sides, keep, offset] of [
    ["{{roll::d20}}", 1, 20, 1, 0], ['{{roll("d20")}}', 1, 20, 1, 0],
    ["{{roll::d20+3}}", 1, 20, 1, 3], ["{{roll::2d6}}", 2, 6, 2, 0],
    ["{{roll::2d6-1}}", 2, 6, 2, -1], ["{{roll::3d8kh2}}", 3, 8, 2, 0],
  ] as const) {
    const key = compileMacro(source).hash + ":0";
    const rng = new Xoshiro128StarStar(deriveDeterministicSeed(String(ctx.prngSeed), ctx.asOfTurnSeq, key, 0));
    const dice = Array.from({ length: count }, () => rng.nextInt(1, sides)).sort((a, b) => b - a);
    const expected = dice.slice(0, keep).reduce<number>((sum, die) => sum + die, offset);
    expect(render(source).resolvedText).toBe(String(expected));
  }
  for (const invalid of ["0d6", "d0", "2d8kh0", "2d8kh3", "3d8kh", "d20.5"])
    expect(codes(render("{{roll::" + invalid + "}}"))).toContain("ERR_MACRO_SYNTAX");
});

test("xoshiro128** carries a take and varies on reseed. Pick sticks across calls", () => {
  const r = fixture().put("world", "outlet::draw", "{{pick::oak|pine|ash}}:{{random::x|y|z}}:{{roll::2d6+3}}");
  const source = Array(8).fill("{{outlet::draw}}").join(",");
  const original = render(source, ctx, r).resolvedText;
  expect(render(source, ctx, r).resolvedText).toBe(original);
  expect(render(source, { ...ctx, prngSeed: ctx.prngSeed + 1n }, r).resolvedText).not.toBe(original);
  const draws = original.split(",").map(s => s.split(":"));
  expect(new Set(draws.map(d => d[0])).size).toBe(1);
  expect(new Set(draws.map(d => d[1])).size).toBeGreaterThan(1);
  expect(draws.every(([, , n]) => Number(n) >= 5 && Number(n) <= 15)).toBeTrue();
  const calls = '{{pick("red, blue", "green")}}:{{random("x","y")}}:{{roll("2d6+3")}}';
  expect(render(calls).resolvedText).toMatch(/^(red, blue|green):[xy]:([5-9]|1[0-5])$/);
  expect(render(calls).resolvedText).toBe(render(calls).resolvedText);
  expect(render(calls, { ...ctx, branchId: "carry" }).resolvedText).toBe(render(calls).resolvedText);
  for (const bad of ['roll("2d6junk")', 'random("a",)', 'pick()', 'pick("one"']) {
    expect(codes(render("{{" + bad + "}}"))).toContain("ERR_MACRO_SYNTAX");
  }
  expect(codes(render("{{roll::99999999d6}}"))).toContain("ERR_MACRO_AST_LIMIT");
});

test("surface guard rejects immutable history and executable formats before lookup", () => {
  const r = fixture();
  for (const surface of ALLOWED_MACRO_SURFACES) assertMacroSurfaceAllowed(surface);
  for (const surface of FORBIDDEN_MACRO_SURFACES) {
    // @ts-expect-error Exercise the runtime boundary a non-TypeScript caller can reach.
    expect(() => render("{{world.title}}", { ...ctx, surface }, r)).toThrow(MacroSurfaceForbiddenError);
    expect(() => assertMacroSurfaceAllowed(surface)).toThrow(MacroSurfaceForbiddenError);
  }
  expect(r.reads).toBe(0);
});

test("only omniscient roles with an open Veil see other seats' secrets and horizons", () => {
  const r = fixture().put("world", "world.arc", "horizon", "layer4");
  const source = '{{#secret known="B"}}sealed{{/secret}}{{world.arc}}';
  for (const viewerRole of ["omniscient", "owner", "Showrunner", "Author", "GM", "Co-Writer", "Director",
    "Keeper", "Co-GM", "Assistant", "Workshop Architect"] as const) {
    expect(render(source, { ...open, viewerRole }, r).resolvedText).toBe("sealedhorizon");
    expect(render(source, { ...ctx, viewerRole }, r).resolvedText).toBe("");
  }
  for (const viewerRole of ["Narrator", "Editor", "Clerk", "Referee", "Principal Character", "Ensemble",
    "Understudy", "Corpus Excavator", "seat_player", "hud_companion", "character"] as const)
    expect(render(source, { ...open, viewerRole }, r).resolvedText).toBe("");
});

test("all lenses are authorized before lookup. Hidden and absent symbols yield identical inspector results", () => {
  const r = fixture().put("world", "world.arc", "secret-key", "layer4");
  for (const [lens, code] of [[player, "seat_forbidden"], [ctx, "veil_locked"]] as const) {
    for (const audience of ["omniscient", "character:b"] as const) {
      expect(() => evaluateMacroForAudiences("{{pov.name}}", lens, ["spoiler_safe", audience], r))
        .toThrow(new MacroAudienceError(code));
    }
  }
  expect(r.reads).toBe(0);
  expect(render("{{world.arc}}", player, r)).toEqual(render("{{world.nil}}", player, r));
  const views = evaluateMacroForAudiences('{{world.arc | "?"}} {{known_name(bird)}}', open,
    ["omniscient", "spoiler_safe", "character:b"], r);
  expect(views.map(v => v.resolvedText)).toEqual(["secret-key Feather", "? Feather", "? Wing"]);
  expect(JSON.stringify(views.slice(1))).not.toContain("secret-key");
  expect(JSON.stringify(views.slice(1))).not.toContain("world.arc");
  expect(compile(macroEvaluateResponseSchema).check(views)).toBeTrue();
  expect(evaluateMacroForAudiences("{{world.arc}}", player, ["character:a"], r)[0].resolvedText).toBe("");
});

test("autocomplete filters all five groups by scope, seat, prefix and Veil", () => {
  const resolver = fixture();
  resolver.symbols.push(
    { group: "Wiki Outlets", symbol: "outlet::inn", visibility: ["a"] },
    { group: "Wiki Outlets", symbol: "outlet::private", visibility: ["b"] },
    { group: "Blueprint Values", symbol: "bp.coin.a.cost", visibility: "public", surfaces: ["receipt"] },
    ...(["gm", "secret", "layer4"] as const).map(visibility => ({
      group: "Blueprint Values" as const, symbol: "bp.hidden." + visibility, visibility,
    })),
  );
  for (const lens of [ctx, player]) {
    const groups = getMacroAutocomplete({ ...lens, prefix: "{{", resolver });
    expect(groups.map(g => g.group)).toEqual([...AUTOCOMPLETE_GROUPS]);
    expect(groups[2].symbols).toEqual(["outlet::inn"]);
    expect(groups[3].symbols).toHaveLength(0);
    expect(groups[4].symbols).toContain("roll::2d6+3");
  }
  expect(getMacroAutocomplete({ ...open, prefix: "{{ bp.hidden", resolver })[3].symbols).toHaveLength(3);
  expect(getMacroAutocomplete({ ...player, surface: "receipt", prefix: "bp.", resolver })[3].symbols).toEqual(["bp.coin.a.cost"]);
});

test("pi-schema accepts the wire contract and rejects injected seat, execution and audience inputs", () => {
  const ask = { template: "{{pov.name}}", branchId: "b", audiences: ["spoiler_safe", "character:a"], surface: "plain_text" };
  const request = compile(macroEvaluateRequestSchema);
  expect(request.check(ask)).toBeTrue();
  for (const change of [{ viewerRole: "owner" }, { surface: "sql" }, { asOfTurnSeq: -1 }, { audiences: [] },
    { cacheZone: 4 }, { audiences: ["character:"] }, { audiences: ["other"] }])
    expect(request.check({ ...ask, ...change })).toBeFalse();
  expect(compile(macroAutocompleteQuerySchema).check({ branchId: "b", surface: "wiki", prefix: "{{" })).toBeTrue();
  expect(compile(macroEvaluateResponseSchema).check([{ audience: "omniscient" }])).toBeFalse();
});

test("context encoding covers authored and resolved HTML, Wiki labels and markdown destinations", () => {
  const r = fixture().put("local", "value", '<script>"x"</script>');
  for (const outputEncoding of ["markdown_prose", "plain_text", "viewspec_label"] as const) {
    const text = render("<font>{{value}}</font>[[harbor|<script>]][bad](javascript:run)", { ...ctx, outputEncoding }, r).resolvedText;
    expect(text).not.toContain("<");
    if (outputEncoding === "markdown_prose") expect(text).not.toContain("](");
    if (outputEncoding === "viewspec_label") expect(text).toContain("&quot;");
  }
});

test("frozen syntax, LRU recency and byte ceilings, AST, recursion and UTF-8 expansion limits", () => {
  expect(AST_CACHE_LIMITS).toEqual({ maxEntries: 4096, maxBytes: 16_777_216 });
  const cache = new MacroAstCache({ maxEntries: 2, maxBytes: 2048 * 8 });
  const a = cache.compile("a"), b = cache.compile("b");
  expect(Object.isFrozen(a.nodes[0])).toBeTrue();
  expect(cache.compile("a")).toBe(a);
  cache.compile("c");
  expect(cache.compile("b")).not.toBe(b);
  cache.compile("x".repeat(30_000));
  expect(cache.size).toBe(2);
  expect(cache.bytes).toBeLessThanOrEqual(2048 * 8);
  const tiny = new MacroAstCache({ maxEntries: 3, maxBytes: cache.bytes });
  const first = tiny.compile("a"), second = tiny.compile("b");
  expect(tiny.compile("a")).toBe(first);
  tiny.compile("c");
  expect(tiny.size).toBe(2);
  expect(tiny.compile("a")).toBe(first);
  expect(tiny.compile("b")).not.toBe(second);
  expect(codes(render("{{pov.name}}".repeat(513)))).toContain("ERR_MACRO_AST_LIMIT");
  expect(codes(render("{{#if true}}".repeat(20)))).toContain("ERR_MACRO_RECURSION_LIMIT");
  expect(render("é".repeat(65_536)).resolvedText).toHaveLength(65_536);
  expect(codes(render("é".repeat(65_537)))).toContain("ERR_MACRO_BYTE_LIMIT");
  expect(codes(render("<".repeat(40_000)))).toContain("ERR_MACRO_BYTE_LIMIT");
});

test("100 warm mixed evaluations average under 0.5 ms", () => {
  const r = fixture();
  const text = '{{#if exists(pov.name)}}{{outlet::Persona/Identity}}{{/if}} [[harbor]] ' +
    '{{#secret known="B"}}locked{{/secret}} {{roll::2d6+3}} {{known_name(bird)}}';
  const run = () => evaluateMacro(text, ctx, r).resolvedText;
  const first = run();
  expect(first).toContain("Nia of Harbor View of Harbor");
  expect(first).not.toContain("locked");
  for (let i = 0; i < 10; i++) run();
  const start = performance.now();
  let last = "";
  for (let i = 0; i < 100; i++) last = run();
  const average = (performance.now() - start) / 100;
  console.log("Warm macro mean over 100 iterations", average.toFixed(4), "ms");
  expect(last).toBe(first);
  expect(average).toBeLessThan(0.5);
});
