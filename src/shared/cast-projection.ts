// Private witness evidence is fold input, not a cast field or a review citation (§6.3, §6.8, 4.72).
// Project only the reserved fields of a perception: other parts and user text are not metadata.

import { isRecord, type JsonObject, type JsonValue } from "./json";

const evidence = ["_table", "_beat", "_version", "_lines", "_cuts", "_setup", "_cursors", "_unheard", "_introduced", "_addition", "_replaces"];

export function castFields(part: JsonValue | undefined, fields: JsonObject): JsonObject {
  if (part !== "perception") return fields;
  let shown: JsonObject | undefined;
  for (const key of evidence) if (Object.hasOwn(fields, key)) {
    shown ??= { ...fields };
    delete shown[key];
  }
  return shown ?? fields;
}

export function changeValue(op: string, value: JsonValue): JsonValue {
  if (op === "cast.observe") return null;
  if (op !== "cast.write" || !isRecord(value) || value.part !== "perception" || !isRecord(value.value)) return value;
  const fields = castFields(value.part, value.value);
  if (!Array.isArray(value.unset)) return fields === value.value ? value : { ...value, value: fields };
  const { unset, ...rest } = value;
  const names = unset.filter((k) => typeof k === "string" && !evidence.includes(k));
  return { ...rest, value: fields, ...(names.length ? { unset: names } : {}) };
}

export function shownChange<T extends { op: string; value: JsonValue; cite: JsonValue }>(change: T): T {
  const value = changeValue(change.op, change.value);
  let cite = change.cite;
  if (isRecord(cite) && ("_rpeTableGrant" in cite || "_rpeWithdraw" in cite || "_rpeLandedTarget" in cite)) {
    const { _rpeTableGrant, _rpeWithdraw, _rpeLandedTarget, ...rest } = cite;
    cite = Object.keys(rest).length ? rest : null;
  }
  return value === change.value && cite === change.cite ? change : { ...change, value, cite };
}
