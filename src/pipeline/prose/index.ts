// CORE §§5.2, 6.2–3, API ch. 3. Keep private intent separate from speech and visible action.
import { kernelValidators, type FiveChannelInput, type KernelEntity, type NewestInputMode } from "../../kernel/types";

export type OocMode = "turn_direction" | "pure_ruling";
export type CastSpeaker = Pick<KernelEntity, "entityId" | "canonicalName" | "humanHandle" | "speakerColor">;
export type SpeakerSpan = Readonly<{ start: number; end: number; speakerEntityId: string; speakerColor?: string }>;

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

type Node = { text: string; speaker?: CastSpeaker };

// Flat text leaves inherit the nearest recognized speaker. Suppressed subtrees
// never contribute offsets. Treat malformed private wrappers as private to EOF.
function proseNodes(raw: string, cast: readonly CastSpeaker[]) {
  const nodes: Node[] = [];
  const stack: { name: string; hidden: boolean; speaker?: CastSpeaker }[] = [];
  const tag = /<\s*(\/?)\s*([a-z][\w:.-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  const append = (text: string) => {
    const parent = stack.at(-1);
    if (text && !parent?.hidden) nodes.push({ text, speaker: parent?.speaker });
  };
  let offset = 0;
  for (const m of raw.matchAll(tag)) {
    append(raw.slice(offset, m.index));
    offset = m.index + m[0].length;
    const name = m[2].toLowerCase();
    if (m[1]) {
      if (stack.at(-1)?.name === name) stack.pop();
      continue;
    }
    if (name === "br") append("\n");
    if (m[3].trimEnd().endsWith("/") || ["br", "hr", "img"].includes(name)) continue;
    const parent = stack.at(-1);
    const hidden = !!parent?.hidden || ["thinking", "think", "internal", "analysis", "reasoning", "script", "style"].includes(name);
    const id = /\b(?:speaker(?:EntityId)?|entity[_-]?id|id|name)\s*=\s*["']([^"']+)["']/i.exec(m[3])?.[1];
    const color = name === "font" && /\bcolor\s*=\s*["']?(#[a-f\d]{3,8})/i.exec(m[3])?.[1];
    const matches = cast.filter(s => id ? [s.entityId, s.canonicalName, s.humanHandle].includes(id)
      : color && s.speakerColor?.toLowerCase() === color.toLowerCase());
    stack.push({ name, hidden, speaker: matches.length === 1 ? matches[0] : parent?.speaker });
  }
  append(raw.slice(offset).replace(/<\s*\/?\s*(?:font|thinking|internal)\b[^>]*$/i, ""));
  return nodes;
}

export function sanitizeProseAndExtractSpeakers(rawProse: string, castSpeakers: readonly CastSpeaker[], inferSoleSpeaker = true) {
  const nodes = proseNodes(rawProse, castSpeakers);
  const proseLiteral = nodes.map(n => n.text).join("");
  // Also reject split/malformed tags that would become markup only after flattening.
  if (/<\s*\/?\s*(?:font|thinking|internal|analysis|script)\b/i.test(proseLiteral))
    throw new TypeError("Unsafe prose markup");
  const spans: SpeakerSpan[] = [];
  function mark(start: number, end: number, s: CastSpeaker) {
    if (start >= end) return;
    spans.push(Object.freeze({ start, end, speakerEntityId: s.entityId,
      ...(s.speakerColor && { speakerColor: s.speakerColor }) }));
  }
  let offset = 0;
  for (const node of nodes) {
    if (node.speaker) mark(offset, offset + node.text.length, node.speaker);
    offset += node.text.length;
  }
  const inherited = spans.slice();
  let next = 0;
  for (const m of proseLiteral.matchAll(/"(?:\\.|[^"\\])*"|“[^”]+”/g)) {
    const end = m.index + m[0].length;
    while (next < inherited.length && inherited[next].end <= m.index) next++;
    if (next < inherited.length && inherited[next].start < end) continue;
    const prefix = proseLiteral.slice(proseLiteral.lastIndexOf("\n",m.index)+1, m.index).trim();
    const names = castSpeakers.filter(s => [s.canonicalName, s.humanHandle].some(n => n &&
      (prefix === n + ":" || prefix === "**" + n + ":**" || prefix === n + " said,")));
    const speaker = names.length === 1 ? names[0] : inferSoleSpeaker && !prefix && castSpeakers.length === 1 ? castSpeakers[0] : undefined;
    if (speaker) mark(m.index, end, speaker);
  }
  return Object.freeze({ proseLiteral, speakerSpans: Object.freeze(spans.sort((a, b) => a.start - b.start)) });
}
