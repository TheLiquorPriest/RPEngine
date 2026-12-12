// Shared words and helpers for picture drawing (`4.107`): RPE's wording for every `DrawFailure`
// code RPH can report, magic-byte MIME verification for kept pictures served to pages, and how an
// agent's `draw` right is read from its definition and worded. Pure code, sandboxed cleanly.

import type { CallFailureKind, DefinitionKeySource, DrawFailure, ListedDefinition } from "rp-harness/contract";

/** MIME types RPE allows when serving kept pictures (never active content such as SVG). */
export const ALLOWED_PICTURE_MIMES: Readonly<Record<string, true>> = {
  "image/png": true,
  "image/jpeg": true,
  "image/webp": true,
  "image/gif": true,
  "image/bmp": true,
  "image/avif": true,
};

/** Sniffs common raster image MIME types from magic bytes; null when unknown. */
export function mimeFromBytes(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return "image/gif";
  }
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return "image/webp";
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "image/bmp";
  }
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 && (bytes[8] === 0x61 || bytes[8] === 0x6d) && bytes[9] === 0x76) {
    return "image/avif";
  }
  return null;
}

/** Verifies an allowed image MIME type from bytes first, then `declared` if allowed; null when neither is safe. */
export function safePictureMime(bytes: Uint8Array, declared?: string | null): string | null {
  const sniffed = mimeFromBytes(bytes);
  if (sniffed !== null) return sniffed;
  if (declared !== undefined && declared !== null) {
    const base = declared.split(";")[0]?.trim().toLowerCase() ?? "";
    if (Object.hasOwn(ALLOWED_PICTURE_MIMES, base)) return base;
  }
  return null;
}

const CALL_KIND_WORDS: Readonly<Record<CallFailureKind, string>> = {
  connection: "the connection broke",
  timeout: "it timed out",
  overloaded: "the provider was busy or asked to slow down",
  server: "the provider's server failed",
  other: "it failed",
  credit: "no credit was left with the provider",
  key: "the provider refused the key",
  invalid: "the provider refused the request as invalid",
  "too-long": "the request was too long for the model",
  unmade: "the request was never sent",
  refused: "the provider refused the request under its own policy",
  restarted: "RPE stopped while the call was in flight",
};

const UNMADE_WORDS: Readonly<Record<Extract<DrawFailure, { code: "connection_gone" | "connection_waits" | "secrets_unread" | "no_key" | "no_signin" | "signin_unrenewed" | "signin_store" | "redirected" | "writes_none" }>["code"], (connection: string) => string>> = {
  connection_gone: (c) => `The connection "${c}" named for pictures is not among your connections.`,
  connection_waits: (c) => `The connection "${c}" is waiting until you allow its address.`,
  secrets_unread: (c) => `The secrets for "${c}" could not be read.`,
  no_key: (c) => `No key is set for the picture connection "${c}".`,
  no_signin: (c) => `The picture connection "${c}" is not signed in to its provider.`,
  signin_unrenewed: (c) => `The sign-in for "${c}" has run out and could not be renewed.`,
  signin_store: (c) => `The sign-in for "${c}" could not be kept.`,
  redirected: (c) => `The request to "${c}" was redirected and refused so its key could not leave.`,
  writes_none: (c) => `The connection "${c}" does not write requests of this kind.`,
};

export interface DrawFailureContext {
  connection?: string;
  model?: string;
  provider?: string;
  apis?: readonly string[];
  api?: string;
  kind?: CallFailureKind;
  status?: number;
  said?: string;
  tries?: number;
  retries?: number;
  retried?: boolean;
  wait?: number;
  asked?: number;
  max?: number;
  value?: number;
}

