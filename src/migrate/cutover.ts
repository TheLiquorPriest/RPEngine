import { everyConnection, markConnection, type LumiverseCall } from "../adapter/lumiverse/install-calls";
import { rpeMarked, RPE_MARK_KEY } from "../adapter/lumiverse/pipe-wire";
import { hashJson } from "../shared/hash";
import { requireFact } from "../app/recovery/unit";

export { type Cutover, type PriorState, forget, putBack, serialized, snapshot, written } from "../app/recovery/cutover";

export async function connectionState(call: LumiverseCall, id: string) {
  const found = (await everyConnection(call)).filter(profile => profile.id === id);
  requireFact(found.length === 1);
  const { metadata, ...profile } = found[0]!;
  const marked = rpeMarked(metadata);
  requireFact(marked || !Object.hasOwn(metadata, RPE_MARK_KEY));
  return { identity: hashJson(profile), marked };
}

export async function verifyMark(call: LumiverseCall, id: string, identity: string, on: boolean) {
  const state = await connectionState(call, id);
  requireFact(state.identity === identity);
  if (state.marked === on) return;
  // A lost PUT answer is ambiguous. Read the same connection again.
  await markConnection(call, id, on).catch(() => {});
  const after = await connectionState(call, id);
  requireFact(after.identity === identity && after.marked === on);
}
