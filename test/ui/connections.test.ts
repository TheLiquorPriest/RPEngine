// The Connections page, read from its view as drawn: which connection is the default, how each signs its
// calls and whether a key is set, never the key; its model's limits and where each comes from; what
// saving the form sends (a key typed once, kept when none is typed, taken away when asked; the user's own
// limits for its model; the rest of a connection sent whole, since a save replaces it); a test of a
// connection and what came of it; a removal that asks first; and RPE's refusals in its own words.

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import { type ConnectionsAction, ConnectionsView, type ConnectionsViewProps, draftOf, filterProviders, limitsWords, SETTING_PREFIX, testConnection } from "../../src/ui/pages/connections/index";
import { priceFieldsFor, priceOverrideOf, priceWords } from "../../src/ui/pages/connections/pricing";
import { NO_SIGNIN, SignInPanel, signInCalls, signInSteps, signInWords } from "../../src/ui/pages/connections/signin";
import type { ConnectionShown, ConnectionsShown, ProviderOffer, SaveConnection } from "../../src/shared/api";
import { duration } from "../../src/ui/words";
import { SettingName } from "../../src/ui/pages/settings/names";
import { askingClient, settle } from "./asking";
import { banners, elements, expand, press, type Stand, textOf } from "./vnodes";

/** The setting's name is read through the app's settings route, which the view's expansion has no app for: it is drawn as its key here. */
const STAND: Stand = new Map([[SettingName, (props) => props.settingKey]]);

const KEYED: ConnectionShown = { id: "c-flash", name: "Flash", provider: "deepseek", auth: "key", model: "deepseek-v4-flash", effort: "high", retries: 4, limits: { "deepseek-v4-flash": { contextWindow: 64_000 } }, default: true, key: { set: true }, limitsInForce: { contextWindow: { tokens: 64_000, from: "user" }, maxTokens: { tokens: 8_192, from: "pi" }, pictures: null, audio: null, video: null, cost: null, asked: ["pictures"] } };
const SIGNED: ConnectionShown = { id: "c-studio", name: "Studio", provider: "anthropic", auth: "signin", default: false, key: null, signedIn: false, limitsInForce: null };
const LIST: ConnectionsShown = {
  connections: [KEYED, SIGNED],
  default: "c-flash",
  providers: [
    { id: "deepseek", name: "DeepSeek", auth: ["key"], apis: [], needsBaseUrl: false, embeds: true, draws: false, classifies: false, writes: true, settings: [] },
    { id: "anthropic", name: "Anthropic", auth: ["key", "signin"], apis: [], needsBaseUrl: false, embeds: false, draws: false, classifies: false, writes: true, settings: [] },
  ],
};

function view(over: Partial<ConnectionsViewProps> = {}) {
  const asked: unknown[] = [];
  const props: ConnectionsViewProps = {
    list: LIST,
    loading: false,
    problem: null,
    action: { kind: "none" },
    saving: false,
    refusal: null,
    onAction: (action: ConnectionsAction) => asked.push(action),
    onSave: (save: SaveConnection, id: string | null) => asked.push({ save, id }),
    onRemove: (id) => asked.push({ remove: id }),
    onDefault: (id) => asked.push({ default: id }),
    tests: {},
    onTest: (id) => asked.push({ test: id }),
    signIn: () => ({ shown: undefined, start: (id) => asked.push({ signInStart: id }), code: () => undefined, finish: (id, code) => asked.push({ signInFinish: id, code }), cancel: (id) => asked.push({ signInCancel: id }), out: (id) => asked.push({ signInOut: id }) }),
    ...over,
  };
  const tree = expand(h(ConnectionsView, props), STAND);
  return { tree, text: textOf(tree), asked };
}

const entries = (fields: Record<string, string>): [string, string][] => Object.entries(fields);

