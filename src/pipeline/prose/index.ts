// CORE §§5.2, 6.2–3, API ch. 3. Keep private intent separate from speech and visible action.
import { kernelValidators, type FiveChannelInput, type NewestInputMode } from "../../kernel/types";

export type OocMode = "turn_direction" | "pure_ruling";
export { sanitizeProseAndExtractSpeakers, type CastSpeaker, type SpeakerSpan } from "../../kernel/prose";

export function parseFiveChannelInput(rawInput = "", explicitChannels: FiveChannelInput = {},
  oocMode?: OocMode, newestInputMode: NewestInputMode = "normal") {
  if (!kernelValidators.fiveChannelInput.check(explicitChannels) || !kernelValidators.newestInputMode.check(newestInputMode) ||
    oocMode !== undefined && oocMode !== "turn_direction" && oocMode !== "pure_ruling")
    throw new TypeError("Invalid channel input");
  const pieces: { key: keyof FiveChannelInput; text: string; literal: string; start: number }[] = [];
  const add = (key: keyof FiveChannelInput, text: string, offset: number, literal = text) => {
    const value = text.trim();
    if (value) pieces.push({ key, text: value, literal: literal.trim(), start: offset + text.length - text.trimStart().length });
  };
  // An unfinished private marker owns the rest of the input, including any quoted speech.
  const token = /\(\(\(\s*OOC\s*(?::\s*)?([\s\S]*?)(?:\)\)\)|$)|\*\*([\s\S]*?)(?:\*\*|$)|\[([^\]]*)(?:\]|$)|"((?:\\.|[^"\\])*)"|“([^”]*)”/gi;
  let last = 0;
  for (const match of rawInput.matchAll(token)) {
    add("action", rawInput.slice(last, match.index), last);
    const [, ooc, thought, craft, said, curly] = match;
    add(ooc != null ? "ooc" : thought != null ? "thought" : craft != null ? "proseGuidance" : "speech",
      ooc ?? thought ?? craft ?? said ?? curly, match.index + 1, match[0]);
    last = match.index + match[0].length;
  }
  add("action", rawInput.slice(last), last);
  const channels: FiveChannelInput = Object.freeze({
    ...Object.fromEntries([...new Set(pieces.map(p => p.key))].map(k =>
      [k, pieces.filter(p => p.key === k).map(p => p.text).join("\n")])),
    ...explicitChannels,
  });
  const hasOoc = !!channels.ooc || /^\s*\(\(\(\s*OOC\s*\)\)\)\s*$/i.test(rawInput);
  const pure = oocMode === "pure_ruling" || (!oocMode && hasOoc && !channels.thought &&
    !channels.speech && !channels.action && !channels.proseGuidance);
  // Source ranges refer to sanitized input. channelStart accounts for trimmed delimiters
  // and the newline joining repeated channel pieces. Never infer offsets by looking up text.
  const visibleRanges: { key: "speech" | "action"; start: number; end: number; channelStart: number }[] = [];
  const offsets = { speech: 0, action: 0 };
  const contact: string[] = [];
  const used = new Set<string>();
  for (const piece of [...pieces, { key: "speech" }, { key: "action" }] as const) {
    const { key } = piece;
    if (key !== "speech" && key !== "action") continue;
    const value = explicitChannels[key];
    if (value === undefined) {
      if ("literal" in piece) {
        contact.push(piece.literal);
        if (!pure && newestInputMode === "normal") visibleRanges.push({
          key, start: piece.start, end: piece.start + piece.text.length, channelStart: offsets[key],
        });
        offsets[key] += piece.text.length + 1;
      }
    } else if (value && !used.has(key)) {
      contact.push(key === "speech" ? `"${value}"` : value);
      used.add(key);
    }
  }
  return Object.freeze({
    channels, newestInputMode, visibleRanges,
    thought: channels.thought ? Object.freeze({ text: channels.thought, firewalledToPov: true as const }) : undefined,
    oocMode: pure ? "pure_ruling" as const : channels.ooc ? "turn_direction" as const : undefined,
    diegeticText: pure || newestInputMode !== "normal" ? "" : contact.join(" "),
    directive: newestInputMode === "directive" ? contact.join(" ") : undefined,
  });
}

export type ParsedInput = ReturnType<typeof parseFiveChannelInput>;

export function inputForSeat(parsed: ParsedInput, role: import("../../kernel/types").SeatRole, alignedPov = false) {
  const { thought, proseGuidance, ooc } = parsed.channels;
  const writer = ["Author", "Narrator", "Editor"].includes(role);
  const pov = alignedPov && ["Principal Character", "Understudy", "Narrator", "Ensemble"].includes(role);
  return { story: parsed.diegeticText, ...(writer && { proseGuidance }),
    ...(["Author", "Director"].includes(role) && { ooc, directive: parsed.directive }), ...(pov && { thought }) };
}
