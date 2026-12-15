// §5.5. Project the selected run's records without maintaining another live
// model. Speech itself comes only from the authorized conversation page.
import type { TraceRecord } from "../../../shared/api";
import { pathKey, type Reader } from "./library-routes";

export function windowPanes(reader: Reader) {
  const loc = reader.location;
  const run = reader.run;
  const scope = run?.scope;
  const selected = run && scope && scope.chat === loc.chat && scope.session === loc.session && scope.turn === loc.turn ? run : undefined;
  const events = new Map<number, TraceRecord>();
  for (const r of reader.records ?? []) {
    if (r.run !== selected?.run || r.scope.user !== scope?.user || r.scope.chat !== loc.chat
      || r.scope.session !== loc.session || r.scope.turn !== loc.turn || r.generation !== loc.generation
      || !r.path || pathKey(r.path) !== pathKey(loc)) continue;
    events.set(r.seq, r);
  }
  const ordered = [...events.values()].sort((a, b) => b.seq - a.seq);
  const names = new Set(reader.windows);
  const heard = [];
  for (const { event, agent, at, seq } of ordered) {
    if (event.kind === "window_changed") names.add(event.window);
    if (event.kind === "spoke" && event.window) names.add(event.to);
    if (event.kind === "heard" && event.window) {
      heard.push({ name: event.window, item: event.item, from: event.from, by: agent?.key ?? agent?.id, at, seq, taken: event.taken });
    }
  }
  const recent = [...(selected?.windows ?? [])].sort(([, a], [, b]) => (b.at(-1)?.seq ?? 0) - (a.at(-1)?.seq ?? 0));
  for (const [name] of recent) names.add(name);
  return { names: [...names], heard, run: selected, ordered };
}

export type WindowPanes = ReturnType<typeof windowPanes>;