describe("the Connections page", () => {
  test("it says which connection is the default and how each signs its calls, and shows no key", () => {
    const { tree, text, asked } = view();
    expect(text).toContain("Flashdefault");
    expect(text).toContain("deepseek · deepseek-v4-flash · thinks at high");
    expect(text).toContain("A key is set.");
    expect(text).toContain("Not signed in to its provider.");
    expect(text).not.toContain("9f3c");
    // Only the connection that is not the default offers to become it.
    press(tree, "Make it the default");
    expect(asked).toEqual([{ default: "c-studio" }]);
  });

  test("the form to change a connection starts with its values and an empty key field; a key typed is sent, none typed keeps it, and one can be taken away", () => {
    const { tree, text } = view({ action: { kind: "form", id: "c-flash" } });
    const inputs = elements(tree).filter((e) => e.type === "input");
    expect(inputs.find((e) => e.props.name === "name")?.props.defaultValue).toBe("Flash");
    expect(inputs.find((e) => e.props.name === "key")?.props).toMatchObject({ type: "password", defaultValue: "" });
    expect(text).not.toContain("9f3c");
    // Each select starts at the connection's own choice, so a save that does not touch it keeps it.
    const chosen = (select: string): unknown[] => elements(elements(tree).find((e) => e.type === "select" && e.props.name === select)?.props.children).filter((e) => e.type === "option" && e.props.selected === true).map((e) => e.props.value);
    expect([chosen("provider"), chosen("auth"), chosen("effort")]).toEqual([["deepseek"], ["key"], ["high"]]);
    // The user's own limits for its model start as they are set.
    expect([inputs.find((e) => e.props.name === "contextWindow")?.props.value, inputs.find((e) => e.props.name === "maxTokens")?.props.value]).toEqual(["64000", "8192"]);
    const typed = { name: "Flash", provider: "deepseek", auth: "key", model: "deepseek-v4-flash", effort: "max", baseUrl: "", api: "", retries: "4", contextWindow: "64000", maxTokens: "" };
    // A save replaces the connection whole: what the form shows starts as it is, and goes as the form leaves it.
    const kept = draftOf(entries({ ...typed, key: "" }), KEYED);
    expect(kept).toEqual({ connection: { name: "Flash", provider: "deepseek", auth: "key", baseUrl: null, api: null, model: "deepseek-v4-flash", effort: "max", serialTools: null, messageThreads: null, retries: 4, limits: { "deepseek-v4-flash": { contextWindow: 64_000 } } } });
    // A limit typed sets the user's own for the model, both left empty take them away, and another model's stay as they were.
    expect(draftOf(entries({ ...typed, key: "", maxTokens: "4096" }), KEYED).connection.limits).toEqual({ "deepseek-v4-flash": { contextWindow: 64_000, maxTokens: 4096 } });
    expect(draftOf(entries({ ...typed, key: "", contextWindow: "" }), KEYED).connection.limits).toBeNull();
    expect(draftOf(entries({ ...typed, key: "", contextWindow: "", model: "deepseek-v4-pro" }), KEYED).connection.limits).toEqual({ "deepseek-v4-flash": { contextWindow: 64_000 } });
    expect(draftOf(entries({ ...typed, key: " sk-not-a-real-key " }), KEYED).key).toBe("sk-not-a-real-key");
    expect(draftOf(entries({ ...typed, key: "", dropKey: "on" }), KEYED).key).toBeNull();
    // A new one: no effort chosen is the model's own, and no retries or limit typed sets none of the connection's own.
    expect(draftOf(entries({ ...typed, effort: "", retries: "", contextWindow: "", key: "sk-not-a-real-key" }), null)).toMatchObject({ connection: { effort: null, retries: null, limits: null }, key: "sk-not-a-real-key" });
  });

  test("removing asks first, and RPE's refusal is shown in its words, in the form when one is open", () => {
    const listed = view();
    const removes = elements(listed.tree).filter((e) => e.type === "button" && textOf(e.props.children) === "Remove");
    expect(removes[1]?.props.class).toContain("danger");
    (removes[1]?.props.onClick as () => void)();
    expect(listed.asked).toEqual([{ kind: "remove", id: "c-studio" }]);
    const asking = view({ action: { kind: "remove", id: "c-studio" } });
    expect(asking.text).toContain("Remove Studio?");
    press(asking.tree, "Remove it");
    press(asking.tree, "Keep it");
    expect(asking.asked).toEqual([{ remove: "c-studio" }, { kind: "none" }]);
    const refusal = "A connection needs a name.";
    expect(banners(view({ refusal }).tree)).toEqual([{ title: "RPE did not make that change", text: `RPE did not make that change${refusal}` }]);
    expect(banners(view({ refusal, action: { kind: "form", id: null } }).tree).map((b) => b.title)).toEqual(["RPE did not save it"]);
  });

  test("each connection shows its model's limits and where each comes from; a test says how long it took and which model answered, or the provider's words", async () => {
    const listed = view();
    expect(textOf(elements(listed.tree).find((e) => e.props["data-limits"] === "c-flash")?.props.children)).toBe("Context window: 64,000 tokens, yours · Longest reply: 8,192 tokens, as pi lists it · Audio: Default (sent) · Video: Default (sent).");
    expect(textOf(elements(listed.tree).find((e) => e.props["data-limits"] === "c-studio")?.props.children)).toBe("Context window: not known · Longest reply: not known · Audio: Default (sent) · Video: Default (sent).");
    const flash = elements(listed.tree).find((e) => e.props["data-connection"] === "c-flash");
    press(flash, "Test it");
    expect(listed.asked).toEqual([{ test: "c-flash" }]);
    const answered = view({ tests: { "c-flash": { busy: false, tested: { ok: true, ms: 840, model: "deepseek-v4-flash", limits: { contextWindow: { tokens: 128_000, from: "pi" }, maxTokens: null, pictures: null, audio: null, video: null, cost: null, asked: ["maxTokens", "pictures"] } }, problem: null } } });
    expect(answered.text).toContain(`It answered in ${duration(840)}, as deepseek-v4-flash. Context window: 128,000 tokens, as pi lists it · Longest reply: not known · Audio: Default (sent) · Video: Default (sent).`);
    const refused = view({ tests: { "c-studio": { busy: false, tested: { ok: false, ms: 120, error: "401: the key (the key) is not valid.", limits: null }, problem: null } } });
    expect(banners(refused.tree)).toEqual([{ title: "It did not answer", text: `It did not answer401: the key (the key) is not valid. (${duration(120)})` }]);
    // The test calls its route for the connection; RPE's own refusal is said in its words.
    const { client, asked } = askingClient();
    const done = testConnection(client, "c-flash");
    expect(asked.map((a) => [a.key, a.params])).toEqual([["POST /api/v1/connections/:id/test", { id: "c-flash" }]]);
    asked[0]?.fail(new Error("RPE has no connection c-flash."));
    await settle();
    expect(await done).toEqual({ busy: false, tested: null, problem: "RPE has no connection c-flash." });
  });

  test("a test that answers as another model than the connection names, with limits the catalogue lists, says so in one sentence and offers them; taking them opens the form with them filled in and writes nothing", () => {
    const tested = { ok: true as const, ms: 900, model: "deepseek-flash", limits: { contextWindow: { tokens: 1_000_000, from: "pi" as const }, maxTokens: { tokens: 384_000, from: "pi" as const }, pictures: null, audio: null, video: null, cost: null, asked: ["pictures" as const] } };
    const other = view({ tests: { "c-flash": { busy: false, tested, problem: null } } });
    const offer = elements(other.tree).find((e) => e.props["data-offer"] === "limits");
    expect(textOf(offer?.props.children)).toBe("The provider answered as deepseek-flash, not deepseek-v4-flash, so RPH does not use these figures for this connection unless you take them as its own.Take these limits");
    press(offer, "Take these limits");
    expect(other.asked).toEqual([{ kind: "form", id: "c-flash", fill: { contextWindow: 1_000_000, maxTokens: 384_000 } }]);
    // The same model, or a catalogue with nothing for it: no offer.
    expect(elements(view({ tests: { "c-flash": { busy: false, tested: { ...tested, model: "deepseek-v4-flash" }, problem: null } } }).tree).some((e) => e.props["data-offer"] === "limits")).toBe(false);
    expect(elements(view({ tests: { "c-flash": { busy: false, tested: { ...tested, limits: { contextWindow: null, maxTokens: null, pictures: null, audio: null, video: null, cost: null, asked: ["contextWindow", "maxTokens", "pictures"] } }, problem: null } } }).tree).some((e) => e.props["data-offer"] === "limits")).toBe(false);
    // The form opens with the figures filled in, says nothing is written until saved, and saving sends them as the connection's model's own.
    const form = view({ action: { kind: "form", id: "c-flash", fill: { contextWindow: 1_000_000, maxTokens: 384_000 } } });
    const field = (name: string) => elements(form.tree).find((e) => e.type === "input" && e.props.name === name)?.props.value;
    expect([field("contextWindow"), field("maxTokens")]).toEqual(["1000000", "384000"]);
    expect(elements(form.tree).some((e) => e.props["data-filled"] === "true")).toBe(true);
    expect(form.asked).toEqual([]);
    const save = draftOf(entries({ name: "Flash", provider: "deepseek", auth: "key", model: "deepseek-v4-flash", contextWindow: "1000000", maxTokens: "384000" }), KEYED);
    expect(save.connection.limits).toEqual({ "deepseek-v4-flash": { contextWindow: 1_000_000, maxTokens: 384_000 } });
  });

  test("changing the form's model fills the two limit fields with that model's own figures, or empties them, so one model's figures never go under another's name", () => {
    const withTwo: ConnectionShown = { ...KEYED, limits: { "deepseek-v4-flash": { contextWindow: 64_000 }, "deepseek-v4-pro": { maxTokens: 16_000 } } };
    const form = view({ list: { ...LIST, connections: [withTwo, SIGNED] }, action: { kind: "form", id: "c-flash" } });
    const values: Record<string, { value: string }> = { contextWindow: { value: "64000" }, maxTokens: { value: "" } };
    const model = elements(form.tree).find((e) => e.type === "input" && e.props.name === "model");
    const type = (value: string): void => ((model?.props.onInput ?? model?.props.oninput) as (event: unknown) => void)({ currentTarget: { value, form: { elements: { namedItem: (name: string) => values[name] } } } });
    type("deepseek-v4-pro");
    expect([values.contextWindow?.value, values.maxTokens?.value]).toEqual(["", "16000"]);
    type("some-other-model");
    expect([values.contextWindow?.value, values.maxTokens?.value]).toEqual(["", ""]);
    type("deepseek-v4-flash");
    expect([values.contextWindow?.value, values.maxTokens?.value]).toEqual(["64000", ""]);
  });

  test("limits that could not be read say why, apart from limits nobody knows", () => {
    const unread = view({ list: { ...LIST, connections: [{ ...KEYED, limitsInForce: null, limitsProblem: "The model catalogue could not be read: its file is not JSON." }] } });
    expect(textOf(elements(unread.tree).find((e) => e.props["data-limits"] === "c-flash")?.props.children)).toBe("Its limits could not be read: The model catalogue could not be read: its file is not JSON.");
    expect(limitsWords(null)).toBe("Context window: not known · Longest reply: not known · Audio: Default (sent) · Video: Default (sent)");
  });

  test("the form shows and saves retries, message threads and serial tools, and the model's figures he enters", () => {
    const own: ConnectionShown = { ...KEYED, retries: 4, messageThreads: true };
    const form = view({ list: { ...LIST, connections: [own, SIGNED] }, action: { kind: "form", id: "c-flash" } });
    const input = (name: string) => elements(form.tree).find((e) => e.type === "input" && e.props.name === name)?.props;
    expect([input("retries")?.defaultValue, input("messageThreads")?.defaultChecked, input("serialTools")?.defaultChecked, input("contextWindow")?.value]).toEqual(["4", true, false, "64000"]);
    // Each says its default where it is left empty or unticked: Appendix D.1's two tries again, and message threads off.
    expect(form.text).toContain("Left empty, the number in");
    expect(form.text).toContain("Message threads: off unless ticked (Appendix D.1)");
    const saved = draftOf(entries({ name: "Flash", provider: "deepseek", auth: "key", model: "deepseek-v4-flash", retries: "3", serialTools: "on", contextWindow: "48000", maxTokens: "6000", key: "" }), own);
    expect(saved.connection).toMatchObject({ retries: 3, serialTools: true, messageThreads: null, limits: { "deepseek-v4-flash": { contextWindow: 48_000, maxTokens: 6000 } } });
    expect(draftOf(entries({ name: "Flash", provider: "deepseek", auth: "key", retries: "", key: "" }), own).connection).toMatchObject({ retries: null, serialTools: null, messageThreads: null });
  });
  test("the form lists every offered provider in harness order with search, and adapts fields to ProviderOffer (settings, auth, baseUrl, apis)", () => {
    const offers: ProviderOffer[] = [
      { id: "zeta", name: "Zeta Cloud", auth: ["key"], apis: ["openai-completions"], needsBaseUrl: false, embeds: false, draws: false, classifies: false, writes: true, settings: [] },
      {
        id: "cloudflare-ai-gateway",
        name: "Cloudflare AI Gateway",
        auth: ["key"],
        apis: ["openai-responses", "anthropic-messages", "openai-completions"],
        needsBaseUrl: false,
        embeds: false,
        draws: false,
        classifies: false,
        writes: true,
        settings: [
          { name: "CLOUDFLARE_ACCOUNT_ID", label: "Cloudflare account ID", about: "Your Cloudflare account id." },
          { name: "CLOUDFLARE_GATEWAY_ID", label: "AI Gateway ID", about: "Your gateway name." },
        ],
      },
      { id: "azure", name: "Azure", auth: ["key"], apis: ["azure-openai-responses", "openai-completions"], needsBaseUrl: true, embeds: false, draws: false, classifies: false, writes: true, settings: [] },
      { id: "openai-codex", name: "OpenAI Codex", auth: ["signin"], apis: ["openai-codex-responses"], needsBaseUrl: false, embeds: false, draws: false, classifies: false, writes: true, settings: [] },
      { id: "alpha-classifier", name: "Alpha Classifier", auth: ["key"], apis: [], needsBaseUrl: false, embeds: false, draws: false, classifies: true, writes: false, settings: [] },
    ];
    const offeredList: ConnectionsShown = {
      connections: [
        {
          id: "c-cf",
          name: "CF Gateway",
          provider: "cloudflare-ai-gateway",
          auth: "key",
          api: "anthropic-messages",
          settings: { CLOUDFLARE_ACCOUNT_ID: "acct-42", CLOUDFLARE_GATEWAY_ID: "gw-main" },
          default: true,
          key: { set: true },
          limitsInForce: null,
        },
      ],
      default: "c-cf",
      providers: offers,
    };

    // Exact harness order (not alphabetical) when search is empty, and preserved when filtered by name or id.
    expect(filterProviders(offers, "").map((p) => p.id)).toEqual(["zeta", "cloudflare-ai-gateway", "azure", "openai-codex", "alpha-classifier"]);
    expect(filterProviders(offers, "cloud").map((p) => p.id)).toEqual(["zeta", "cloudflare-ai-gateway"]);
    expect(filterProviders(offers, "CODEX").map((p) => p.id)).toEqual(["openai-codex"]);
    expect(filterProviders(offers, "no-such-provider")).toEqual([]);

    // Connection row displays non-secret provider settings using the harness's labels.
    const listed = view({ list: offeredList });
    expect(textOf(elements(listed.tree).find((e) => e.props["data-settings"] === "c-cf")?.props.children)).toBe("Cloudflare account ID: acct-42 · AI Gateway ID: gw-main");

    // New form lists every offered provider in harness order and updates via provider search.
    const adding = view({ list: offeredList, action: { kind: "form", id: null } });
    const optionsOf = (tree: unknown, selectName: string) =>
      elements(elements(tree).find((e) => e.type === "select" && e.props.name === selectName)?.props.children)
        .filter((e) => e.type === "option")
        .map((e) => ({ value: e.props.value, label: textOf(e.props.children), selected: e.props.selected === true }));
    expect(optionsOf(adding.tree, "provider").map((o) => o.value)).toEqual(["zeta", "cloudflare-ai-gateway", "azure", "openai-codex", "alpha-classifier"]);
    const search = elements(adding.tree).find((e) => e.type === "input" && e.props.name === "providerSearch");
    ((search?.props.onInput ?? search?.props.oninput) as (event: unknown) => void)({ currentTarget: { value: "codex" } });
    expect(adding.asked).toEqual([{ kind: "form", id: null, providerQuery: "codex", provider: "openai-codex", auth: "signin" }]);

    // Filtered form shows only matching providers in harness order, with count; unmatched search shows empty note and disables Save.
    const filtered = view({ list: offeredList, action: { kind: "form", id: null, providerQuery: "cloud" } });
    expect(optionsOf(filtered.tree, "provider").map((o) => o.value)).toEqual(["zeta", "cloudflare-ai-gateway"]);
    expect(filtered.text).toContain("Showing 2 of 5 providers.");
    const empty = view({ list: offeredList, action: { kind: "form", id: null, providerQuery: "zzz" } });
    expect(empty.text).toContain("No provider matches.");
    expect(elements(empty.tree).find((e) => e.type === "button" && e.props.type === "submit")?.props.disabled).toBe(true);

    // Provider with ProviderOffer.settings renders every setting with harness label and about, pre-filled when editing, and draftOf collects them.
    const cfForm = view({ list: offeredList, action: { kind: "form", id: "c-cf" } });
    const settingLabels = elements(cfForm.tree).filter((e) => e.props["data-provider-setting"] !== undefined);
    expect(settingLabels.map((e) => e.props["data-provider-setting"])).toEqual(["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_GATEWAY_ID"]);
    expect(cfForm.text).toContain("Cloudflare account ID");
    expect(cfForm.text).toContain("Your Cloudflare account id.");
    expect(cfForm.text).toContain("AI Gateway ID");
    expect(cfForm.text).toContain("Your gateway name.");
    expect(elements(cfForm.tree).find((e) => e.type === "input" && e.props.name === `${SETTING_PREFIX}CLOUDFLARE_ACCOUNT_ID`)?.props.defaultValue).toBe("acct-42");
    expect(elements(cfForm.tree).find((e) => e.type === "input" && e.props.name === `${SETTING_PREFIX}CLOUDFLARE_GATEWAY_ID`)?.props.defaultValue).toBe("gw-main");
    expect(optionsOf(cfForm.tree, "api")).toEqual([
      { value: "", label: "Default (openai-responses)", selected: false },
      { value: "openai-responses", label: "openai-responses", selected: false },
      { value: "anthropic-messages", label: "anthropic-messages", selected: true },
      { value: "openai-completions", label: "openai-completions", selected: false },
    ]);
    const savedWithSettings = draftOf(
      entries({
        name: "CF Gateway",
        provider: "cloudflare-ai-gateway",
        auth: "key",
        api: "anthropic-messages",
        [`${SETTING_PREFIX}CLOUDFLARE_ACCOUNT_ID`]: " acct-99 ",
        [`${SETTING_PREFIX}CLOUDFLARE_GATEWAY_ID`]: " gw-prod ",
        key: "sk-invented-cf-key",
      }),
      offeredList.connections[0] ?? null,
    );
    expect(savedWithSettings.connection.settings).toEqual({ CLOUDFLARE_ACCOUNT_ID: "acct-99", CLOUDFLARE_GATEWAY_ID: "gw-prod" });
    // Clearing all provider settings sends null, and switching away from a connection that had settings sends null too.
    expect(
      draftOf(
        entries({
          name: "CF Gateway",
          provider: "cloudflare-ai-gateway",
          auth: "key",
          [`${SETTING_PREFIX}CLOUDFLARE_ACCOUNT_ID`]: "",
          [`${SETTING_PREFIX}CLOUDFLARE_GATEWAY_ID`]: "",
        }),
        offeredList.connections[0] ?? null,
      ).connection.settings,
    ).toBeNull();
    expect(draftOf(entries({ name: "Moved", provider: "zeta", auth: "key" }), offeredList.connections[0] ?? null).connection.settings).toBeNull();

    // needsBaseUrl marks Address required; signin-only provider offers only signin, hides Address and Key.
    const azureForm = view({ list: offeredList, action: { kind: "form", id: null, provider: "azure" } });
    expect(elements(azureForm.tree).find((e) => e.type === "input" && e.props.name === "baseUrl")?.props.required).toBe(true);
    const codexForm = view({ list: offeredList, action: { kind: "form", id: null, provider: "openai-codex" } });
    expect(optionsOf(codexForm.tree, "auth").map((o) => o.value)).toEqual(["signin"]);
    expect(elements(codexForm.tree).some((e) => e.type === "input" && e.props.name === "key")).toBe(false);
    expect(elements(codexForm.tree).some((e) => e.type === "input" && e.props.name === "baseUrl")).toBe(false);
    expect(codexForm.text).toContain("Save the connection, then sign in to its provider");

    // Provider with apis: [] omits the API control and notes when it cannot write.
    const classifierForm = view({ list: offeredList, action: { kind: "form", id: null, provider: "alpha-classifier" } });
    expect(elements(classifierForm.tree).some((e) => e.props.name === "api")).toBe(false);
    expect(classifierForm.text).toContain("Agents cannot write on this provider.");
  });
});

