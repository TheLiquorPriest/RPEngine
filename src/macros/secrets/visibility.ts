// Core §§2, 4.4. Empty lists on both sides encode a closed, unresolved mark.
// A hidden_from-only rule is an exclusion list. Otherwise both restrictions apply.
import type { MacroEvalContext, MacroResolver } from "../evaluator/context";
import { omniscient } from "../evaluator/context";
import type { SecretNode } from "../parser/ast";

export interface SecretGate {
  readonly knownSeatIds: readonly string[];
  readonly hiddenFromSeatIds: readonly string[];
}

export interface SecretTwin extends SecretGate {
  readonly normSha256: string;
  readonly sourceRef: string;
}

const closed: SecretGate = Object.freeze({ knownSeatIds: Object.freeze([]), hiddenFromSeatIds: Object.freeze([]) });

export function bindSecret(node: SecretNode, ctx: MacroEvalContext, resolver: MacroResolver) {
  if (node.invalid) return { gate: closed, fault: node.invalid };
  let fault: "ERR_SECRET_MARK_AMBIGUOUS" | "ERR_SECRET_MARK_MALFORMED" | undefined;
  function seats(names: string[]) {
    const ids = new Set<string>();
    for (const name of names) {
      const matches = resolver.resolveSeats(name, ctx);
      if (matches.length > 1) fault = "ERR_SECRET_MARK_AMBIGUOUS";
      else if (!matches[0]) fault ??= "ERR_SECRET_MARK_MALFORMED";
      else ids.add(matches[0]);
    }
    return [...ids];
  }
  const gate = { knownSeatIds: seats(node.known), hiddenFromSeatIds: seats(node.hiddenFrom) };
  return { gate: fault ? closed : gate, fault };
}

export function canReadSecret(gate: SecretGate, digest: string, ctx: MacroEvalContext, resolver: MacroResolver) {
  if (omniscient(ctx)) return true;
  const { knownSeatIds: known, hiddenFromSeatIds: hidden } = gate;
  if (!known.length && !hidden.length) return false;
  if ((!known.length || known.includes(ctx.viewerSeatId)) && !hidden.includes(ctx.viewerSeatId)) return true;
  if (!digest) return false;
  const turn = resolver.heldSecrets?.(ctx).get(digest);
  return turn !== undefined && turn <= ctx.asOfTurnSeq || resolver.knowsSecret?.(digest, ctx) === true;
}
