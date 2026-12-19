// One rule open (plan §5.4, §14 Rules): what it is for, and where it is used: whom it is for (chosen here, a box for each definition in force
// and one for every agent, and saved as his at the page's level with only the header's `agents:` line rewritten), what triggers it in words,
// what it needs and the skills it puts; its text edited and saved as his at a level, reset to the default or deleted, an example copied into
// force, its file opened on Files, switched on and off for this chat or every chat, its own firings, and the tester that runs it as its file
// stands against a past turn of the chat, writing nothing. Every refusal is shown in RPE's words.

import { wallTime as when, Skeleton } from "../usage/presentation";
import { useState } from "preact/hooks";
import type { RuleTest, TurnRow } from "../../../shared/api";
import { useApp } from "../../app";
import { Badge, Banner, Button, Section } from "../../../frontend/components";
import { replyOf } from "../../client";
import { useRead } from "../../reading";
import { useUiSetting } from "../../ui-settings";
import type { RuleView } from "../../../shared/api";
import { counted, errorWords, LEVEL_WORDS } from "../../words";
import { guidanceFolder } from "../files/kinds";
import { filesCalls, type WriteLevel, writeLevels } from "../files/model";
import { FiringLine } from "./firings";
import { forWords, namesOf, ruleFileOf, triggerWords, withAgents } from "./header";

const WHY_WORDS: Readonly<Record<NonNullable<RuleView["why"]>, string>> = {
  off: "switched off",
  needs: "a file it needs is not in force",
  example: "an example: nothing under examples/ is in force",
  broken: "its header or text does not parse",
  judge: "its question cannot be put",
};

const JUDGE_WORDS: Readonly<Record<NonNullable<RuleView["judge"]>, string>> = {
  part: "the judging model's part is missing or switched off",
  yes: "it names no yes: answer",
  connection: "the connection that judges is none of yours",
};

/** Why a rule is not in force, in words; null for one that is. */
export function whyWords(rule: RuleView): string | null {
  if (rule.inForce) return null;
  const why = rule.why === undefined ? "not in force" : WHY_WORDS[rule.why];
  return rule.why === "judge" && rule.judge !== undefined ? `${why}: ${JUDGE_WORDS[rule.judge]}` : why;
}

export interface RuleOpenProps {
  chat: string | null;
  rule: RuleView;
  onChanged(rule: RuleView | null): void;
  onAgent(definition: string): void;
  onTurn(turn: string): void;
  onFile(path: string): void;
}