describe("a connection that signs in", () => {
  test("a saved connection hides the new sign-in hint and accepts only explicit price and media overrides", () => {
    const form = view({ action: { kind: "form", id: SIGNED.id } });
    expect(form.text).not.toContain("Save the connection, then sign in");
    const priced = draftOf(Object.entries({ model: "beacon", pictures: "no", costInput: "2.5", costOutput: "15" }), null);
    expect(priced.connection.limits).toEqual({ beacon: { pictures: false, cost: { input: 2.5, output: 15 } } });
    const keyed = view({ action: { kind: "form", id: KEYED.id } });
    expect(keyed.text).toContain("Unknown — please enter");
    expect(elements(keyed.tree).find(e => e.props.name === "maxTokens")?.props["data-inherited"]).toBe(true);
  });

  test("a provider can ask for a choice and a secret, wait for authorization, and return its own failure", async () => {
    const { client, asked } = askingClient();
    const steps = signInSteps(signInCalls(client));
    const state = { provider: "studio", signedIn: false, until: null, ended: null, flow: "flow-a" };
    const start = steps.start("studio", NO_SIGNIN);
    asked.at(-1)?.answer({ flow: state.flow, paste: null, note: "", url: "", step: "prompt", stepId: "one",
      prompt: { id: "access", kind: "select", message: "Choose access", options: [{ value: "team", label: "Team" }] } });
    const first = await start;
    const finish = steps.finish("studio", first, "team");
    expect(asked.at(-1)?.body).toEqual({ flow: state.flow, stepId: "one", code: "team" });
    asked.at(-1)?.answer({ ...state, step: "prompt", stepId: "two", prompt: { id: "pin", kind: "secret", message: "Team PIN" } });
    const second = await finish;
    const panel = expand(h(SignInPanel, { name: "Studio", shown: second, onStart() {}, onCode() {}, onFinish() {}, onCancel() {}, onOut() {} }));
    expect(elements(panel).some(e => e.type === "input" && e.props.type === "password")).toBeTrue();
    const wait = steps.finish("studio", { ...second, code: "sample" }, "sample");
    expect(asked.at(-1)?.body).toEqual({ flow: state.flow, stepId: "two", code: "sample" });
    asked.at(-1)?.answer({ ...state, step: "progress", stepId: "three", note: "Checking" });
    const pending = await wait;
    expect(pending.code).toBe("");
    expect(pending.problem).toBeNull();
    const next = steps.poll("studio", pending);
    asked.at(-1)?.answer({ ...state, step: "device_code", stepId: "four", code: "BLUE", url: "https://provider.example" });
    const device = await next;
    expect(device.flow?.code).toBe("BLUE");
    const last = steps.poll("studio", device);
    asked.at(-1)?.answer({ ...state, flow: null, step: "error", note: "Access expired" });
    expect((await last).problem).toBe("Access expired");
  });

  test("a provider that finishes immediately shows the saved sign-in", async () => {
    const { client, asked } = askingClient();
    const start = signInSteps(signInCalls(client)).start("studio", NO_SIGNIN);
    asked[0]?.answer({ flow: "signed", paste: null, note: "", url: "", step: "done" });
    await settle();
    expect(asked[1]?.key).toBe("GET /api/v1/connections/:id/signin");
    asked[1]?.answer({ provider: "studio", signedIn: true, until: null, ended: null, flow: null, step: "done" });
    expect(await start).toMatchObject({ flow: null, state: { signedIn: true }, problem: null });
  });

  test("its paste-code flow is started, finished with what he pastes, and shown signed in until when", async () => {
    const { client, asked } = askingClient();
    const steps = signInSteps(signInCalls(client));
    const started = steps.start("c-studio", NO_SIGNIN);
    asked.find((a) => a.key === "POST /api/v1/connections/:id/signin")?.answer({ flow: "f1", url: "https://provider.example/sign-in", paste: "code", note: "Paste the code it shows." });
    const open = await started;
    expect(open.flow).toMatchObject({ flow: "f1", paste: "code" });
    const page = expand(h(SignInPanel, { name: "Studio", shown: { ...open, state: { provider: "any-provider", signedIn: false, until: null, flow: "f1", ended: null } }, onStart: () => undefined, onCode: () => undefined, onFinish: () => undefined, onCancel: () => undefined, onOut: () => undefined }));
    expect(textOf(page)).toContain("https://provider.example/sign-in");
    expect(textOf(page)).toContain("Paste the code the provider shows after you sign in");
    expect(textOf(page)).toContain("Paste the code it shows.");
    const finished = steps.finish("c-studio", open, "the-code");
    const finish = asked.find((a) => a.key === "POST /api/v1/connections/:id/signin/finish");
    expect(finish?.body).toEqual({ flow: "f1", code: "the-code" });
    finish?.answer({ provider: "any-provider", signedIn: true, until: Date.UTC(2026, 11, 1), flow: null, ended: null });
    const done = await finished;
    expect(done.flow).toBeNull();
    expect(signInWords(done.state)).toContain("Signed in to its provider until");
  });

  test("a paste-address flow asks for the browser redirect address based on SignInStart.paste, not the provider name", () => {
    const page = expand(
      h(SignInPanel, {
        name: "Custom Sign-In",
        shown: {
          state: { provider: "radius", signedIn: false, until: null, flow: "f-addr", ended: null },
          flow: { flow: "f-addr", url: "https://auth.example/authorize", paste: "address", note: "Copy the address bar." },
          code: "",
          busy: false,
          problem: null,
        },
        onStart: () => undefined,
        onCode: () => undefined,
        onFinish: () => undefined,
        onCancel: () => undefined,
        onOut: () => undefined,
      }),
    );
    expect(textOf(page)).toContain("Paste the address your browser was sent to after you signed in");
    expect(elements(page).some((e) => e.type === "input" && e.props.name === "code")).toBe(true);
    expect(elements(page).some((e) => e.type === "button" && textOf(e.props.children) === "Finish signing in")).toBe(true);
  });

  test("a device-code flow (paste: null with code) shows verification url, code, waiting status and Cancel (no paste input), and polling completes or reports end", async () => {
    const { client, asked } = askingClient();
    const steps = signInSteps(signInCalls(client));
    const started = steps.start("c-codex", NO_SIGNIN);
    asked.find((a) => a.key === "POST /api/v1/connections/:id/signin")?.answer({
      flow: "f-dev",
      url: "https://provider.example/device",
      paste: null,
      code: "WREN-4242",
      note: "Enter WREN-4242 at the address above.",
    });
    const open = await started;
    let cancelled = false;
    const page = expand(
      h(SignInPanel, {
        name: "Codex",
        shown: { ...open, state: { provider: "openai-codex", signedIn: false, until: null, flow: "f-dev", ended: null } },
        onStart: () => undefined,
        onCode: () => undefined,
        onFinish: () => undefined,
        onCancel: () => {
          cancelled = true;
        },
        onOut: () => undefined,
      }),
    );
    expect(textOf(page)).toContain("https://provider.example/device");
    expect(textOf(elements(page).find((e) => e.props["data-signin-code"] !== undefined)?.props.children)).toContain("WREN-4242");
    expect(elements(page).some((e) => e.props["data-signin-waiting"] !== undefined)).toBe(true);
    // No paste input and no Finish button when paste is null; Cancel is available throughout.
    expect(elements(page).some((e) => e.type === "input" && e.props.name === "code")).toBe(false);
    expect(elements(page).some((e) => e.type === "button" && textOf(e.props.children) === "Finish signing in")).toBe(false);
    press(page, "Cancel");
    expect(cancelled).toBe(true);

    // Poll while still pending keeps the open flow.
    const pollPending = steps.poll("c-codex", open);
    asked.at(-1)?.answer({ provider: "openai-codex", signedIn: false, until: null, flow: "f-dev", ended: null });
    const stillOpen = await pollPending;
    expect(stillOpen.flow?.flow).toBe("f-dev");
    expect(stillOpen.problem).toBeNull();

    // Poll once the provider completes the device flow closes the flow and reports signed in.
    const pollDone = steps.poll("c-codex", stillOpen);
    asked.at(-1)?.answer({ provider: "openai-codex", signedIn: true, until: Date.UTC(2026, 11, 2), flow: null, ended: null });
    const signed = await pollDone;
    expect(signed.flow).toBeNull();
    expect(signed.state?.signedIn).toBe(true);
    expect(signed.problem).toBeNull();

    // Poll when the flow ended without signing in closes the flow and shows why it ended.
    const pollEnded = steps.poll("c-codex", open);
    asked.at(-1)?.answer({ provider: "openai-codex", signedIn: false, until: null, flow: null, ended: "The device code expired." });
    const ended = await pollEnded;
    expect(ended.flow).toBeNull();
    expect(ended.problem).toBe("The device code expired.");

    // Cancelling calls the cancel route and clears the open flow.
    const cancelling = steps.cancel("c-codex", open);
    const cancelAsk = asked.at(-1);
    expect(cancelAsk?.key).toBe("POST /api/v1/connections/:id/signin/cancel");
    expect(cancelAsk?.body).toEqual({ flow: "f-dev" });
    cancelAsk?.answer(undefined);
    const afterCancel = await cancelling;
    expect(afterCancel.flow).toBeNull();
    expect(afterCancel.problem).toBeNull();
  });

  test("a key held says where it would go and the line to run on the server", () => {
    const held: ConnectionShown = { ...KEYED, id: "c-held", name: "Held", baseUrl: "https://other.example/v1", key: { set: true, waiting: true } };
    const { text } = view({ list: { ...LIST, connections: [held] } });
    expect(text).toContain("Its key is held and sent nowhere");
    expect(text).toContain("https://other.example/v1");
    expect(text).toContain("rpe allow Held");
  });

  test("each connection shows its model prices and provenance, saves and clears user price overrides, and includes no picture controls", () => {
    expect(priceWords(null)).toBe("Price: not known (unpriced)");
    expect(priceWords({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, from: "pi" })).toBe("Price: input $3/M, output $15/M, cache read $0.3/M, cache write $3.75/M (built-in catalogue)");
    expect(priceWords({ input: 1.5, output: 6, cacheRead: 0.15, cacheWrite: 1.875, from: "earlier" })).toContain("(earlier pi catalogue)");
    expect(priceWords({ input: 2, output: 8, cacheRead: 0.2, cacheWrite: 2, from: "connection" })).toContain("(as its server reported)");
    expect(priceWords({ input: 0.5, output: 2, cacheRead: 0, cacheWrite: 0, from: "user" })).toContain("(yours)");

    const priced: ConnectionShown = {
      ...KEYED,
      limits: { "deepseek-v4-flash": { contextWindow: 64_000, cost: { input: 0.5, output: 2 } } },
      limitsInForce: { contextWindow: { tokens: 64_000, from: "user" }, maxTokens: { tokens: 8_192, from: "pi" }, pictures: null, audio: null, video: null, cost: { input: 0.5, output: 2, cacheRead: 0.05, cacheWrite: 0.625, from: "user" }, asked: ["pictures"] },
    };
    const { text } = view({ list: { ...LIST, connections: [priced] } });
    expect(text).toContain("Price: input $0.5/M, output $2/M, cache read $0.05/M, cache write $0.625/M (yours).");
    expect(text).not.toContain("$0.00");

    // Editing unrelated fields preserves existing user price override; changing price inputs updates it; clearing removes it.
    expect(priceFieldsFor(priced, "deepseek-v4-flash")).toEqual({ costInput: "0.5", costOutput: "2", costCacheRead: "", costCacheWrite: "" });
    expect(priceFieldsFor(priced, "other-model")).toEqual({ costInput: "", costOutput: "", costCacheRead: "", costCacheWrite: "" });

    const savedWithPrice = draftOf(new Map([["provider", "deepseek"], ["name", "Flash"], ["auth", "key"], ["model", "deepseek-v4-flash"], ["contextWindow", "64000"], ["costInput", "1.25"], ["costOutput", "5"], ["costCacheRead", "0.125"], ["costCacheWrite", "1.5"]]), priced);
    expect(savedWithPrice.connection.limits?.["deepseek-v4-flash"]?.cost).toEqual({ input: 1.25, output: 5, cacheRead: 0.125, cacheWrite: 1.5 });

    const cleared = draftOf(new Map([["provider", "deepseek"], ["name", "Flash"], ["auth", "key"], ["model", "deepseek-v4-flash"], ["contextWindow", "64000"], ["costInput", ""], ["costOutput", ""], ["costCacheRead", ""], ["costCacheWrite", ""]]), priced);
    expect(cleared.connection.limits?.["deepseek-v4-flash"]?.cost).toBeUndefined();
    expect(priceOverrideOf(new Map())).toBeUndefined();

    // Form shows price-override inputs and no picture-drawing controls (`4.107`).
    const formView = view({ action: { kind: "form", id: "c-flash" }, list: { ...LIST, connections: [priced] } });
    expect(elements(formView.tree).some((e) => e.type === "input" && e.props.name === "costInput")).toBe(true);
    expect(elements(formView.tree).some((e) => e.type === "button" && textOf(e.props.children) === "Clear price override")).toBe(true);
    expect(formView.text).not.toMatch(/draws?\s+pictures|picture\s+size/i);
  });
});

test("the reply format choices and test keep their distinct operations", () => {
  const actions: string[] = [];
  const page = view({ tags: { states: {}, onCheck: id => actions.push(id), onForm: (id, form) => actions.push(id + "/" + form) } });
  const panel = elements(page.tree).find(e => e.props["data-tag-check"] === KEYED.id);
  expect(textOf(panel?.props.children)).toContain("Reply Format: Streaming Tags vs. Two-Step");
  for (const label of ["Test Format", "Streaming Tags", "Two-Step"]) press(panel, label);
  expect(actions).toEqual(["c-flash", "c-flash/tags", "c-flash/two-step"]);
});
