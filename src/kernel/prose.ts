// CORE §§6.3, 13.1. Live turns and imported Chronicle beats share literal
// Markdown, hidden-subtree handling and UTF-16 speaker offsets.
import type { KernelEntity } from "./types";

export type CastSpeaker = Pick<KernelEntity, "entityId" | "canonicalName" | "humanHandle" | "speakerColor">;
export type SpeakerSpan = Readonly<{ start: number; end: number; speakerEntityId: string; speakerColor?: string }>;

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
