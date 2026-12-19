// API §8 and CORE §4. Read-only macro subset for standalone operation. Markup is scanned once, never executed.
import { createHash } from "node:crypto";
import { ancestry, invalid, one, type Context, type Head } from "./wire";
import { revisions } from "./entities";

type Gate = { known: string[]; hidden: string[]; start: number; end: number; hash: string; valid: boolean };
type Node = { literal?: string; token?: string; gate?: Gate; at: number };
const digest = (s: string) => createHash("sha256").update(s.trim().split(/\s+/).join(" ")).digest("hex");
function gate(token: string, start: number): Gate {
  const known: string[] = [], hidden: string[] = [];
  let tail = token.slice(7).trim(), valid = !!tail;
  while (tail) {
    const field = /^(known|hidden_from)="([^"]+)"(?:\s+|$)/.exec(tail);
    if (!field) { valid = false; break; }
    (field[1] === "known" ? known : hidden).push(...field[2].split(",").map(s => s.trim()));
    tail = tail.slice(field[0].length);
  }
  return { start, end: -1, hash: "", known, hidden, valid };
}
export function scan(text: string) {
  const nodes: Node[] = [], stack: Gate[] = [], secrets: Gate[] = [];
  let pos = 0;
  while (pos < text.length) {
    if (nodes.length >= 512) invalid("Use fewer expressions in this template.");
    const i = text.indexOf("{{",pos);
    if (i === -1) { nodes.push({ literal: text.slice(pos),at: pos }); break; }
    if (i > pos && text[i-1] === "\\") {
      nodes.push({ literal: text.slice(pos,i-1)+"{{",at: pos }); pos = i+2; continue;
    }
    if (i > pos) nodes.push({ literal: text.slice(pos,i),at: pos });
    const close = text.indexOf("}}",i+2);
    let token = text.slice(i+2,close === -1 ? text.length : close).trim();
    if (token.startsWith("-")) token = token.slice(1).trimStart();
    if (token.endsWith("-")) token = token.slice(0,-1).trimEnd();
    pos = close === -1 ? text.length : close+2;
    if (token.startsWith("#secret")) {
      const g = gate(token,pos);
      secrets.push(g); stack.push(g); nodes.push({ token,gate: g,at: i });
    } else {
      if (token === "/secret") {
        const g = stack.pop();
        if (g && close !== -1) { g.end = i; g.hash = digest(text.slice(g.start,i)); }
      }
      nodes.push({ token: close === -1 ? "!" : token,at: i });
    }
  }
  return { nodes, secrets };
}

