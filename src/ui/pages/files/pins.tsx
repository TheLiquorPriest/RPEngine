// Pins (R-174): a file says which agents it is pinned for, and pins are made or taken away here, for several agents in one action: a pinned
// file is handed to that agent whole at the start of each of its runs. A pin is written in the `stack.pins` list of his own config, or of the
// chat's with one open, one agent after another; RPE refuses a path its view does not hold in its words.

import type { LayerLevel, TreeFileRow } from "../../../shared/api";
import { Badge, Banner, Button } from "../../../frontend/components";
import { listWords } from "../../../shared/words";
import { LEVEL_WORDS } from "../../words";
import type { FilesShown, PinsShown } from "./model";

type PinLevel = "global" | "chat";

export interface PinActions {
  onPin(path: string, level: PinLevel, agents: readonly string[], pinned: boolean): void;
  onPinning(next: FilesShown["pinning"]): void;
}

const pinLevelWords = (level: LayerLevel): string => LEVEL_WORDS[level].toLowerCase();

/** The names typed where the page knows no agent, separated by commas or spaces. */
const typedNames = (typed: string): string[] => [...new Set(typed.split(/[\s,]+/).filter((n) => n !== ""))];

/** The pin form: a box for each agent the page knows that the file is not pinned for yet (names typed where it knows none), and the level whose config holds the pins; one press pins it for every agent ticked. */
function PinForm(props: PinActions & { path: string; chat: string | null; agents: readonly string[] | null; taken: readonly string[]; busy: boolean; pinning: FilesShown["pinning"] }) {
  const { pinning } = props;
  const level: PinLevel = pinning.level ?? (props.chat === null ? "global" : "chat");
  const choices = (props.agents ?? []).filter((a) => !props.taken.includes(a));
  const chosen = !props.agents?.length ? typedNames(pinning.typed) : pinning.agents.filter((a) => choices.includes(a));
  const tick = (name: string, on: boolean): void => props.onPinning({ ...pinning, agents: on ? [...pinning.agents, name] : pinning.agents.filter((a) => a !== name) });
  return (
    <div class="lre-stack" data-pin-form>
      {!props.agents?.length ? (
        <label class="lre-field">
          <span role="status" class="rpe-meta">{props.agents === null ? "Loading agents…" : "No agent list available. You can enter a name below."}</span>
          <span class="label">Pin it for (names, separated by commas)</span>
          <input class="lre-input" type="text" value={pinning.typed} autoComplete="off" spellcheck={false} onInput={(event) => props.onPinning({ ...pinning, typed: (event.currentTarget as HTMLInputElement).value })} />
        </label>
      ) : choices.length === 0 ? (
        <p class="rpe-meta">It is pinned for every agent the page knows.</p>
      ) : (
        <div class="lre-field" role="group" aria-label="Pin it for" data-pin-choices>
          <span class="label">Pin it for</span>
          <div class="lre-stack">
            {choices.map((name) => (
              <label key={name} class="lre-inline" data-pin-choice={name}>
                <input type="checkbox" checked={chosen.includes(name)} onChange={(event) => tick(name, event.currentTarget.checked)} />
                <span>{name}</span>
              </label>
            ))}
          </div>
        </div>
      )}
      {props.chat === null ? null : (
        <label class="lre-field">
          <span class="label">In the config of</span>
          <select class="lre-input" onChange={(event) => props.onPinning({ ...pinning, level: (event.currentTarget as HTMLSelectElement).value === "global" ? "global" : "chat" })}>
            {(["global", "chat"] as const).map((l) => (
              <option key={l} value={l} selected={l === level}>
                {l === "global" ? "Yours, for every chat" : "This chat"}
              </option>
            ))}
          </select>
        </label>
      )}
      {props.agents !== null && props.agents.length > 0 && choices.length === 0 ? null : (
        <Button size="sm" busy={props.busy} disabled={chosen.length === 0} onClick={() => props.onPin(props.path, level, chosen, true)}>
          {chosen.length === 0 ? "Pin" : `Pin it for ${listWords(chosen)}`}
        </Button>
      )}
    </div>
  );
}

