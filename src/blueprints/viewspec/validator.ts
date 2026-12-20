// UX-SPEC §§4.2–4.3. Validate the entire bound document, including hidden panels,
// row actions, empty states and both sides of comparisons, before rendering any of it.
import { compile } from "@earendil-works/pi-schema";
import {
  HOST_SLOT_ALLOWED_AUDIENCES, ViewSpecDocumentSchema, type BlueprintAudience, type HostSlot,
  type ViewSpecDocument, type ViewNode,
} from "./schema";
import { auditHumanCopy } from "./human-copy";

const documentValidator = compile(ViewSpecDocumentSchema);
const executable = /<\s*(?:\/?\s*[a-z][\w:-]*(?:\s|\/?>|$)|[!?])|javascript\s*:|\bon\w+\s*=|@import\b|url\s*\(|[{}]\s*[-\w]+\s*:/i;
const inlineStyle = /(?:^|[;\s])(?:--[\w-]+|(?:background|border|font|margin|padding|text|grid|flex|animation)(?:-[\w-]+)?|display|position|color|opacity|width|height|transform|visibility|z-index)\s*:/i;
const primary = /^(?:title|subtitle|label|summary|triggerLabel|submitLabel|leftLabel|rightLabel|currentPhaseLabel|nextThresholdLabel|kindBadge|aliasUsed)$/;
const keyName = /\b[a-z][a-z0-9]*[A-Z]\w*\b/;

export function isPlainViewText(text: string) {
  return !executable.test(text) && !inlineStyle.test(text);
}

export interface MountScope {
  hostSlot?: HostSlot;
  // Taken from the host's active veil / viewer membrane, never from Blueprint data.
  audiences?: readonly BlueprintAudience[];
  verbAudience?: (verb: string) => BlueprintAudience | undefined;
}
export type ValidationResult =
  | { ok: true; value: ViewSpecDocument; errors: [] }
  | { ok: false; errors: string[] };

function unique(values: string[]) {
  return new Set(values).size === values.length;
}

function inspect(node: ViewNode, allowed: readonly BlueprintAudience[], scope: MountScope, errors: Set<string>) {
  if (node.type === "ActionButton" || node.type === "VerbForm") {
    if (!allowed.includes(node.audience) || (scope.verbAudience && scope.verbAudience(node.verb) !== node.audience)) {
      errors.add("Choose an action available to this viewer in this panel, or move it to an authorized panel.");
    }
    if (node.type === "VerbForm" && (!unique(node.fields.map(f => f.key)) || node.fields.some(f =>
      ["__proto__", "constructor", "prototype"].includes(f.key) ||
      ("min" in f && f.min !== undefined && f.max !== undefined && f.min > f.max)))) {
      errors.add("Give each input its own name and check the minimum and maximum values.");
    }
  }
  if (node.type === "MetricRow" && node.items.filter(item => item.mobilePriority).length > 3) {
    errors.add("Choose at most three figures to show first on phones.");
  }
  if (node.type === "LedgerTable") {
    const keys = node.columns.map(c => c.key);
    if (!unique(keys) || node.primaryColumn === node.secondaryColumn ||
        ![node.primaryColumn, node.secondaryColumn].every(k => keys.includes(k) && node.rows.every(r => Object.hasOwn(r.cells, k)))) {
      errors.add("Choose two different populated columns for the heading and subtitle of each mobile card.");
    }
    const ids = new Set<string>();
    for (const row of node.rows) {
      if (ids.has(row.id) || (row.parentId && !ids.has(row.parentId))) {
        errors.add("Give every entry a unique reference and put it after its parent.");
      }
      ids.add(row.id);
    }
  }
  if (node.type === "CycleDial" && node.filled > node.segments) errors.add("Use at most one mark per clock segment.");
  if (node.type === "Constellation") {
    const ids = node.nodes.map(n => n.id);
    if (!unique(ids) || node.edges.some(e => !ids.includes(e.from) || !ids.includes(e.to))) {
      errors.add("Give each point its own reference and connect only points on the chart.");
    }
  }
  if (node.type === "ParcelMap") {
    const floors = node.floors?.map(f => f.id) ?? [];
    const rooms = node.parcels.map(p => p.id);
    const ids = node.tokens.map(t => t.id);
    if (!unique(floors) || !unique(rooms) || !unique(ids) || (node.activeFloorId && !floors.includes(node.activeFloorId)) ||
        node.parcels.some(p => floors.length ? !floors.includes(p.floorId ?? "") : !!p.floorId) ||
        node.tokens.some(t => !rooms.includes(t.parcelId)) ||
        node.portals.some(p => !rooms.includes(p.from) || !rooms.includes(p.to)) ||
        (node.focusOverlay && !ids.includes(node.focusOverlay.tokenId))) {
      errors.add("Check the floors, rooms and people on the plan. Each needs a matching location and a unique reference.");
    }
  }
}

export function validateViewSpec(input: unknown, scope: MountScope = {}): ValidationResult {
  const errors = new Set<string>();
  try {
    const parsed = documentValidator.validate(input);
    if (!parsed.ok) {
      for (const { path, keyword } of parsed.errors) {
        if (/\/(primaryColumn|secondaryColumn)$/.test(path)) errors.add("Choose a heading and a subtitle column for mobile ledger cards.");
        else if (path.endsWith("/emptyNotice")) errors.add("Add an empty notice explaining what this collection will hold.");
        else if (keyword === "maxItems") errors.add("Split the figures into groups of up to four.");
        else errors.add("Check the required fields and value types for this component in Blueprint Forge.");
      }
      return { ok: false, errors: [...errors] };
    }
    const { hostSlot } = parsed.value;
    if (scope.hostSlot && hostSlot !== scope.hostSlot) errors.add("Choose a view made for this panel.");
    const permissions = HOST_SLOT_ALLOWED_AUDIENCES[hostSlot];
    const viewer = scope.audiences ?? (hostSlot === "wiki.entity.infobox" || hostSlot === "world.atlas.lens" ||
      hostSlot === "timeline.receipt.card" ? ["pov_actor"] : permissions);
    const allowed = permissions.filter(a => viewer.includes(a));

    function visit(value: unknown, key = "") {
      if (typeof value === "string") {
        if (!isPlainViewText(value)) errors.add("Use plain text. Remove markup, styles and scripts.");
        if (primary.test(key) && (keyName.test(value) || auditHumanCopy(value).length)) {
          errors.add("Use a readable name such as “Soil fertility” in place of an internal key or identifier.");
        }
      } else if (Array.isArray(value)) {
        for (const item of value) visit(item);
      } else if (value && typeof value === "object") {
        if ("type" in value && typeof value.type === "string" && key !== "cells" && key !== "defaults" && key !== "args") {
          inspect(value as ViewNode, allowed, scope, errors);
        }
        for (const [name, item] of Object.entries(value)) {
          if (!isPlainViewText(name)) errors.add("Remove markup and styles from field names.");
          visit(item, name);
        }
      }
    }
    visit(parsed.value);
    return errors.size ? { ok: false, errors: [...errors] } : { ok: true, value: parsed.value, errors: [] };
  } catch {
    return { ok: false, errors: ["Check for circular references or excessive nesting in Blueprint Forge."] };
  }
}
