// §5.6. A typed word can only select a unique item already on the menu.
import { commandWords as words } from "./command-words";
import { ALL_EFFORTS } from "../model-picker";
import type { Focus } from "./command-types";
import { address, identity, one, safeStop, type Recipient, type StopTarget } from "./command-menu";
import type { Intent } from "./command-wire";
import type { Steering } from "./steer";

export type Parsed = { action: Exclude<Intent, { kind: "stop" }> } | { stop: StopTarget } | { help: true } | { problem: string };
export const commands = ["/pause", "/resume", "/stop", "/retry", "/model", "/effort", "/answer", "/go", "/help"];
const missing = { problem: words.missing };
const invalid = { problem: words.invalid };

export function parse(steer: Steering, focus: Focus | null | undefined, recipient: Recipient | undefined, line: string, wakeFor?: string): Parsed {
  const { menu } = steer;
  const value = line.trim();
  if (!value) return { problem: words.enter };
  if (!value.startsWith("/")) {
    const direct = /^([@#]\S+)(?:\s+([\s\S]*))?$/.exec(value);
    const target = direct ? one(menu.recipients.filter(t => address(t) === direct[1])) : recipient;
    const text = direct ? direct[2] : line;
    if (!target) return missing;
    if (!text?.trim()) return { problem: words.message };
    return { action: { kind: "tell", target, text, urgent: steer.urgent, wake: wakeFor === identity(target) && (target.kind === "window" || (target.kind === "session" && target.idle)) } };
  }
  const [verb, to, arg, model, level, extra] = value.split(/\s+/);
  if (verb === "/help" && !to) return { help: true };
  if (verb === "/answer" || verb === "/go") {
    const rest = value.slice(verb.length).trim();
    const pos = /^(\d+)(?:\s|$)/.exec(rest);
    const text = pos ? rest.slice(pos[0].length).trim() : rest;
    const index = pos ? Number(pos[1]) - 1 : 0;
    const target = index < steer.limit ? menu.decisions[index] : undefined;
    if (target?.kind !== "player") return { problem: words.ask };
    if (verb === "/go" ? !!text : !text) return invalid;
    return { action: { kind: "answer", target, text } };
  }
  if (verb === "/pause" || verb === "/resume" || verb === "/stop") {
    if (arg) return invalid;
    if (!to && focus === undefined) return missing;
    const scoped = to?.startsWith("@") ? menu.session(null, to.slice(1))
      : to?.startsWith("lane:") ? menu.lane(null, to.slice(5)) : undefined;
    if (to && scoped?.kind !== "lane" && scoped?.kind !== "session") return missing;
    const choice = scoped?.kind === "lane" || scoped?.kind === "session" ? scoped : undefined;
    if (verb === "/stop") {
      const stop = choice ?? menu.stop(focus ?? null);
      return stop && safeStop(stop) ? { stop } : { problem: words.impact };
    }
    const target = choice ?? menu.run(focus ?? null);
    if (!target || target.held !== (verb === "/resume")) return missing;
    return { action: { kind: verb === "/pause" ? "pause" : "resume", target } };
  }
  if (!to?.startsWith("@") || to.length < 2 || extra) return invalid;
  const target = menu.model(null, to.slice(1));
  if (!target) return missing;
  if (verb === "/retry" && !arg) return target.retry ? { action: { kind: "retry", target } } : { problem: words.retryUnavailable };
  if (!target.change || !arg) return invalid;
  const effort = ALL_EFFORTS.find(v => v === (verb === "/model" ? level : arg));
  if (verb === "/effort" && effort && !model) return { action: { kind: "runOn", target, on: { effort } } };
  if (verb === "/model" && (!level || effort)) return { action: { kind: "runOn", target,
    on: { connection: arg, ...(model && { model }), ...(effort && { effort }) } } };
  return invalid;
}
