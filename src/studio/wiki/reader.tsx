// API §§1.3–1.4, 5–8 and UX §§3.4, 7.4, 8. Share one authenticated
// session across the article, its panels and the editor. A change of viewer
// retires the whole projection, including suggestions and unfinished reads.
import { Dialog } from "../components";
import type { ComponentChildren } from "preact";
import { useEffect, useMemo } from "preact/hooks";
import type { AuthPrincipal, KeysetPageReply, PrincipalKind } from "../../kernel/types";
import { SignInRequired, StudioError, studioRequests, words } from "../workshop/http";
import { PageButtons, ReadStatus, usePages, useRead } from "../workshop/state";

export const enc = encodeURIComponent;
export interface StudioScope {
  worldId: string;
  branchId: string;
  seatId?: string;
  veilOpen: boolean;
  principalKind?: PrincipalKind;
  onNavigate(hash: string): void;
}
export const home = (p: StudioScope, branch = p.branchId) => "#/w/" + enc(p.worldId) + "/b/" + enc(branch);
export const worldPath = (p: StudioScope) => "/worlds/" + enc(p.worldId);
export const branchPath = (p: StudioScope, branch = p.branchId) => worldPath(p) + "/branches/" + enc(branch);
export function query(values: Record<string, string | number | undefined>) {
  const q = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) if (value !== undefined) q.set(name, String(value));
  return q.size ? "?" + q : "";
}

type Session = AuthPrincipal & { csrfToken: string };
function createReader(p: StudioScope, session: Session) {
  const owner = p.seatId !== "seat_player" && session.principalKind === "owner" && (!p.principalKind || p.principalKind === "owner");
  const open = owner && p.veilOpen && session.veilPolicy === "open";
  const seat = owner ? p.seatId : session.seatId;
  function lens(omniscient: boolean, character = seat) {
    const full = open && omniscient;
    const step = full ? undefined : open ? character : seat;
    async function request<T>(path: string, method: string, body?: object, signal?: AbortSignal): Promise<T> {
      const headers = new Headers({ "X-Rpe-Veil": full ? "open" : "down" });
      if (step) headers.set("X-Rpe-Step-Into-Seat", step);
      if (body) {
        if (!session.csrfToken) throw new SignInRequired();
        headers.set("x-rpe-csrf", session.csrfToken);
        headers.set("Content-Type", "application/json");
      }
      const response = await fetch("/api/v1" + path, {
        credentials: "same-origin", signal, method, headers, body: body && JSON.stringify(body),
      });
      if (response.status === 401) throw new SignInRequired();
      const data = await response.json();
      if (!response.ok) {
        if (data?.error?.message) throw new StudioError(data.error);
        throw Error("Invalid reply");
      }
      return data;
    }
    return {
      full, step,
      get: <T,>(path: string, signal: AbortSignal) => request<T>(path, "GET", undefined, signal),
      post: <T,>(path: string, body: object, signal?: AbortSignal, method = "POST") =>
        request<T>(path, method, body, signal),
    };
  }
  return { open, owner, lens, seat };
}
export type Reader = ReturnType<typeof createReader>;
export type Lens = ReturnType<Reader["lens"]>;

export function WithReader({ scope, children }: { scope: StudioScope; children(reader: Reader): ComponentChildren }) {
  const key = JSON.stringify([scope.worldId, scope.branchId, scope.seatId, scope.veilOpen, scope.principalKind]);
  const auth = useRead(signal => studioRequests("").get<Session>("/auth/session", signal), [key]);
  const reader = useMemo(() => auth.data?.authenticated && createReader(scope, auth.data), [auth.data, key]);
  if (!reader) return <ReadStatus {...auth} label="Your view" error={auth.error ?? (auth.data && new SignInRequired())} />;
  return <div key={key}>{children(reader)}</div>;
}

export type Person = { entityId: string; canonicalName: string; humanHandle?: string };
export function CharacterPicker({ scope, reader, selected, choose, label, onPeople }: {
  onPeople?(people: readonly Person[]): void;
  scope: StudioScope; reader: Reader; selected?: string; choose(id: string): void; label: string;
}) {
  const pages = usePages();
  const cast = useRead(signal => reader.lens(true).get<KeysetPageReply<Person>>(
    branchPath(scope) + "/cast" + query({ limit: 100, cursor: pages.cursor }), signal), [reader, pages.cursor]);
  useEffect(() => { if (cast.data) onPeople?.(cast.data.items); }, [cast.data, onPeople]);
  if (!cast.data) return <ReadStatus {...cast} label="Cast" />;
  if (!cast.data.items.length && !pages.previous) return <small>{label} · No cast yet</small>;
  return <div class="row">
    <label>{label} <select value={selected ?? ""} onChange={e => { if (e.currentTarget.value) choose(e.currentTarget.value); }}>
      <option value="">Choose a character</option>
      {cast.data.items.map(p => <option value={p.entityId}>{words(p.canonicalName, "Cast member")}</option>)}
    </select></label>
    <PageButtons {...pages} next={cast.data.nextCursor} />
  </div>;
}

export function ReceiptInspector({ base, lens, id, close }: {
  base: string; lens: Lens; id: string; close(): void;
}) {
  const read = useRead(async signal => lens.full && lens.get<{
    anchor: { text: string; turnSeq: number }; witnesses: unknown[]; horizon: unknown[];
  }>(base + "/epistemics/inspect" + query({ receiptId: id }), signal), [base, id, lens.full]);
  return <Dialog title="Change receipt" close={close}>
    {!lens.full ? <p>This receipt requires the open view.</p> : !read.data ?
      <ReadStatus {...read} label="Receipt" /> : <>
        <strong>Turn {read.data.anchor.turnSeq}</strong>
        <p>{words(read.data.anchor.text, "Story event")}</p>
        <small>{read.data.witnesses.length} witnesses · {read.data.horizon.length} horizons</small>
      </>}
  </Dialog>;
}
