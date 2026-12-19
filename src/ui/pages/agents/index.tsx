// Agents (plan §14, App. C, §2.1 point 5; Q5; build 2's 2.11): every definition in force for the chat open (or, with none open, as a new
// chat takes them) as a table grouped by tier and by the agent's lane: what each is handed before it does anything, in tokens; which
// connection, model and effort each will really run with and where each comes from, its level, whether it is off and whether an update
// waits; rows chosen and changed together in one press, a tier's or a lane's rows chosen by its heading, and profiles that set many agents
// at once. One open by address (`agents/<name>`), the table beside it at desktop width and gone for it, with Back, on a phone: its effort
// and limits as settings, what it is handed part by part, what it is given, and its whole form, saved as his own file at a level. Skills
// (`agents/~skills`): how each skill stands before each agent, changed in place or for a row, a column or the agents chosen at once.

import type { AgentShown as ListedDefinition } from "../../../shared/api";
import type { CarryReportReply, FileUpdate, WholeFileSplitPreview } from "../../../shared/api";
import { useState } from "preact/hooks";
import { useApp } from "../../app";
import { Banner, Button, Empty, PageHeader, Section } from "../../../frontend/components";
import type { PageEntry } from "../../page-entry";
import { useRead } from "../../reading";
import { useSelect } from "../../store";
import { inViewOf, UPDATES_VIEW, updatesWatch } from "../../updates";
import { Skeleton } from "../usage/presentation";
import { counted, errorWords } from "../../words";
import { WholeFileSplitItem } from "../files/updates";
import { useSettings } from "../settings";
import { AgentOpen } from "./open";
import type { LevelWrites } from "./profiles";
import { ProfilesSection } from "./profiles-view";
import { AgentSkills } from "./skills";
import { AgentsTable, wholeFileRestrictionWords } from "./table";

/** The address of the Skills view: no definition is named so (a name of the tree never begins with `~`). */
const SKILLS = "~skills";

export { toolStanding } from "./handed";

/** The definitions in force first, those switched off after, each by name. */
export function sortedAgents(agents: readonly ListedDefinition[]): ListedDefinition[] {
  return [...agents].sort((a, b) => Number(a.off) - Number(b.off) || a.name.localeCompare(b.name));
}