/** A file's pins: each agent it is pinned for, with the level of the config that holds it, and the way to take it away or add one. */
export function PinPanel(props: PinActions & { entry: TreeFileRow; chat: string | null; agents: readonly string[] | null; busy: boolean; pinning: FilesShown["pinning"] }) {
  const pins = props.entry.pinnedFor ?? [];
  return (
    <div class="lre-stack" data-pins>
      {pins.length === 0 && !props.agents?.length ? null : pins.length === 0 ? (
        <p class="rpe-meta">Pinned for no agent.</p>
      ) : (
        <ul class="rpe-plain lre-stack">
          {pins.map((pin) => (
            <li key={`${pin.level}:${pin.agent}`} class="lre-inline rpe-wrap" data-pinned-for={pin.agent}>
              <span class="rpe-line">{`Pinned for ${pin.agent}, in the config of ${pinLevelWords(pin.level)}`}</span>
              {pin.level === "global" || pin.level === "chat" ? (
                <Button size="sm" variant="ghost" busy={props.busy} onClick={() => props.onPin(props.entry.path, pin.level as PinLevel, [pin.agent], false)}>
                  Unpin
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <PinForm path={props.entry.path} chat={props.chat} agents={props.agents} taken={pins.map((p) => p.agent)} busy={props.busy} pinning={props.pinning} onPin={props.onPin} onPinning={props.onPinning} />
    </div>
  );
}

type PinRow = NonNullable<PinsShown["list"]>[number];

/** Whether a pin stands: its file is in the view and a definition names its agent (not told where the agents are not read: a pin at the global level with no chat). */
export function pinStanding(pin: PinRow): { words: string; tone: "pos" | "warn" } {
  if (!pin.fileFound) return { words: "its file is gone", tone: "warn" };
  if (pin.agentNamed === false) return { words: "no agent definition names it", tone: "warn" };
  return { words: pin.agentNamed === null ? "stands; its agent is not checked here" : "stands", tone: "pos" };
}

export interface PinsActions {
  onReadPins(): void;
  onOpen(path: string): void;
  onPin(path: string, level: PinLevel, agents: readonly string[], pinned: boolean): void;
}

/** The pins of every level, each with whether it stands: a pin of a file that is gone, or of an agent no definition names, is listed as such, never dropped. */
export function PinsSection(props: PinsActions & { pins: PinsShown | null; busy: boolean }) {
  const { pins } = props;
  return (
    <div class="lre-stack" data-pins-all>
      {pins === null ? <p class="lre-muted rpe-line">Reading the pins…</p> : null}
      {pins?.problem == null ? null : (
        <Banner tone="neg" icon="alert" title="The pins could not be read">
          <span>{pins.problem}</span>
        </Banner>
      )}
      {pins?.list == null ? null : pins.list.length === 0 ? (
        <p class="rpe-meta">No file is pinned for any agent.</p>
      ) : (
        <ul class="rpe-plain lre-stack">
          {pins.list.map((pin) => {
            const standing = pinStanding(pin);
            return (
              <li key={`${pin.level}:${pin.agent}:${pin.file}`} class="rpe-entry" data-pin={`${pin.level}:${pin.agent}:${pin.file}`}>
                <div class="lre-spread">
                  <span class="lre-stack">
                    <span class="lre-inline rpe-wrap">
                      <code class="lre-id">{pin.file}</code>
                      <Badge tone={standing.tone}>{standing.words}</Badge>
                    </span>
                    <span class="rpe-meta">{`Pinned for ${pin.agent}, in the config of ${pinLevelWords(pin.level)}`}</span>
                  </span>
                  <span class="lre-inline rpe-wrap">
                    {pin.fileFound ? (
                      <Button size="sm" variant="ghost" onClick={() => props.onOpen(pin.file)}>
                        Open it
                      </Button>
                    ) : null}
                    {pin.level === "global" || pin.level === "chat" ? (
                      <Button size="sm" variant="ghost" busy={props.busy} onClick={() => props.onPin(pin.file, pin.level as PinLevel, [pin.agent], false)}>
                        Unpin
                      </Button>
                    ) : null}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <Button size="sm" variant="ghost" onClick={props.onReadPins}>
        Read them again
      </Button>
    </div>
  );
}