export async function environment(c: Context,h: Head,templates: string[]) {
  const { sql,w } = c;
  const compiled = templates.map(scan), ids = new Set<string>(), hashes = new Set<string>();
  if (c.viewer.seatId) ids.add(c.viewer.seatId);
  for (const { nodes } of compiled) for (const node of nodes) {
    if (node.literal?.trim()) hashes.add(digest(node.literal));
    if (node.gate) {
      for (const ref of [...node.gate.known,...node.gate.hidden]) ids.add(ref);
      hashes.add(node.gate.hash);
    }
    if (node.token) {
      const arg = /^(?:known_name|name|pronoun)\(["']?([^,"')]+)/.exec(node.token);
      if (arg) ids.add(arg[1]);
    }
  }
  const [world,people,twins] = await Promise.all([
    sql`select title from rpe_v5.rpe_world where world_id=${w}`,
    ids.size ? sql`select entity_id,canonical_name,human_handle,state_json from (${revisions(sql,w,h)}) e where not deleted and
      (entity_id=any(${[...ids]}::text[]) or canonical_name=any(${[...ids]}::text[]) or human_handle=any(${[...ids]}::text[])) limit 513` : [],
    hashes.size ? sql`select norm_sha256,known_seat_ids,hidden_from_seat_ids from rpe_v5.rpe_secret_twin_hash
      where world_id=${w} and branch_id in (select bid from (${ancestry(sql,h)}) l) and norm_sha256=any(${[...hashes]}::text[]) limit 513` : [],
  ]);
  if (twins.length > 512 || people.length > 512) invalid("Choose a smaller selection.");
  function resolve(ref: string) {
    const direct = people.find(p => p.entity_id === ref);
    const matches = people.filter(p => p.canonical_name === ref || p.human_handle === ref);
    return direct ?? (matches.length === 1 ? matches[0] : undefined);
  }
  return (index: number,audience: string,cacheZone?: number) => {
    const open = audience === "omniscient", seat = audience.startsWith("character:") ? audience.slice(10) : "";
    const known = (list: string[]) => !!seat && list.some(s => s === seat || resolve(s)?.entity_id === seat);
    function allowed(include: string[],exclude: string[]) {
      if (open) return true;
      if (exclude.length && (!seat || known(exclude) || exclude.some(s => !resolve(s)))) return false;
      return include.length ? known(include) : !!exclude.length;
    }
    const hidden = (hash: string) => !open && twins.some(t => t.norm_sha256 === hash && !allowed(t.known_seat_ids,t.hidden_from_seat_ids));
    const stack: { show: boolean; secret: boolean }[] = [], diagnostics: { code: string; at: number }[] = [];
    const redactedSpans: { start: number; end: number }[] = [], sourceChips: string[] = [];
    let resolvedText = "", cacheZoneRank = 0, bytes = 0;
    function emit(fragment: string) {
      bytes += Buffer.byteLength(fragment);
      if (bytes > 131072) invalid("Shorten this template.");
      resolvedText += fragment;
    }
    function value(token: string) {
      if (token === "world.title" || token === "world.name") return String(one(world).title);
      if (token === "scene.realityId") return h.r;
      if (["world.clock","world.clock.date","world.clock.time","world.clock.weekday"].includes(token) || token === "clock" || token === "clock()") {
        cacheZoneRank = 3;
        const time = new Date(h.clock);
        if (token === "world.clock.date") return time.toISOString().slice(0,10);
        if (token === "world.clock.time") return time.toISOString().slice(11,19);
        if (token === "world.clock.weekday") return time.toLocaleDateString("en",{ weekday:"long",timeZone:"UTC" });
        return String(h.clock);
      }
      const call = /^(name|known_name|pronoun)\(["']?([^"'),]+)["']?(?:,\s*["'](subj|obj|poss|refl)["'])?\)$/.exec(token);
      if (call || token === "self.name" || token === "pov.name") {
        const p = resolve(call?.[2] ?? seat);
        if (!p || !open && p.entity_id !== seat && p.state_json.public !== true && !p.state_json.knownBySeatIds?.includes(seat)) return;
        cacheZoneRank = Math.max(cacheZoneRank,2);
        sourceChips.push(p.entity_id);
        return call?.[1] === "pronoun" ? p.state_json.pronouns?.[call[3]] : p.canonical_name;
      }
    }
    for (const { token, literal, gate: g, at } of compiled[index].nodes) {
      const active = stack.every(v => v.show);
      if (g) {
        const show = g.valid && g.end !== -1 && allowed(g.known,g.hidden) && !hidden(g.hash);
        if (!show && active) {
          redactedSpans.push({ start: at,end: g.end < 0 ? templates[index].length : g.end });
          diagnostics.push({ code: g.end < 0 ? "ERR_SECRET_MARK_UNCLOSED" : !g.valid ? "ERR_SECRET_MARK_AMBIGUOUS" : "MEMBRANE",at });
        }
        stack.push({ show,secret: true });
      } else if (token?.startsWith("#if ")) stack.push({ show: !!(active && value(token.slice(4))),secret: false });
      else if (token === "/secret" || token === "/if") {
        if (stack.at(-1)?.secret === (token === "/secret")) stack.pop();
        else { diagnostics.push({ code: "ERR_SYNTAX",at }); break; }
      } else if (token === "else" || token === "#else") {
        const top = stack.at(-1);
        if (top && !top.secret) top.show = !top.show;
      } else if (active && literal !== undefined) {
        if (hidden(digest(literal))) diagnostics.push({ code: "SECRET_TWIN",at });
        else emit(literal);
      } else if (active && token && !token.startsWith("//")) {
        if (token === "trim") { resolvedText = resolvedText.trimEnd(); continue; }
        const [name,fallback] = token.split("|").map(s => s.trim());
        const v = value(name);
        if (typeof v === "string") emit(v);
        else {
          diagnostics.push({ code: /^(setvar|incvar)/.test(name) ? "ERR_MACRO_MUTATION_FORBIDDEN" : "UNKNOWN_OR_HIDDEN",at });
          if (fallback?.startsWith('"') && fallback.endsWith('"')) emit(fallback.slice(1,-1));
        }
      }
      if (stack.length > 8) invalid("Use fewer nested expressions.");
    }
    if (cacheZone != null && cacheZoneRank > cacheZone) diagnostics.push({ code: "CACHE_ZONE",at: 0 });
    return { audience,resolvedText,redactedSpans,sourceChips,cacheZoneRank,diagnostics };
  };
}
