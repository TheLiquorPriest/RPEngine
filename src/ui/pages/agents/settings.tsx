// An agent's connection, model, effort and limits, and its sampling, as settings (plan §2.1 point 5, §14 Agents; Q5): each setting set
// per agent, for the definition open, with the control that fits it (a connection chosen among his), written for every chat or for this
// chat alone; what its definition's header says beside it, which holds where no level and no profile sets one; and the way back to it.
// A value set at any level stands over the profile in force and the header. The same settings are side by side for every agent on the
// Settings page, a row for each, and the connection, model and effort of many agents are set at once from the Agents page's table.

import type { AgentShown as ListedDefinition } from "../../../shared/api";
import { useContext, useState } from "preact/hooks";
import { Banner, Section } from "../../../frontend/components";
import type { DefinitionLimitsView, SettingView } from "../../../shared/api";
import { AppContext } from "../../app";
import type { ModelPickerClient } from "../../model-picker";
import type { SettingsShown } from "../settings";
import { LevelBar } from "../settings/levelbar";
import { type ChangeLevel, numberWords } from "../settings/model";
import { type RowActions, SettingRow } from "../settings/row";

/**
 * Each limit set per agent, by the last part of its key, as the definition's header names it: the key names its unit
 * (`agents.<definition>.limits.seconds`), the header the thing (`limits: { time }`), both in seconds.
 */
const HEADER_LIMITS: Readonly<Record<string, keyof DefinitionLimitsView>> = {
  calls: "calls",
  tokensIn: "tokensIn",
  tokensOut: "tokensOut",
  seconds: "time",
  callTokensIn: "callTokensIn",
  callTokensOut: "callTokensOut",
  callSeconds: "callTime",
  toolRounds: "toolRounds",
  toolsPerAnswer: "toolsPerAnswer",
  toolsAtOnce: "toolsAtOnce",
  messages: "messages",
};

/** What the definition's header says of a setting set per agent, where it says anything: its effort, or one of its limits. */
function headerWords(agent: ListedDefinition, s: SettingView): string | undefined {
  const parts = s.pattern.split(".");
  const [first, second] = parts.slice(parts.indexOf("<definition>") + 1);
  if (first === "effort" && second === undefined) return `Its definition: ${agent.effort ?? "none, so its connection's own"}`;
  if (first === "connection" && second === undefined) return `Its definition: ${agent.model === undefined || agent.model === "default" ? "your default connection" : agent.model}`;
  const limit = first === "limits" && second !== undefined ? HEADER_LIMITS[second] : undefined;
  if (limit === undefined) return undefined;
  const set = agent.limits?.[limit];
  return `Its definition: ${set === undefined ? "no limit" : numberWords(set, s.unit)}`;
}

export interface AgentSettingsProps extends RowActions {
  client?: ModelPickerClient;
  chat: string | null;
  agent: ListedDefinition;
  shown: SettingsShown;
  /** His connections' names, which its connection is chosen among. */
  connections: readonly string[];
}

export function AgentSettings(props: AgentSettingsProps) {
  const app = useContext(AppContext);
  const pickerClient = props.client ?? app?.client;
  const { agent, shown } = props;
  // A change is for every chat until he chooses this chat alone.
  const [level, setLevel] = useState<ChangeLevel>("global");
  const mine = (shown.reply?.settings ?? []).filter((s) => s.setFor?.kind === "definition" && s.setFor.key === agent.name);
  const groups = [...new Set(mine.map((s) => s.group))];
  const connSetting = mine.find((s) => s.pattern.endsWith(".<definition>.connection"))?.value;
  const effectiveConnection =
    typeof connSetting === "string" && connSetting.trim() !== ""
      ? connSetting.trim()
      : (agent.runsOn.connection?.id ?? agent.runsOn.connection?.name ?? "default");
  return (
    <Section id="settings" title="Its settings">
      {props.chat === null ? <p class="rpe-meta">A change here is for every chat; open a chat to make one for it alone.</p> : <LevelBar level={level} onLevel={setLevel} />}
      {shown.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Its settings could not be read">
          <span>{shown.problem}</span>
        </Banner>
      )}
      {shown.reply === null && shown.loading ? <p class="lre-muted rpe-line">Reading its settings…</p> : null}
      {shown.reply !== null && mine.length === 0 ? <p class="lre-muted rpe-line">No setting is set per agent.</p> : null}
      {groups.map((group) => (
        <div key={group} class="rpe-set-group" data-group={group}>
          <h4 class="rpe-set-grouptitle">{group.replace(/, for each agent$/, "")}</h4>
          <ul class="rpe-plain rpe-set-rows">
            {mine
              .filter((s) => s.group === group)
              .map((s) => (
                <SettingRow
                  key={s.key}
                  setting={s}
                  level={level}
                  busy={shown.busy}
                  refusal={shown.refusal !== null && shown.refusal.key === s.key ? shown.refusal.words : null}
                  choices={s.pattern.endsWith(".<definition>.connection") ? ["default", ...props.connections] : null}
                  books={null}
                  client={pickerClient}
                  modelContext={s.key.endsWith(".model") ? { connection: effectiveConnection, of: "chat" } : null}
                  shipped={headerWords(agent, s)}
                  onWrite={props.onWrite}
                  onTakeAway={props.onTakeAway}
                />
              ))}
          </ul>
        </div>
      ))}
    </Section>
  );
}