function Tester(props: { chat: string; rule: RuleView; onTurn(turn: string): void }) {
  const app = useApp();
  const { chat, rule } = props;
  const perPage = useUiSetting("turnsAtATime");
  const turns = useRead(() => app.client.call("GET /api/v1/chats/:chat/turns", { chat }, { query: { limit: perPage } }).then((answer) => ("joined" in answer ? { turns: [] as TurnRow[], more: false } : answer)), [chat]);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RuleTest | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const run = (): void => {
    if (busy || picked === "") return;
    setBusy(true);
    setProblem(null);
    setResult(null);
    app.client.call("POST /api/v1/chats/:chat/rules/:name/test", { chat, name: rule.name }, { body: { turn: picked } }).then(
      (test) => {
        setBusy(false);
        setResult(test);
      },
      (error: unknown) => {
        setBusy(false);
        setProblem(errorWords(error));
      },
    );
  };
  return (
    <Section id="tester" title="Try it on a turn already played">
      <p class="rpe-meta">It runs as its file stands now, edits included, and writes nothing: nothing goes to the chat or to any turn's records.</p>
      <label class="lre-field">
        <span class="label">A turn of this chat</span>
        <select class="lre-input" value={picked} onChange={(e) => setPicked((e.currentTarget as HTMLSelectElement).value)}>
          <option value="">choose a turn</option>
          {(turns.value?.turns ?? []).map((t) => (
            <option key={t.id} value={t.id}>
              {when(t.timings.received)} · {t.kind}
              {t.onPath ? "" : " · off the path"}
            </option>
          ))}
        </select>
      </label>
      <div class="lre-inline">
        <Button busy={busy} disabled={picked === ""} onClick={run}>
          Run it on that turn
        </Button>
        {picked === "" ? null : (
          <Button size="sm" variant="ghost" onClick={() => props.onTurn(picked)}>
            Open that turn
          </Button>
        )}
      </div>
      {turns.problem === null ? null : <p class="rpe-line">{turns.problem}</p>}
      {problem === null ? null : (
        <Banner tone="neg" icon="alert" title="It could not be run">
          <span data-test-problem>{problem}</span>
        </Banner>
      )}
      {result === null ? null : (
        <div class="lre-stack" data-test-result>
          <p class="rpe-line">
            <Badge tone={result.fired ? "warn" : undefined}>{result.fired ? "would have fired" : "would not have fired"}</Badge> on that turn{result.fired ? `, ${counted(result.firings.length, "time")}` : ""}.
          </p>
          <ul class="rpe-plain lre-stack">
            {result.firings.map((f, i) => (
              <FiringLine key={i} firing={f} />
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}

/** Whom the rule is for, as the boxes hold it: every agent, or the definitions ticked. */
interface ForWhom {
  all: boolean;
  names: ReadonlySet<string>;
}

const forWhomOf = (agents: RuleView["agents"]): ForWhom => ({ all: agents === "all", names: new Set(agents === "all" ? [] : agents) });

/**
 * Whom the rule is for: the agents it names, each a way to the Agents page; a box for every agent and one for each definition in force (and
 * for any agent it names that no definition in force is), and the choice saved as his at the page's level, only its `agents:` line rewritten.
 */
function ForWhomPart(props: { chat: string | null; rule: RuleView; busy: boolean; canSave: boolean; onAgent(definition: string): void; onSave(agents: "all" | string[]): void }) {
  const app = useApp();
  const { chat, rule } = props;
  const definitions = useRead(() => app.client.call("GET /api/v1/agents", {}, { query: chat === null ? {} : { chat } }), [chat]);
  const [pick, setPick] = useState<ForWhom>(() => forWhomOf(rule.agents));
  const inForce = (definitions.value?.agents ?? []).filter((a) => !a.off);
  const named = rule.agents === "all" ? [] : rule.agents.filter((a) => !inForce.some((d) => d.name === a));
  const was = forWhomOf(rule.agents);
  const same = pick.all === was.all && (pick.all || (pick.names.size === was.names.size && [...pick.names].every((n) => was.names.has(n))));
  const tick = (name: string, on: boolean): void =>
    setPick((held) => {
      const names = new Set(held.names);
      if (on) names.add(name);
      else names.delete(name);
      return { ...held, names };
    });
  const box = (name: string, note: string | null) => (
    <label key={name} class="lre-inline" data-for-box={name}>
      <input type="checkbox" checked={pick.all || pick.names.has(name)} disabled={pick.all} onChange={(event) => tick(name, event.currentTarget.checked)} />
      <span>
        {name}
        {note === null ? null : <span class="rpe-meta"> {note}</span>}
      </span>
    </label>
  );
  return (
    <Section id="for" title="Whom it is for">
      <p class="rpe-line" data-for>
        {rule.agents === "all" || rule.agents.length === 0
          ? `It is ${forWords(rule.agents)}.`
          : [
              "It is for ",
              ...rule.agents.map((a) => (
                <Button key={a} size="sm" variant="ghost" onClick={() => props.onAgent(a)}>
                  {a}
                </Button>
              )),
            ]}
      </p>
      <div class="lre-stack" data-for-boxes>
        <label class="lre-inline" data-for-box="all">
          <input type="checkbox" checked={pick.all} onChange={(event) => setPick((held) => ({ ...held, all: event.currentTarget.checked }))} />
          <span>Every agent</span>
        </label>
        {definitions.problem === null ? null : <p class="rpe-line">The agents could not be read: {definitions.problem}</p>}
        {definitions.value === null && definitions.problem === null ? <Skeleton label="Loading agents" /> : null}
        {inForce.map((d) => box(d.name, null))}
        {named.map((a) => box(a, "(no definition of it is in force)"))}
      </div>
      <div class="lre-inline rpe-wrap">
        <Button size="sm" busy={props.busy} disabled={!props.canSave || same || (!pick.all && pick.names.size === 0)} onClick={() => props.onSave(pick.all ? "all" : [...pick.names].sort())}>
          {chat === null ? "Save whom it is for, for every chat" : "Save whom it is for, for this chat"}
        </Button>
        <span class="rpe-meta">{props.canSave ? "Saved as your own copy of the rule; only its agents: line changes." : "Its file is longer than a piece: change its agents: line on Files."}</span>
      </div>
    </Section>
  );
}

export function RuleOpen(props: RuleOpenProps) {
  const app = useApp();
  const { chat, rule } = props;
  const files = filesCalls(app.client, chat);
  const piece = useUiSetting("filePieceBytes");
  const file = useRead(() => files.read(rule.path, 0, piece), [rule.path, chat]);
  const header = file.value === null ? null : ruleFileOf(file.value.text);
  const [draft, setDraft] = useState<string | null>(null);
  const [level, setLevel] = useState<WriteLevel>(chat === null ? "global" : "chat");
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const levels = writeLevels(chat);
  const text = draft ?? file.value?.text ?? "";
  const whole = file.value !== null && file.value.more !== true;
  const isExample = rule.why === "example";
  const mine = rule.level !== "shipped";
  const replacesShipped = rule.replaces.some((r) => r.level === "shipped");
  const press = (what: string, go: () => Promise<void>): void => {
    if (busy !== null) return;
    setBusy(what);
    setProblem(null);
    go().then(
      () => setBusy(null),
      (error: unknown) => {
        setBusy(null);
        setProblem(errorWords(error));
      },
    );
  };
  const save = (): void =>
    press("save", async () => {
      await files.save(rule.path, level, text);
      setDraft(null);
      setSaid(`Saved as yours, ${level === "global" ? "for every chat" : level === "chat" ? "for this chat" : "for this character"}; the list now shows what is in force.`);
      file.again();
      props.onChanged(null);
    });
  const reset = (): void =>
    press("reset", async () => {
      await files.remove(rule.path);
      setAsking(false);
      setDraft(null);
      setSaid(replacesShipped ? "Your file is gone: the shipped rule is in force again." : "Your rule is deleted.");
      props.onChanged(null);
    });
  const copy = (to: string): void =>
    press("copy", async () => {
      const made = await files.copy(rule.path, to);
      setSaid(`Copied to ${made.path}; it is in force as a rule of yours.`);
      props.onChanged(null);
    });
  const switchTo = (on: boolean, at: "chat" | "global"): void =>
    press("switch", async () => {
      const answer = await app.client.call("POST /api/v1/rules/:name/switch", { name: rule.name }, { body: { on, level: at, ...(chat === null ? {} : { chat }) } }).then(replyOf);
      setSaid(`${rule.name} is ${answer.rule.inForce ? "in force" : "not in force"} now${answer.rule.inForce ? "" : whyWords(answer.rule) === null ? "" : `: ${whyWords(answer.rule)}`}.`);
      props.onChanged(answer.rule);
    });
  const saveFor = (agents: "all" | string[]): void =>
    press("for", async () => {
      if (file.value === null) return;
      const at = chat === null ? "global" : "chat";
      await files.save(rule.path, at, withAgents(file.value.text, agents));
      if (draft !== null) setDraft(withAgents(draft, agents));
      setSaid(`It is ${forWords(agents)} now, in your own copy ${at === "global" ? "for every chat" : "for this chat"}.`);
      file.again();
      props.onChanged(null);
    });
  const why = whyWords(rule);
  const needs = header === null ? [] : namesOf(header.fields.get("needs"));
  const skills = rule.skills ?? (header === null ? [] : namesOf(header.fields.get("skills")));
  return (
    <div class="lre-stack" data-rule={rule.name}>
      <p class="rpe-line">
        <Badge tone={rule.inForce ? "pos" : "warn"}>{rule.inForce ? "in force" : "not in force"}</Badge> <Badge>{LEVEL_WORDS[rule.level]}</Badge>
        {why === null ? "" : ` ${why}`}
      </p>
      <p class="rpe-line" data-for-what>
        {rule.description === "" ? "Its header says nothing of what it is for." : rule.description}
      </p>
      {header === null ? null : (
        <>
          <p class="rpe-line" data-trigger>{rule.trigger === undefined && header.fields.size === 0 ? "Its header does not say what triggers it." : triggerWords(header.fields)}</p>
          {needs.length === 0 ? null : <p class="rpe-meta" data-needs>It is in force only while these are: {needs.join(", ")}.</p>}
        </>
      )}
      {skills.length === 0 ? null : <p class="rpe-meta" data-skills>When it fires, it puts the whole text of {skills.length === 1 ? "the skill" : "the skills"} {skills.join(", ")} before its agents.</p>}
      {rule.command === undefined ? null : (
        <p class="rpe-meta" data-command>
          It asks a command, <code>{rule.command.runs}</code>, which {rule.command.state === "on" ? "may run" : "waits for the server's own command line: run rpe allow on the server"}. No page switches it on.
        </p>
      )}
      {rule.replaces.length === 0 ? null : <p class="rpe-meta">It replaces: {rule.replaces.map((r) => `${LEVEL_WORDS[r.level]} (${r.path})`).join("; ")}.</p>}
      {said === null ? null : (
        <Banner tone="info" icon="check" title="Done">
          <span data-said>{said}</span>
        </Banner>
      )}
      {problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Not done">
          <span data-problem>{problem}</span>
        </Banner>
      )}
      <div class="lre-inline rpe-wrap" data-switches>
        {rule.inForce || rule.why === "off" ? (
          <>
            {chat === null ? null : (
              <Button size="sm" busy={busy === "switch"} onClick={() => switchTo(!rule.inForce, "chat")}>
                {rule.inForce ? "Switch off for this chat" : "Switch on for this chat"}
              </Button>
            )}
            <Button size="sm" variant="ghost" busy={busy === "switch"} onClick={() => switchTo(!rule.inForce, "global")}>
              {rule.inForce ? "Switch off for every chat" : "Switch on for every chat"}
            </Button>
          </>
        ) : null}
        <Button size="sm" variant="ghost" onClick={() => props.onFile(rule.path)}>
          Open its file on Files
        </Button>
      </div>
      {isExample ? (
        <p class="rpe-line" data-for>
          Copied into force, it is {forWords(rule.agents)}.
        </p>
      ) : (
        <ForWhomPart chat={chat} rule={rule} busy={busy === "for"} canSave={whole} onAgent={props.onAgent} onSave={saveFor} />
      )}
      <Section id="text" title="Its text">
        {file.problem === null ? null : <p class="rpe-line">{file.problem}</p>}
        {file.value === null ? (
          file.problem === null ? <Skeleton label="Loading rule file" /> : null
        ) : whole ? (
          <>
            <textarea class="lre-input rpe-editor" value={text} spellcheck={false} onInput={(e) => setDraft((e.currentTarget as HTMLTextAreaElement).value)} aria-label="The rule's file" />
            <div class="lre-inline rpe-wrap">
              <label class="lre-field">
                <span class="label">Save it as yours at</span>
                <select class="lre-input" value={level} onChange={(e) => setLevel((e.currentTarget as HTMLSelectElement).value as WriteLevel)}>
                  {levels.map((l) => (
                    <option key={l} value={l}>
                      {l === "global" ? "every chat" : l === "chat" ? "this chat" : "this character"}
                    </option>
                  ))}
                </select>
              </label>
              <Button busy={busy === "save"} disabled={draft === null || draft === file.value.text} onClick={save}>
                Save as mine
              </Button>
            </div>
          </>
        ) : (
          <p class="rpe-line">This file is longer than a piece; edit it on Files.</p>
        )}
        <div class="lre-inline rpe-wrap">
          {isExample ? (
            <>
              <Button size="sm" busy={busy === "copy"} onClick={() => copy(`@global/${guidanceFolder("global", "rules")}/${rule.name}.md`)}>
                Copy it into force for every chat
              </Button>
              {chat === null ? null : (
                <Button size="sm" variant="ghost" busy={busy === "copy"} onClick={() => copy(`${guidanceFolder("chat", "rules")}/${rule.name}.md`)}>
                  Copy it into force for this chat
                </Button>
              )}
            </>
          ) : null}
          {mine && !isExample ? (
            asking ? (
              <Banner tone="warn" icon="alert" title={replacesShipped ? "Reset to the shipped rule?" : "Delete your rule?"}>
                <span>{replacesShipped ? "Your file goes, and the shipped rule is in force in its place." : "Your file goes, and nothing replaces it."}</span>
                <div class="lre-inline">
                  <Button variant="danger" busy={busy === "reset"} onClick={reset}>
                    Yes
                  </Button>
                  <Button variant="ghost" onClick={() => setAsking(false)}>
                    No
                  </Button>
                </div>
              </Banner>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setAsking(true)}>
                {replacesShipped ? "Reset to the shipped rule" : "Delete my rule"}
              </Button>
            )
          ) : null}
        </div>
      </Section>
      {chat === null ? null : <Tester chat={chat} rule={rule} onTurn={props.onTurn} />}
    </div>
  );
}