/** A path in a view with its level's mount taken off: the name a file has at whichever level it stands, as a chat's copy and the shipped file share it. */
function belowLevel(path: string): string {
  return path.replace(/^@(shipped|global|character)\//, "");
}

/** The chats each name below its level has a copy waiting in, by the words that name each chat (its folder, or every chat of its character). */
function chatsWaiting(files: readonly FileUpdate[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const f of files) {
    const where = f.level === "character" ? `every chat of ${f.character ?? "a character"}` : (f.folder ?? f.chat ?? "a chat");
    const name = belowLevel(f.path);
    const named = out.get(name) ?? [];
    if (!named.includes(where)) named.push(where);
    out.set(name, named);
  }
  return out;
}

/** Formats a carry comparison value for display in the report. */
function carryValueWords(value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

/** Formats a single row for "What each agent will run on" before the first turn after an update (`4.01-tasks.md` §5.5 line 645). */
export function beforeFirstTurnRow(agent: ListedDefinition): string {
  const run = agent.runsOn;
  const conn = run.connection?.name ?? "your default connection";
  const model = run.model ?? "none named";
  const effort = run.effort ?? "provider default";
  const userSource = [run.from.connection, run.from.model, run.from.effort].find((s) => (s.by === "key" && !s.ours) || s.by === "profile" || s.by === "connection-setting" || s.by === "setting");
  let where = "your default connection";
  if (userSource !== undefined) {
    if (userSource.by === "key") where = `${userSource.source.path}, ${userSource.source.level}`;
    else if (userSource.by === "profile") where = `the profile ${userSource.profile}`;
    else if (userSource.by === "connection-setting") where = "the effort set for its connection";
    else if (userSource.by === "setting") where = "its own setting";
  }
  return `${agent.name}: ${conn}, ${model}, effort ${effort}; from ${where}`;
}

/** Rows for every definition of the company (`tier !== "none"`) before the first turn after an update (§5.5 line 645). */
export function beforeFirstTurnRows(agents: readonly ListedDefinition[]): { agent: string; line: string }[] {
  return sortedAgents(agents)
    .filter((a) => a.tier !== "none" && !a.off)
    .map((a) => ({ agent: a.name, line: beforeFirstTurnRow(a) }));
}

export function BeforeFirstTurnSummary(props: { agents: readonly ListedDefinition[] }) {
  const rows = beforeFirstTurnRows(props.agents);
  if (rows.length === 0) return null;
  return (
    <Section id="first-turn-runs-on" title="What each agent will run on">
      <ul class="rpe-plain lre-stack" data-first-turn-summary>
        {rows.map((r) => (
          <li key={r.agent} class="rpe-line" data-first-turn-row={r.agent}>
            {r.line}
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function AgentsPage(props: { chat: string | null; at: readonly string[] | undefined }) {
  const app = useApp();
  const { chat } = props;
  const [changed, setChanged] = useState(0);
  const [settingsWritten, setSettingsWritten] = useState(0);
  // A setting written changes what an agent runs with (its effort): the list is read again. A file written may add a definition: the settings are read again.
  const agents = useRead(() => app.client.call("GET /api/v1/agents", {}, { query: chat === null ? {} : { chat } }), [chat, changed, settingsWritten]);
  const carryReport = useRead(() => app.client.call("GET /api/v1/agents/carry-report", {}, { query: chat === null ? {} : { chat } }), [chat, changed]);
  const splitsRead = useRead(() => app.client.call("GET /api/v1/files-splits", {}, { query: chat === null ? {} : { chat } }).catch(() => ({ splits: [] as WholeFileSplitPreview[] })), [chat, changed]);
  const [splitBusy, setSplitBusy] = useState(false);
  const [splitProblem, setSplitProblem] = useState<string | undefined>(undefined);
  const splitsByPath = new Map((splitsRead.value?.splits ?? []).map((s) => [s.path, s]));
  const settings = useSettings(chat, () => setSettingsWritten((n) => n + 1), changed);
  const connections = useRead(() => app.client.call("GET /api/v1/connections", {}), []);
  const name = props.at?.[0] ?? null;
  const skillsOpen = name === SKILLS;
  // The grid is read while it is shown, and again after each setting written or file saved.
  const skills = useRead(skillsOpen ? () => app.client.call("GET /api/v1/agents/skills", {}, { query: chat === null ? {} : { chat } }) : null, [chat, skillsOpen, changed, settingsWritten]);
  // What each agent is handed, for the table's column, read while the table is shown and again after each write (a setting may change what it is handed).
  const handed = useRead(skillsOpen ? null : () => app.client.call("GET /api/v1/agents/handed", {}, { query: chat === null ? {} : { chat } }), [chat, skillsOpen, changed, settingsWritten]);
  const handedRows = handed.value === null ? null : { most: handed.value.most, rows: new Map(handed.value.agents.map((a) => [a.agent, a])) };
  const list = sortedAgents(agents.value?.agents ?? []);
  const open = name === null || skillsOpen ? null : (list.find((a) => a.name === name) ?? null);
  const go = (to: string | null): void => app.go({ page: "agents", chat, at: to === null ? [] : [to] });
  // His own definitions that an update changed the shipped one under (D58), as every page shares them: marked here, and taken on the Files page's list.
  // With no chat open, every definition with a copy waiting in any chat is marked too, naming the chats; the copy itself is a chat's.
  const watch = updatesWatch(app.client);
  const waits = useSelect(watch.held, (reply) => reply);
  const unsettled = (waits?.files ?? []).filter((f) => f.settled === null);
  const waiting = new Set(unsettled.filter((f) => inViewOf(f, chat)).map((f) => f.path));
  const elsewhere = chat === null ? chatsWaiting(unsettled.filter((f) => !inViewOf(f, null))) : new Map<string, string[]>();
  const waitsWords = (path: string): string | null => {
    if (waiting.has(path)) return "an update waits";
    const chats = elsewhere.get(belowLevel(path));
    return chats === undefined ? null : `an update waits in ${chats.join(", ")}`;
  };
  // One press of the table or of a profile: each level's writes in one write of its file, in order; then the agents as they now stand,
  // which the table says what changed by, and every read of the page again.
  const writeMany = async (writes: readonly LevelWrites[]): Promise<readonly ListedDefinition[]> => {
    try {
      for (const at of writes) await app.client.call("PUT /api/v1/settings/many", {}, { body: { level: at.level, chat, writes: at.writes } });
      return sortedAgents((await app.client.call("GET /api/v1/agents", {}, { query: chat === null ? {} : { chat } })).agents);
    } finally {
      setChanged((n) => n + 1);
    }
  };
  const reading = settings.shown.reply?.settings ?? [];
  return (
    <div class="lre-stack rpe-page" data-page="agents">
      <PageHeader
        title="Agents"
        subtitle={chat === null ? "The definitions every new chat takes: the shipped level and yours." : "Each definition as it will run in this chat, and changed here."}
        {...(name === null ? {} : { onBack: () => go(null), backLabel: "all agents" })}
        actions={
          <Button size="sm" variant="ghost" icon="book" current={skillsOpen} onClick={() => go(skillsOpen ? null : SKILLS)}>
            Skills
          </Button>
        }
      />
      {agents.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The agents could not be read">
          <span>{agents.problem}</span>
        </Banner>
      )}
      {carryReport.value?.chat === chat && carryReport.value.diffs.length ? <CarryReport report={carryReport.value} /> : null}
      {skillsOpen ? (
        <AgentSkills
          chat={chat}
          reply={skills.value}
          problem={skills.problem}
          loading={skills.loading}
          settings={settings.shown.reply?.settings ?? []}
          busy={settings.shown.busy}
          refusal={settings.shown.refusal}
          narrow={app.shell === "drawer"}
          {...settings.actions}
          onWriteMany={(level, writes) => writeMany([{ level, writes }])}
          onLayBeforeCast={async (level, skill) => {
            if (level === "shipped") return;
            try {
              await app.client.call("POST /api/v1/agents/skills/lay", {}, { body: { chat, level, skill } });
            } finally {
              setChanged((n) => n + 1);
            }
          }}
          onRule={(rule) => app.go({ page: "rules", chat, at: rule === null ? [] : [rule] })}
        />
      ) : (
        <div class="rpe-files-split" data-open={open === null ? "no" : "yes"}>
          <div class="rpe-files-browser lre-stack">
            {agents.value === null ? (agents.problem ? null : <Skeleton label="Loading agents" />) : list.length === 0 ? (
              <Empty icon="user" title="No definition">
                <span>No agent definition is in force.</span>
              </Empty>
            ) : (
              <>
                {agents.value?.beforeFirstTurnAfterUpdate === true ? <BeforeFirstTurnSummary agents={list} /> : null}
                {handed.problem === null ? null : <p class="rpe-meta">{`What each agent is handed could not be counted: ${handed.problem}`}</p>}
                <AgentsTable client={app.client} chat={chat} agents={list} settings={reading} connections={connections.value?.connections ?? []} open={open?.name ?? null} waits={waitsWords} splitsByPath={splitsByPath} handed={handedRows} onOpen={(a) => go(open?.name === a ? null : a)} onWrite={writeMany} />
                <ProfilesSection
                  client={app.client}
                  chat={chat}
                  agents={list}
                  settings={reading}
                  connections={connections.value?.connections ?? []}
                  onWrite={writeMany}
                  onProfile={async (profile, to) => {
                    try {
                      return await app.client.call("PUT /api/v1/settings/profile", {}, { body: { profile, to } });
                    } finally {
                      setChanged((n) => n + 1);
                    }
                  }}
                  naming={async (profile) => (await app.client.call("GET /api/v1/settings/profile/naming", {}, { query: { profile } })).levels}
                />
              </>
            )}
          </div>
          {name === null ? null : (
            <div class="lre-stack rpe-open-session">
              {open === null ? (
                <p class="lre-muted rpe-line">{agents.loading ? "Reading the definitions…" : "No definition of that name is in force."}</p>
              ) : (
                <>
                  {open !== null && splitsByPath.has(open.path) ? (() => {
                    const wholeSplit = splitsByPath.get(open.path)!;
                    const restriction = wholeFileRestrictionWords(wholeSplit);
                    return (
                      <div class="lre-stack" data-agent-whole-file={open.name}>
                        {restriction === null ? null : (
                          <Banner tone="warn" icon="alert" title="A definition from an earlier build">
                            <span>{restriction}</span>
                          </Banner>
                        )}
                        <ul class="lre-stack rpe-plain">
                          <WholeFileSplitItem
                            split={wholeSplit}
                            chat={chat}
                            busy={splitBusy}
                            refused={splitProblem}
                            onSplit={(carry) => {
                              setSplitBusy(true);
                              setSplitProblem(undefined);
                              app.client
                                .call("POST /api/v1/files-split", {}, {
                                  body: {
                                    ...(wholeSplit.chat === null ? {} : { chat: wholeSplit.chat }),
                                    path: wholeSplit.path,
                                    level: wholeSplit.level,
                                    expect: wholeSplit.hash,
                                    ...(carry.length === 0 ? {} : { carry: [...carry] }),
                                  },
                                })
                                .then(
                                  () => {
                                    setSplitBusy(false);
                                    setChanged((n) => n + 1);
                                    watch.read().catch(() => undefined);
                                  },
                                  (error: unknown) => {
                                    setSplitBusy(false);
                                    setSplitProblem(errorWords(error));
                                  },
                                );
                            }}
                          />
                        </ul>
                      </div>
                    );
                  })() : null}
                  {waiting.has(open.path) ? (
                    <Banner tone="warn" icon="alert" title={`An update changed the shipped ${open.name} under your own`} actions={<Button onClick={() => app.go({ page: "files", chat, at: [UPDATES_VIEW] })}>See what it brought</Button>}>
                      <span data-update-waits={open.name}>Your definition stands as you left it, so what the update brought does not reach this agent until you take it.</span>
                    </Banner>
                  ) : elsewhere.has(belowLevel(open.path)) ? (
                    <Banner tone="warn" icon="alert" title={`An update changed the shipped ${open.name} under a chat's own`} actions={<Button onClick={() => app.go({ page: "files", chat, at: [UPDATES_VIEW] })}>See what it brought</Button>}>
                      <span data-update-waits={open.name}>{`The copy of ${open.name} in ${(elsewhere.get(belowLevel(open.path)) ?? []).join(", ")} stands as it was left, so what the update brought does not reach this agent there until it is taken.`}</span>
                    </Banner>
                  ) : null}
                  <AgentOpen
                    key={`${open.level}:${open.path}`}
                    chat={chat}
                    agent={open}
                    agents={list}
                    connections={connections.value?.connections ?? []}
                    changed={changed + settingsWritten}
                    settings={settings.shown}
                    {...settings.actions}
                    onChanged={() => {
                      setChanged((n) => n + 1);
                      // A definition saved or reset here may be one an update waited for: the notice above every page follows.
                      watch.read().catch(() => undefined);
                    }}
                    onConnection={(id) => app.go({ page: "connections", chat, at: [id] })}
                    onFile={(path) => app.go({ page: "files", chat, at: [path] })}
                  />
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export const entry: PageEntry = { id: "agents", title: "Agents", icon: "users", shells: ["web", "drawer"], needsChat: false, withChat: true, often: false, order: 57, render: (route) => <AgentsPage chat={route.chat ?? null} at={route.at} /> };

// Dismiss only this update in this tab. A new report must still be visible.
export function CarryReport({ report }: { report: CarryReportReply }) {
  const { chat, diffs } = report;
  const id = JSON.stringify(["rpe.carry", chat, diffs[0]?.at, diffs[0]?.id, diffs.length]);
  const [dismissed, setDismissed] = useState<string>();
  const [expanded, setExpanded] = useState<string>();
  try {
    if (sessionStorage.getItem(id)) return null;
  } catch { /* Storage can be unavailable inside the drawer. */ }
  if (!diffs.length || dismissed === id) return null;
  const open = expanded === id;
  return (
    <div data-carry-report class="lre-stack">
      <div class="lre-inline" style={{ borderRadius: "1rem", background: "var(--lre-accent-soft)", width: "fit-content", maxWidth: "100%" }}>
        <button type="button" class="lre-btn ghost small" style={{ fontSize: "var(--lre-fs-sm)", paddingInline: "0.5rem" }} aria-expanded={open} onClick={() => setExpanded(open ? undefined : id)}>
          {`Update carry report: ${counted(diffs.length, "item")} · ${open ? "Hide details" : "View details"}`}
        </button>
        <button type="button" class="lre-btn ghost small" aria-label="Dismiss update carry report for this session" onClick={() => {
          setDismissed(id);
          try { sessionStorage.setItem(id, "1"); } catch { /* Keep the in-memory dismissal. */ }
        }}>×</button>
      </div>
      {open ? (
        <ul class="rpe-plain lre-stack" style={{ maxHeight: "40vh", overflow: "auto", overflowWrap: "anywhere" }}>
          {diffs.map((d) => (
            <li key={d.id} class="rpe-line">
              {`${d.agent}, ${d.scenario}: ${d.key} was ${carryValueWords(d.before)} and is now ${carryValueWords(d.now)}.`}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
