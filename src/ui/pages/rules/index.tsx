// Rules (plan §5.4, §14): every rule of the chat's stack, in force or not as RPH's own list says and why, what each is for and where it is
// used (whom it is for, what triggers it, what it needs and the skills it puts) in words; several chosen and switched on or off together at
// the page's level; the examples marked as examples; what waits for the server's command line (a hook, a rule's command); the facts a
// trigger can use with their value for the chat open; and the log of what fired and what the agent did next. A rule is open by address
// (`rules/<name>`), the list beside it at desktop width and gone for it, with Back, on a phone; `rules/~facts` and `rules/~log` are the
// other two views.

import { useState } from "preact/hooks";
import type { SwitchEntry } from "../../../shared/api";
import { useApp } from "../../app";
import { Badge, Banner, Button, Empty, PageHeader, Section } from "../../../frontend/components";
import { replyOf } from "../../client";
import type { PageEntry } from "../../page-entry";
import { usePaged, useRead } from "../../reading";
import { useUiSetting } from "../../ui-settings";
import type { FactShown, RuleView } from "../../../shared/api";
import { counted, errorWords, LEVEL_WORDS } from "../../words";
import { filesCalls } from "../files/model";
import { Skeleton } from "../usage/presentation";
import { WaitingSection } from "../settings/waiting";
import { FiringLine } from "./firings";
import { ruleFileOf, whereWords } from "./header";
import { hookAddress, hookAt, HookOpen, HOOKS, HooksList, useHooks } from "./hooks";
import { RuleOpen, whyWords } from "./open";

export { whyWords } from "./open";

const FACTS = "~facts";
const LOG = "~log";

/** Rules in force first, then those not, each by name; an example last. */
export function sortedRules(rules: readonly RuleView[]): RuleView[] {
  const rank = (r: RuleView): number => (r.inForce ? 0 : r.why === "example" ? 2 : 1);
  return [...rules].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** Whether the rule's switch can move: one in force, or one switched off; an example or one held for another cause is not switched. */
export const switchable = (rule: RuleView): boolean => rule.inForce || rule.why === "off";

function RuleLine(props: { rule: RuleView; fields: ReadonlyMap<string, string> | null; open: boolean; chosen: boolean; onOpen(): void; onChoose(chosen: boolean): void }) {
  const { rule } = props;
  const why = whyWords(rule);
  const label = rule.title ?? rule.name;
  return (
    <li class="lre-listrow rpe-pick">
      <label class="lre-check" title={switchable(rule) ? `Choose ${label} to switch it with others` : "This rule is not switched"}>
        <input type="checkbox" checked={props.chosen} disabled={!switchable(rule)} aria-label={`Choose ${label}`} data-choose={rule.name} onChange={(event) => props.onChoose(event.currentTarget.checked)} />
      </label>
      <button type="button" class="lre-listrow-hit" onClick={props.onOpen} data-rule-line={rule.name} aria-current={props.open ? "page" : undefined}>
        <span class="lre-listrow-content">
          <span class="lre-listrow-text">
            <span class="lre-listrow-title">
              {label}
              {rule.title === undefined ? null : <span class="rpe-meta"> {rule.name}</span>}
            </span>
            <span class="lre-listrow-sub" data-for-what>
              {rule.description === "" ? "Its header says nothing of what it is for." : rule.description}
            </span>
            <span class="lre-listrow-sub" data-where>
              {whereWords(rule, props.fields)}
              {why === null ? "" : ` · ${why}`}
            </span>
          </span>
          <span class="lre-inline">
            <Badge>{LEVEL_WORDS[rule.level]}</Badge>
            <Badge tone={rule.inForce ? "pos" : "warn"}>{rule.inForce ? "in force" : rule.why === "example" ? "example" : "not in force"}</Badge>
            {rule.command?.state === "waiting" ? <Badge tone="warn" title="Its command waits for rpe allow on the server">command waiting</Badge> : null}
          </span>
        </span>
      </button>
    </li>
  );
}

/** The rules chosen in the list, switched on or off together at the page's level: the switch of each, one after the other. */
function ChosenBar(props: { chat: string | null; chosen: readonly RuleView[]; onSwitched(rules: RuleView[]): void; onClear(): void }) {
  const app = useApp();
  const { chat, chosen } = props;
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ tone: "info" | "neg"; title: string; words: string } | null>(null);
  const where = chat === null ? "for every chat" : "for this chat";
  const switchAll = (on: boolean): void => {
    if (busy) return;
    setBusy(true);
    setSaid(null);
    void (async () => {
      const done: RuleView[] = [];
      let refused: string | null = null;
      for (const rule of chosen) {
        try {
          const answer = await app.client.call("POST /api/v1/rules/:name/switch", { name: rule.name }, { body: { on, level: chat === null ? "global" : "chat", ...(chat === null ? {} : { chat }) } }).then(replyOf);
          done.push(answer.rule);
        } catch (error) {
          refused = `${rule.name}: ${errorWords(error)}`;
          break;
        }
      }
      setBusy(false);
      const names = done.map((r) => r.name).join(", ");
      const still = done.filter((r) => r.inForce !== on).map((r) => `${r.name} (${whyWords(r) ?? "in force"})`);
      if (refused !== null) setSaid({ tone: "neg", title: "Not all were switched", words: `${done.length === 0 ? "None was switched." : `Switched ${on ? "on" : "off"} ${where}: ${names}.`} Refused: ${refused}` });
      else setSaid({ tone: "info", title: "Done", words: `Switched ${on ? "on" : "off"} ${where}: ${names}.${still.length === 0 ? "" : ` Still ${on ? "not in force" : "in force"}: ${still.join(", ")}.`}` });
      props.onSwitched(done);
    })();
  };
  if (chosen.length === 0 && said === null) return null;
  return (
    <div class="lre-stack" data-chosen={chosen.length}>
      {said === null ? null : (
        <Banner tone={said.tone} icon={said.tone === "neg" ? "alert" : "check"} title={said.title}>
          <span data-said>{said.words}</span>
        </Banner>
      )}
      {chosen.length === 0 ? null : (
        <div class="lre-inline rpe-wrap">
          <span class="rpe-line">{counted(chosen.length, "rule")} chosen:</span>
          <Button size="sm" busy={busy} onClick={() => switchAll(false)}>
            {`Switch them off ${where}`}
          </Button>
          <Button size="sm" busy={busy} onClick={() => switchAll(true)}>
            {`Switch them on ${where}`}
          </Button>
          <Button size="sm" variant="ghost" onClick={props.onClear}>
            Choose none
          </Button>
        </div>
      )}
    </div>
  );
}