/** Clear RPE wording for any `DrawFailure` RPH reports when a picture could not be drawn. */
export function drawFailureWords(failure: DrawFailure): string {
  switch (failure.code) {
    case "draws_none":
      return `The connection "${failure.connection}" (${failure.provider}) cannot draw pictures.`;
    case "unknown_model": {
      const apis = failure.apis.length === 0 ? "none listed" : failure.apis.join(", ");
      const apiHint = failure.api !== undefined ? ` (${failure.api} is not one its provider speaks; available: ${apis}).` : failure.apis.length > 0 ? `. Choose an image API its provider speaks (${apis}) under pictures.api.` : ".";
      return `The model "${failure.model}" on "${failure.connection}" is not in pi's list of image models${apiHint}`;
    }
    case "takes_no_pictures":
      return `The model "${failure.model}" on "${failure.connection}" does not take input pictures to draw from.`;
    case "too_big":
      return `The picture request on "${failure.connection}" (${failure.value} tokens) is larger than its per-minute allowance (${failure.max} tokens).`;
    case "failed": {
      const tries = failure.tries === 1 ? "1 try" : `${failure.tries} tries`;
      const status = failure.status === undefined ? "" : ` (HTTP ${failure.status})`;
      const said = failure.said === undefined || failure.said === "" ? "" : ` Provider said: “${failure.said}”.`;
      return `Picture call to "${failure.model}" on "${failure.connection}" failed after ${tries}: ${CALL_KIND_WORDS[failure.kind]}${status}.${said}`;
    }
    case "no_picture": {
      const tries = failure.tries === 1 ? "1 try" : `${failure.tries} tries`;
      const said = failure.said === undefined || failure.said === "" ? "" : ` The model wrote: “${failure.said}”.`;
      return `The model "${failure.model}" on "${failure.connection}" answered with no picture after ${tries}.${said}`;
    }
    case "stopped":
      return "Picture drawing was stopped before it finished.";
    default:
      return UNMADE_WORDS[failure.code](failure.connection);
  }
}

/**
 * Clear RPE wording for a trace `picture_failed` event (which carries either a `DrawFailure["code"]`
 * or a raw `CallFailureKind` from an individual failed try).
 */
export function drawFailureCodeWords(code: DrawFailure["code"] | CallFailureKind, context: DrawFailureContext = {}): string {
  const conn = context.connection ?? "pictures connection";
  const model = context.model ?? "picture model";
  if (code in UNMADE_WORDS) {
    return UNMADE_WORDS[code as keyof typeof UNMADE_WORDS](conn);
  }
  switch (code) {
    case "draws_none":
      return drawFailureWords({ code, connection: conn, provider: context.provider ?? "its provider" });
    case "unknown_model":
      return drawFailureWords({ code, connection: conn, model, apis: context.apis ? [...context.apis] : [], ...(context.api !== undefined ? { api: context.api } : {}) });
    case "takes_no_pictures":
      return drawFailureWords({ code, connection: conn, model });
    case "too_big":
      return drawFailureWords({ code, connection: conn, max: context.max ?? 0, value: context.value ?? 0 });
    case "failed":
      return drawFailureWords({
        code,
        connection: conn,
        model,
        kind: context.kind ?? "other",
        ...(context.status !== undefined ? { status: context.status } : {}),
        ...(context.said !== undefined ? { said: context.said } : {}),
        tries: context.tries ?? 1,
      });
    case "no_picture":
      return drawFailureWords({
        code,
        connection: conn,
        model,
        ...(context.said !== undefined ? { said: context.said } : {}),
        tries: context.tries ?? 1,
      });
    case "stopped":
      return drawFailureWords({ code });
    default: {
      const tries = context.tries ?? 1;
      const triesText = tries === 1 ? "try 1" : `try ${tries}`;
      const status = context.status === undefined ? "" : ` (HTTP ${context.status})`;
      const said = context.said === undefined || context.said === "" ? "" : ` Provider said: “${context.said}”.`;
      const outcome = context.retried ? " Will try again." : "";
      return `Picture ${triesText} on "${model}" (${conn}) failed: ${CALL_KIND_WORDS[code as CallFailureKind]}${status}.${said}${outcome}`;
    }
  }
}

/** Value of an agent's `draw` right (`permissions.yml`). */
export type DrawRight = "no" | "yes" | "reply";

/** RPE's plain-words description of each `draw` right state. */
export const DRAW_RIGHT_WORDS: Readonly<Record<DrawRight, { label: string; about: string }>> = {
  no: { label: "No pictures", about: "Closed: it is not offered picture_draw and cannot draw pictures." },
  yes: { label: "May draw pictures", about: "Open: it may draw pictures into files of the turn or its session, though not onto the reply." },
  reply: { label: "May draw pictures with the reply", about: "Open: it may draw pictures and attach them to go out with the reply." },
};

/**
 * Reads an agent definition's `draw` right from its resolved key sources (`permissions.yml`'s `draw`),
 * defaulting to `"no"` (closed as shipped) when absent.
 */
export function drawRightOf(agent: Pick<ListedDefinition, "sources">): { value: DrawRight; source?: DefinitionKeySource } {
  const entry = agent.sources?.find((s) => s.heldBy === undefined && (s.key === "draw" || s.key.endsWith(".draw")) && s.path.endsWith("/permissions.yml"));
  const value: DrawRight = entry?.value === "yes" || entry?.value === "reply" ? entry.value : "no";
  return { value, ...(entry === undefined ? {} : { source: entry }) };
}
