// CORE §§1.4, 13.3. Shared by the flight recorder and recovery exports.
// Match credential values in headers, JSON, connection strings and plain
// diagnostics. A SQL key error or a parser's "Unexpected token" is useful.
const field=/((?<!unexpected |duplicate |foreign )\b(?:[a-z0-9]+_)*(?:password|passwd|passphrase|(?:client[-_ ]?)?secret|(?:api|owner|private|connection)[-_ ]?key|(?:access|owner|auth|refresh|session|csrf|bearer)[-_ ]?token|token|sessionid|credential|rpe_sid|rpe_recovery|x-rpe-csrf|sign[-_ ]?in code|key)\b["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}&"']+)/gi;
const token=/(\b(?:bearer|owner[-_ ]?(?:key|token)|api[-_ ]?key)\s+)(?!missing\b|required\b|invalid\b|at\b)[a-z0-9._~+\/=-]+/gi;
const opaque=/(?<![\w./\\-])(?:sk-[a-z0-9_-]+|[a-z0-9_-]{43})(?![\w/\\-]|\.[a-z0-9])/gi;
export function cleanMessage(value:unknown) {
  if (typeof value!=="string") return;
  return value.replace(/(\b(?:set-cookie|cookie)\s*:\s*)[^\r\n]+/gi,"$1[REDACTED]")
    .replace(/[\x00-\x1f\x7f]/g," ")
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:)[^\s/]*@/gi,"$1[REDACTED]@")
    .replace(/(\b(?:authorization|proxy-authorization)\s*["']?\s*[:=]\s*["']?(?:bearer\s+|basic\s+)?)[^\s,;"']+/gi,"$1[REDACTED]")
    .replace(token,"$1[REDACTED]")
    .replace(field,"$1[REDACTED]")
    .replace(opaque,"[REDACTED]").slice(0,2048);
}

const secret = /authorization|bearer|api[-_]?key|access[-_]?token|refresh[-_]?token|cookie|owner[-_]?key|secret|password|credential|token|rpe_sid/i;
const privateText = /thought|channel[-_ ]?(?:one|1)|prose|raw[-_]?input|prompt|transcript|story(?:text|body)?$|(?:draft|beat|reply|private|raw)text|^(?:channels?|draft|beats?|reply|text|messages?|content|body|input|output|payload|arguments|reasoning)$/i;
const hidden = "[REDACTED]";

function scrub(text: string) {
  // Do not try to salvage literal thought spans or unbounded bodies.
  if (text.length > 8192 || /\[\[\s*thought\b/i.test(text)) return hidden;
  const clean = cleanMessage(text.replace(/\b(Bearer|Basic)\s+\S+/gi, "$1 [REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/gi, hidden)
    .replace(/rpe_sid=[^;\s]+/gi, "rpe_sid=[REDACTED]"))!;
  return clean.length <= 1024 ? clean : clean.slice(0,1023).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

export function redactSecrets(value: unknown): unknown {
  if (typeof value === "string") return scrub(value);
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  // Bound nested metadata as well as individual strings. Copy only data
  // properties so custom getters and toJSON methods never reach either sink.
  const seen = new WeakSet<object>();
  let remaining = 256, chars = 16384;
  function visit(v: unknown, depth: number): unknown {
    if (--remaining < 0 || depth > 10 || chars <= 0) return hidden;
    if (typeof v === "string") {
      const text = scrub(v);
      chars -= text.length;
      return text;
    }
    if (typeof v === "bigint") return visit(v.toString(), depth);
    if (typeof v === "function" || typeof v === "symbol") return hidden;
    if (!v || typeof v !== "object") return v;
    if (seen.has(v) || ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return hidden;
    seen.add(v);
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      for (let i=0; i<v.length && remaining>0 && chars>0; i++) {
        out.push(visit(Object.getOwnPropertyDescriptor(v,i)?.value, depth + 1));
      }
      seen.delete(v);
      return out;
    }
    const out: Record<string, unknown> = Object.create(null);
    for (const key in v) {
      if (!Object.hasOwn(v,key)) continue;
      if (remaining <= 0 || chars <= 0) break;
      const prop = Object.getOwnPropertyDescriptor(v,key);
      const name = key.length > 128 ? hidden : scrub(key);
      chars -= name.length;
      if (!prop || !("value" in prop) || secret.test(key) ||
        (privateText.test(key) && typeof prop.value !== "number" && typeof prop.value !== "boolean")) {
        out[name] = hidden;
        --remaining;
      } else out[name] = visit(prop.value, depth + 1);
    }
    seen.delete(v);
    return out;
  }
  return visit(value, 0);
}
