// API §11 and Overhaul §10.3. Document the system registry and the
// settings of the harness pinned in this checkout.
import { join } from "node:path";
import { SETTINGS } from "rp-harness/helpers";
import * as ts from "typescript/unstable/ast";
import { declarations, fields } from "../reference/declarations";
import { by, code, codes, document, ROOT, table } from "../reference/markdown";

export const SETTINGS_DOC = join(ROOT, "docs/settings.md");
interface Setting {
  section: string;
  key: string;
  label: string;
  value: unknown;
  accepts: string;
  about?: string;
}

function limits(kind: string, min?: number, max?: number) {
  if (min != null && max != null) return kind + " from " + min + " to " + max + " inclusive";
  if (min != null) return kind + " ≥ " + min;
  if (max != null) return kind + " ≤ " + max;
  return kind;
}

function harnessSettings(prefix: string): Setting[] {
  return SETTINGS.map(def => {
    const t = def.takes;
    let accepts: string;
    switch (t.type) {
      case "whole": case "number": accepts = limits(t.type === "whole" ? "Integer" : "Number", t.least, t.most); break;
      case "choices": case "oneOf": accepts = codes(t.values); break;
      case "yesNo": accepts = "Boolean"; break;
      case "text": accepts = "Text"; break;
      case "texts": accepts = "List of text values"; break;
    }
    if (def.orNone) accepts += " or " + code("null") + (def.none ? " (" + def.none + ")" : "");
    return { key: prefix + def.key, label: def.name ?? def.key, value: def.default,
      section: def.key.startsWith("calls.") ? "retry" : "rph", accepts, about: def.about };
  });
}

export async function settingsRegistry() {
  const { text, get } = await declarations("src/api/system/settings.ts");
  const registry = get("registry");
  if (!ts.isArrayLiteralExpression(registry)) throw new Error("Expected the system settings array");
  function literal(expr: ts.Expression): unknown {
    const node = ts.skipOuterExpressions(expr);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isBooleanLiteral(node)) return ts.isTrueLiteral(node);
    if (ts.isNullLiteral(node)) return null;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand)
      && (node.operator === ts.SyntaxKind.MinusToken || node.operator === ts.SyntaxKind.PlusToken)) {
      return (node.operator === ts.SyntaxKind.MinusToken ? -1 : 1) * Number(node.operand.text);
    }
    if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal);
    if (ts.isObjectLiteralExpression(node)) return Object.fromEntries(fields(node).map(([k, v]) => [k, literal(v)]));
    throw new Error("Expected a setting literal, got " + text(node));
  }
  function schema(expr: ts.Expression, listItem = false): string {
    const node = ts.isIdentifier(expr) ? get(expr.text) : expr;
    if (!ts.isCallExpression(node)) throw new Error("Unknown schema " + text(node));
    const arg = node.arguments[0];
    const kind = text(node.expression);
    if (kind === "oneOf") {
      const choices = literal(arg);
      if (!Array.isArray(choices) || !choices.every(v => typeof v === "string")) throw new Error("Expected text choices");
      return codes(choices);
    }
    if (kind === "arr") return "List of " + schema(arg, true);
    if (kind === "obj") {
      const members = fields(arg).map(([k, v]) => code(k) + " (" + schema(v) + ")");
      return (listItem ? "objects with " : "Object with ") + members.join(", ");
    }
    if (kind === "bool") return "Boolean";
    const opts = arg ? Object.fromEntries(fields(arg).map(([k, v]) => {
      const value = literal(v);
      if (typeof value !== "number") throw new Error("Expected a numeric limit for " + k);
      return [k, value] as const;
    })) : {};
    if (kind === "str") {
      if (opts.minLength === 1) return "Nonempty text";
      return opts.minLength ? "Text of at least " + opts.minLength + " characters" : "Text";
    }
    if (kind !== "int" && kind !== "num") throw new Error("Unknown setting type " + kind);
    return limits(kind === "int" ? "Integer" : "Number", opts.minimum, opts.maximum)
      + (opts.exclusiveMinimum == null ? "" : " > " + opts.exclusiveMinimum);
  }
  const items: Setting[] = [];
  let harness = false;
  for (const node of registry.elements) {
    if (ts.isSpreadElement(node) && ts.isCallExpression(node.expression) && text(node.expression.expression) === "SETTINGS.map") {
      const fn = node.expression.arguments[0];
      if (!ts.isArrowFunction(fn)) throw new Error("Missing harness projection");
      const obj = ts.skipOuterExpressions(fn.body);
      const key = ts.isObjectLiteralExpression(obj) && obj.properties.find(p => ts.isPropertyAssignment(p) && text(p.name) === "key");
      if (!key || !ts.isPropertyAssignment(key) || !ts.isBinaryExpression(key.initializer)
        || !ts.isStringLiteral(key.initializer.left)) throw new Error("Unknown harness key prefix");
      items.push(...harnessSettings(key.initializer.left.text));
      harness = true;
      continue;
    }
    if (!ts.isCallExpression(node) || text(node.expression) !== "setting") throw new Error("Unknown registry entry " + text(node));
    const [id, name, value, type, unit] = node.arguments;
    if (!ts.isStringLiteral(id) || !ts.isStringLiteral(name)) throw new Error("Expected a setting key and label");
    items.push({ key: id.text, section: id.text.split(".")[0], label: name.text, value: literal(value),
      accepts: schema(type) + (unit ? " (" + literal(unit) + ")" : "") });
  }
  if (!harness || !SETTINGS.length || items.length <= SETTINGS.length || new Set(items.map(s => s.key)).size !== items.length) {
    throw new Error("Incomplete or duplicate system settings");
  }
  return by(items, s => s.key);
}

export function renderSettingsDoc(settings: Setting[]) {
  const names: Record<string, string> = { ui: "Reading and composition", turn: "Turns", story: "Story input",
    retention: "Retention", retry: "Calls and retries", rph: "Harness" };
  return [
    "# Settings", "", "<!-- Generated by bun run settings. -->", "",
    "A branch uses its own value first, then the world value, then the global value, then the shipped default. " +
      "Resetting a value removes the override at the selected scope.", "",
    "Use `GET /api/v1/settings/registry` to find a setting. Read specific keys with `GET /api/v1/settings/values`. " +
      "Send `values` or a list of keys in `resetToDefault` to `PUT /api/v1/settings/values`.", "",
    ...[...new Set(settings.map(s => s.section))].sort().flatMap(section => [
      "## " + (names[section] ?? section), "",
      ...table(["Setting", "Key", "Default", "Accepts"], settings.filter(s => s.section === section).map(s => [
        s.label + (s.about ? " — " + s.about : ""), code(s.key), code(JSON.stringify(s.value)), s.accepts,
      ])),
    ]),
  ].join("\n");
}

if (import.meta.main) document(SETTINGS_DOC, renderSettingsDoc(await settingsRegistry()));
