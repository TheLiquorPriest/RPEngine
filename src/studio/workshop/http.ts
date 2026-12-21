// API-SPEC §§1.2–1.4. Studio cookie sessions supply CSRF on demand. Never replay a write.
import type { ApiErrorEnvelope, BlueprintBudgetFault } from "../../kernel/types";
import { auditHumanCopy } from "../tokens";

const jargon = /\b(?:QuickJS|ViewSpec|JSONB?|SAVEPOINT|WASM|BlueprintBudgetFault)\b/i;
export function words(value: string, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const clean = value.replace(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/gi, part => part.replaceAll("_", " "));
  return clean.trim() && !jargon.test(clean) && !auditHumanCopy(clean).length && !/\b[a-f0-9]{64}\b/i.test(clean) ? clean : fallback;
}

export class SignInRequired extends Error {}

export class StudioError extends Error {
  constructor(readonly error: ApiErrorEnvelope["error"]) {
    super(words(error.message, "Check the latest values and try again."));
  }
}

export function explain(error: unknown) {
  if (error instanceof SignInRequired) return "Sign in again to continue.";
  return error instanceof StudioError ? error.message : "Couldn’t confirm the result. Check your connection and refresh before trying again.";
}

export function budgetFault(error: unknown): BlueprintBudgetFault | undefined {
  if (!(error instanceof StudioError) || error.error.code !== "blueprint_budget_fault") return;
  const fault = error.error.details as Partial<BlueprintBudgetFault> | undefined;
  if (fault?.rollbackConfirmed === true && typeof fault.blueprintId === "string" && typeof fault.hookOrVerb === "string" &&
    typeof fault.plainRemediation === "string" && ["cpu_fuel", "wasm_memory", "cascade_budget", "timeout"].includes(fault.limitKind ?? "")) {
    return fault as BlueprintBudgetFault;
  }
}

export function studioRequests(baseUrl: string) {
  const root = baseUrl.replace(/\/+$/, "") + "/api/v1";
  let session: Promise<string> | undefined;
  async function read<T>(path: string, init: RequestInit): Promise<T> {
    const res = await fetch(root + path, { credentials: "same-origin", ...init });
    if (res.status === 401 || res.status === 403) {
      session = undefined;
      throw new SignInRequired();
    }
    const body = await res.json();
    if (!res.ok) {
      if (typeof body?.error?.message === "string") throw new StudioError(body.error);
      throw Error("Unexpected response");
    }
    return body;
  }
  async function token() {
    try {
      const value = await read<{ csrfToken: string }>("/auth/session", {});
      if (!value.csrfToken) throw Error("Missing session");
      return value.csrfToken;
    } catch (e) {
      session = undefined;
      throw e;
    }
  }
  return {
    get<T>(path: string, signal?: AbortSignal) {
      return read<T>(path, { signal });
    },
    async write<T>(path: string, body: object, signal?: AbortSignal, method = "POST") {
      const csrf = await (session ??= token());
      if (body instanceof FormData) return read<T>(path,{ method,signal,body,headers:{ "x-rpe-csrf":csrf } });
      return read<T>(path, { method, signal, body: JSON.stringify(body),
        headers: { "content-type": "application/json", "x-rpe-csrf": csrf } });
    },
  };
}

// API §§2, 6 and 11. Only the server can advance an opaque keyset cursor.
export type CollectionPage<T> = T[] | { items: T[]; nextCursor?: string | null };
export function collectionPage<T>(res: CollectionPage<T>) {
  return { items: Array.isArray(res) ? res : res.items, nextCursor: Array.isArray(res) ? null : res.nextCursor ?? null };
}
