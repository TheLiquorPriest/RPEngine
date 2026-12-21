// UX §§3.1–3.2, 9.3 and API §§1–2, 11. Navigation carries dropped files in memory only.
import { studioRequests, StudioError, SignInRequired } from "../workshop/http";
import type { Voice } from "../tokens";

export type Navigate = (hash: string, files?: readonly File[]) => void;
export interface LibraryProps {
  client?: LibraryClient;
  onNavigate: Navigate;
}
export interface Starter { starterId: string; title: string; tagline: string; surfaceVoice: Voice }
export interface Opening {
  openingId: string;
  label: string;
  modePreset: "play" | "table" | "showrun" | "workshop" | "solo_play" | "vtt_table" | "book_showrun" | "world_forge";
}
export interface World {
  worldId: string;
  title: string;
  surfaceVoice: Voice;
  defaultPostureMode?: "solo_play" | "vtt_table" | "book_showrun" | "world_forge";
  updatedAt: number;
  archived: boolean;
  entityCount: number;
  placeCount: number;
  castCount: number;
  activeBranchCount: number;
  openings: Opening[];
}
export interface Destination { worldId: string; branchId: string }
export interface Branch extends Destination { label: string; disposition: string; parentBranchId?: string }
export interface Job { jobId: string; title?: string; purpose?: string; status: string; worldTitle?: string }
export interface InvitePreview { worldTitle: string; characterName: string }
export interface JoinedSeat extends Destination { authenticated: boolean; principalKind: "seat_player"; seatId: string }
export const enc = encodeURIComponent;
export const destination = ({ worldId, branchId }: Destination, path = "play") =>
  "#/w/" + enc(worldId) + "/b/" + enc(branchId) + "/" + path;

export interface LibraryClient extends ReturnType<typeof studioRequests> {
  redeem(token: string): Promise<JoinedSeat>;
  importWorld(file: File): Promise<Destination>;
  exportWorld(worldId: string): string;
}

export function createHttpLibraryClient(baseUrl = ""): LibraryClient {
  const http = studioRequests(baseUrl);
  const root = baseUrl.replace(/\/+$/, "") + "/api/v1";
  async function post<T>(path: string, headers: HeadersInit, body: BodyInit): Promise<T> {
    const response = await fetch(root + path, { method: "POST", credentials: "same-origin", headers, body });
    if (response.status === 401 || response.status === 403) throw new SignInRequired();
    const data = await response.json();
    if (!response.ok) throw new StudioError(data.error);
    return data;
  }
  return {
    ...http,
    redeem: token => post("/auth/join/" + enc(token), { "content-type": "application/json" }, "{}"),
    exportWorld: id => root + "/worlds/" + enc(id) + "/export",
    async importWorld(file) {
      const { csrfToken } = await http.get<{ csrfToken: string }>("/auth/session");
      return post("/worlds/import", { "x-rpe-csrf": csrfToken, "content-type": "application/octet-stream" }, file);
    },
  };
}

// API §§1.3, 2. Array replies use one look-ahead row. A server cursor is
// opaque and always refers to the entire page, including its last item.
type Collection<T> = T[] | { items: T[]; nextCursor: string | null };
type Read = Pick<LibraryClient, "get">;
export async function collectionPage<T>(client: Read, path: string, size: number, cursor: string | undefined,
  signal: AbortSignal, key: (item: T) => string) {
  const params = new URLSearchParams({ limit: String(size + 1) });
  if (cursor) params.set("cursor", cursor);
  const result = await client.get<Collection<T>>(path + "?" + params, signal);
  return Array.isArray(result) ? { items: result.slice(0, size),
    nextCursor: result.length > size ? key(result[size - 1]) : null } : result;
}

export async function allPages<T>(client: Read, path: string, signal: AbortSignal) {
  const items: T[] = [];
  const seen = new Set<string>();
  let url = path;
  for (;;) {
    signal.throwIfAborted();
    const page = await client.get<Collection<T>>(url, signal);
    items.push(...(Array.isArray(page) ? page : page.items));
    if (Array.isArray(page) || !page.nextCursor) return items;
    if (seen.has(page.nextCursor)) throw Error("Repeated page");
    seen.add(page.nextCursor);
    url = path + (path.includes("?") ? "&" : "?") + "cursor=" + enc(page.nextCursor);
  }
}