function FactsView(props: { facts: readonly FactShown[] | null; problem: string | null; chat: string | null; onRule(name: string): void }) {
  return (
    <Section id="facts" title="Facts a trigger can use">
      <p class="rpe-meta">A rule's `fact:` names one of these and a test of it, such as <code>todo.open &gt; 0</code>. {props.chat === null ? "Open a chat to see each one's value now." : "Each shows its value for this chat now."}</p>
      {props.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The facts could not be read">
          <span>{props.problem}</span>
        </Banner>
      )}
      <ul class="rpe-plain lre-stack" data-facts>
        {(props.facts ?? []).map((f) => (
          <li key={f.name} class="rpe-entry lre-stack" data-fact={f.name}>
            <p class="rpe-line">
              <code>{f.name}</code> <Badge>{f.from === "rph" ? "RPH's own" : "the host's"}</Badge>
              {f.clash === true ? <Badge tone="warn" title="A host fact named like one of RPH's own: rules read RPH's">clash</Badge> : null}
            </p>
            <p class="rpe-line">{f.counts}</p>
            {f.by === undefined ? null : <p class="rpe-meta">Groups: {f.by.join(", ")}</p>}
            {f.fields === undefined ? null : <p class="rpe-meta">Fields: {f.fields.join(", ")}</p>}
            {f.value === null ? null : (
              <p class="rpe-meta" data-value>
                Now: {f.value.count}
                {f.value.by === undefined ? "" : ` (${Object.entries(f.value.by).map(([g, n]) => `${g} ${n}`).join(", ")})`}
                {f.value.names === undefined || f.value.names.length === 0 ? "" : `: ${f.value.names.join(", ")}`}
              </p>
            )}
            {f.rules.length === 0 ? null : (
              <p class="rpe-meta">
                Named by:{" "}
                {f.rules.map((r) => (
                  <Button key={r} size="sm" variant="ghost" onClick={() => props.onRule(r)}>
                    {r}
                  </Button>
                ))}
              </p>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

function LogPart(props: { chat: string; rule: string | null; onRule(rule: string): void; onTurn(turn: string): void }) {
  const app = useApp();
  const { chat } = props;
  const perPage = useUiSetting("rowsAtOnce");
  const list = usePaged(
    (cursor) => app.client.call("GET /api/v1/chats/:chat/rules/firings", { chat }, { query: { ...(props.rule === null ? {} : { rule: props.rule }), limit: perPage, ...(cursor === undefined ? {} : { cursor }) } }),
    [chat, props.rule],
  );
  return (
    <Section id="log" title={props.rule === null ? "What fired" : `What ${props.rule} fired`}>
      {list.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The log could not be read">
          <span>{list.problem}</span>
        </Banner>
      )}
      {list.loading && !list.items.length ? <Skeleton label="Loading rule activity" /> : list.items.length === 0 && !list.loading && list.problem === null ? (
        <p class="lre-muted rpe-line" data-log-none>No rule has fired{props.rule === null ? "" : ` for ${props.rule}`} yet.</p>
      ) : (
        <ul class="rpe-plain lre-stack" data-log>
          {list.items.map((f) => (
            <FiringLine key={f.id} firing={f.firing} placed={f} onRule={props.onRule} onTurn={props.onTurn} />
          ))}
        </ul>
      )}
      {list.more ? (
        <Button busy={list.loading} onClick={list.older}>
          Older firings
        </Button>
      ) : null}
    </Section>
  );
}

export function RulesPage(props: { chat: string | null; at: readonly string[] | undefined }) {
  const app = useApp();
  const { chat } = props;
  const [changed, setChanged] = useState(0);
  const rules = useRead(() => app.client.call("GET /api/v1/rules", {}, { query: chat === null ? {} : { chat } }), [chat, changed]);
  const switches = useRead(() => app.client.call("GET /api/v1/switches", {}).then((got) => got.switches), [changed]);
  const view = props.at?.[0] ?? null;
  const facts = useRead(view === FACTS ? () => app.client.call("GET /api/v1/rules/facts", {}, { query: chat === null ? {} : { chat } }) : null, [chat, view === FACTS]);
  const go = (at: string[]): void => app.go({ page: "rules", chat, at });
  const [switched, setSwitched] = useState<ReadonlyMap<string, RuleView>>(new Map());
  const list = sortedRules((rules.value?.rules ?? []).map((r) => switched.get(r.name) ?? r));
  const piece = useUiSetting("filePieceBytes");
  // Each rule's header, read from its file, for where it is used: what triggers it and what it needs, which RPH's list does not carry.
  const heads = useRead(
    rules.value === null
      ? null
      : () => {
          const files = filesCalls(app.client, chat);
          return Promise.all((rules.value?.rules ?? []).map((r) => files.read(r.path, 0, piece).then((got): [string, ReadonlyMap<string, string>] => [r.path, ruleFileOf(got.text).fields], () => null))).then((read) => new Map(read.filter((r) => r !== null)));
        },
    [rules.value, piece],
  );
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const choose = (name: string, on: boolean): void =>
    setChosen((held) => {
      const next = new Set(held);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
  const open = view === null || view === FACTS || view === LOG || view === HOOKS ? null : (list.find((r) => r.name === view) ?? null);
  const hooks = useHooks(chat, changed);
  const openHook = view === HOOKS ? hookAt(hooks.value?.rows ?? [], props.at ?? []) : null;
  const waiting = (switches.value ?? []).filter((s: SwitchEntry) => s.kind === "hook" || s.kind === "rule-command");
  const reload = (rule: RuleView | null): void => {
    if (rule !== null) setSwitched((held) => new Map(held).set(rule.name, rule));
    setChanged((n) => n + 1);
  };
  const switchedMany = (rules: RuleView[]): void => {
    setSwitched((held) => new Map([...held, ...rules.map((r): [string, RuleView] => [r.name, r])]));
    setChosen(new Set());
    setChanged((n) => n + 1);
  };
  const detail = view !== null;
  return (
    <div class="lre-stack rpe-page" data-page="rules">
      <PageHeader
        title="Rules"
        subtitle={`${chat === null ? "The rules every new chat takes: the shipped level and yours." : "Every rule and hook of this chat, and whether it holds."} Each says what it is for and where it is used; tick several to switch them together.`}
        {...(detail ? { onBack: () => go([]), backLabel: "all rules" } : {})}
        actions={
          <div class="lre-inline">
            <Button size="sm" variant="ghost" current={view === FACTS} onClick={() => go([FACTS])}>
              Facts
            </Button>
            {chat === null ? null : (
              <Button size="sm" variant="ghost" current={view === LOG} onClick={() => go([LOG])}>
                What fired
              </Button>
            )}
          </div>
        }
      />
      {view === FACTS ? (
        <FactsView facts={facts.value?.facts ?? null} problem={facts.problem} chat={chat} onRule={(name) => go([name])} />
      ) : view === LOG && chat !== null ? (
        <LogPart chat={chat} rule={props.at?.[1] ?? null} onRule={(rule) => go([LOG, rule])} onTurn={(turn) => app.go({ page: "turns", chat, at: [turn] })} />
      ) : (
        <div class="rpe-files-split" data-open={open === null && view !== HOOKS ? "no" : "yes"}>
          <div class="rpe-files-browser lre-stack">
            {rules.problem === null ? null : (
              <Banner tone="neg" icon="alert" title="The rules could not be read">
                <span>{rules.problem}</span>
              </Banner>
            )}
            <ChosenBar chat={chat} chosen={list.filter((r) => chosen.has(r.name) && switchable(r))} onSwitched={switchedMany} onClear={() => setChosen(new Set())} />
            {rules.value === null ? (rules.loading ? <Skeleton label="Loading rules" /> : null) : !list.length ? (
              <Empty icon="scroll" title="No rules yet">
                <span>Add a rule in Files to see it here.</span>
              </Empty>
            ) : (
              <>
                <ul class="lre-list" data-rules>
                  {list.map((r) => (
                    <RuleLine key={`${r.level}:${r.path}`} rule={r} fields={heads.value?.get(r.path) ?? null} open={open?.name === r.name} chosen={chosen.has(r.name)} onOpen={() => go([r.name])} onChoose={(on) => choose(r.name, on)} />
                  ))}
                </ul>
                <p class="rpe-meta">{list.filter((r) => r.inForce).length} of {counted(list.length, "rule")} in force.</p>
              </>
            )}
            <HooksList rows={hooks.value?.rows ?? []} broken={hooks.value?.broken ?? []} loading={hooks.loading} problem={hooks.problem} stopped={hooks.value?.stopped ?? false} open={openHook} onOpen={(row) => go(hookAddress(row))} />
            {switches.loading && !switches.value ? <Skeleton label="Loading permissions" /> : <WaitingSection switches={waiting} problem={switches.problem} />}
          </div>
          {view === null ? null : view === HOOKS ? (
            <div class="lre-stack rpe-open-session">
              {openHook === null ? (
                hooks.loading ? <Skeleton label="Loading hook" /> : <p class="lre-muted rpe-line">No matching hook found.</p>
              ) : (
                <HookOpen key={`${openHook.file.path}:${openHook.hook.name}`} chat={chat} row={openHook} onChanged={() => setChanged((n) => n + 1)} onFile={(path) => app.go({ page: "files", chat, at: [path] })} />
              )}
            </div>
          ) : (
            <div class="lre-stack rpe-open-session">
              {open === null ? (
                rules.loading ? <Skeleton label="Loading rule" /> : <p class="lre-muted rpe-line">No matching rule found.</p>
              ) : (
                <RuleOpen
                  key={`${open.level}:${open.path}`}
                  chat={chat}
                  rule={open}
                  onChanged={reload}
                  onAgent={(definition) => app.go({ page: "agents", chat, at: [definition] })}
                  onTurn={(turn) => (chat === null ? undefined : app.go({ page: "turns", chat, at: [turn] }))}
                  onFile={(path) => app.go({ page: "files", chat, at: [path] })}
                />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export const entry: PageEntry = { id: "rules", title: "Rules", icon: "scroll", shells: ["web", "drawer"], needsChat: false, withChat: true, often: false, order: 58, render: (route) => <RulesPage chat={route.chat ?? null} at={route.at} /> };
