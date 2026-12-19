// API §§1.3, 8. The POST wire field "surface" selects output encoding.
// Auth, the authoring surface and the replay seed are server inputs, never caller claims.
import { arr, bool, int, obj, oneOf, opt, str, type Schema, type Static } from "@earendil-works/pi-schema";
import { diagnosticCodes } from "../parser/ast";
import { ALLOWED_MACRO_SURFACES } from "../zones";
import type { MacroAudience, MacroEvalContext, MacroResolver } from "./context";
import { evaluateMacroForAudiences, getMacroAutocomplete, MacroAudienceError } from "./preview";

const id = str({ minLength: 1 });
const zone = oneOf([0, 1, 2, 3]);
const audience: Schema<MacroAudience> = { type: "string", pattern: "^(omniscient|spoiler_safe|character:[^\\s]+)$" };
const offset = int({ minimum: 0 });
const span = { start: offset, end: offset };

export const macroEvaluateRequestSchema = obj({
  template: str(), branchId: id, realityId: opt(id), asOfTurnSeq: opt(int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
  surface: oneOf(["markdown_prose", "plain_text", "viewspec_label"]), cacheZone: opt(zone),
  audiences: arr(audience, { minItems: 1, maxItems: 200, uniqueItems: true }),
});

export const macroEvaluateResponseSchema = arr(obj({
  audience, resolvedText: str(), cacheZoneRank: zone,
  redactedSpans: arr(obj({ ...span, kind: oneOf(["secret", "twin", "unavailable"]), redacted: bool() })),
  sourceChips: arr(obj({ ...span, sourceRef: id })),
  diagnostics: arr(obj({
    ...span, code: oneOf(diagnosticCodes), severity: oneOf(["error", "warning"]), color: oneOf(["red", "amber"]),
    message: str({ minLength: 1 }), sourceRef: opt(id), hint: opt(str()),
    promotion: opt(obj({ suggestedFieldName: id, suggestedScope: oneOf(["blueprint", "scene"]), originalExpr: str() })),
  })),
}), { minItems: 1, maxItems: 200 });

export const macroAutocompleteQuerySchema = obj({ branchId: id, surface: oneOf(ALLOWED_MACRO_SURFACES), prefix: str() });
export type MacroEvaluateRequest = Static<typeof macroEvaluateRequestSchema>;
export type MacroAutocompleteQuery = Static<typeof macroAutocompleteQuerySchema>;

// Core §1.3. The supervisor owns the branded context, validation and CPU clock.
// The authenticated host supplies its indexed projection, never a request-supplied resolver.
interface MacroSpec<C, I, O> {
  readonly name: string;
  readonly plane: "control-main";
  readonly maxSyncCpuMs: number;
  readonly inputSchema: Schema<I>;
  readonly fn: (ctx: C, input: I) => O & ([Extract<O, PromiseLike<unknown>>] extends [never] ? unknown : never);
}

export function defineMacroOperations<C extends { readonly plane: "control-main"; readonly signal: AbortSignal }>(
  defineSyncOp: <I, O>(spec: MacroSpec<C, I, O>) => MacroSpec<C, I, O>,
  project: (ctx: C, input: MacroEvaluateRequest | MacroAutocompleteQuery) =>
    { context: MacroEvalContext; resolver: MacroResolver },
) {
  function snapshot(exec: C, input: MacroEvaluateRequest | MacroAutocompleteQuery) {
    exec.signal.throwIfAborted();
    const { context, resolver } = project(exec, input);
    if (context.branchId !== input.branchId ||
      ("realityId" in input && input.realityId !== undefined && input.realityId !== context.realityId) ||
      ("asOfTurnSeq" in input && input.asOfTurnSeq !== undefined && input.asOfTurnSeq !== context.asOfTurnSeq))
      throw new MacroAudienceError("seat_forbidden");
    return { context, resolver };
  }

  const evaluate = defineSyncOp({
    name: "macros.evaluate", plane: "control-main", maxSyncCpuMs: 0.5, inputSchema: macroEvaluateRequestSchema,
    fn(exec, input) {
      const { context, resolver } = snapshot(exec, input);
      return evaluateMacroForAudiences(input.template, {
        ...context, outputEncoding: input.surface, cacheZone: input.cacheZone ?? context.cacheZone,
      }, input.audiences, resolver);
    },
  });
  const autocomplete = defineSyncOp({
    name: "macros.autocomplete", plane: "control-main", maxSyncCpuMs: 0.5, inputSchema: macroAutocompleteQuerySchema,
    fn(exec, input) {
      const { context, resolver } = snapshot(exec, input);
      if (input.surface !== context.surface) throw new MacroAudienceError("seat_forbidden");
      return getMacroAutocomplete({ ...context, prefix: input.prefix, resolver });
    },
  });
  return { evaluate, autocomplete };
}
