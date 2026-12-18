// Pictures drawn and kept during a turn (`4.107`): extracting kept and paid-and-lost pictures
// from trace records and `turn_told`, resolving safe authenticated serving routes, and verifying
// kept files via `FilesPort.readBytes` without exposing arbitrary files.

import type { FilesPort } from "rp-harness/contracts";
import type { AgentRef, PictureKept, Release, Scope, TraceRecord } from "../app/host-contracts";
import { isRecord } from "../shared/json";
import { safePictureMime } from "../shared/picture-failures";

/** One picture kept in a turn as exposed to Turn UI and download route matching. */
export interface KeptTurnPicture {
  path: string;
  sub: string;
  route: string;
  mimeType: string;
  bytes: number;
  width?: number;
  height?: number;
  connection?: string;
  model?: string;
  prompt?: string;
  said?: string;
  by?: AgentRef;
  callId: string;
  at: number;
  forReply: boolean;
  missing: boolean;
  scope: Scope;
}

/** One paid-for or recorded picture that was not kept cleanly on disk. */
export interface LostTurnPicture {
  callId: string;
  connection: string;
  model: string;
  count: number;
  reason: "not_kept" | "unkept" | "missing_file";
  detail?: string;
  path?: string;
  at: number;
}

export interface TurnPictureInventory {
  kept: KeptTurnPicture[];
  lost: LostTurnPicture[];
}

/** Validates a relative path tail from `/api/v1/chats/:chat/turns/:turn/pictures/*`, rejecting traversal or malformed segments. */
export function cleanPicturePath(rest: string): string | null {
  const normalized = rest.replace(/^\/+/, "");
  if (normalized === "" || normalized.includes("\0") || normalized.includes("\\")) return null;
  const segments = normalized.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
  return segments.join("/");
}

/** Computes the route sub-path and full authenticated URL for a turn picture. */
export function pictureRouteOf(chat: string, turn: string, path: string, folder: string | null): { sub: string; route: string } {
  const sub = (folder !== null && path.startsWith(folder) ? path.slice(folder.length) : path).replace(/^\/+/, "");
  const encodedSub = sub
    .split("/")
    .filter((s) => s !== "")
    .map(encodeURIComponent)
    .join("/");
  return {
    sub,
    route: `/api/v1/chats/${encodeURIComponent(chat)}/turns/${encodeURIComponent(turn)}/pictures/${encodedSub}`,
  };
}

/** Reads `PictureKept` and `Release` records from `turn_told` rows of a turn. */
export function picturesToldIn(rows: readonly { kind: string; body: unknown; at: number }[]): {
  kept: { picture: PictureKept; at: number }[];
  released: Release | null;
} {
  const kept: { picture: PictureKept; at: number }[] = [];
  let released: Release | null = null;
  for (const row of rows) {
    if (row.kind === "picture" && isRecord(row.body) && typeof row.body.path === "string" && typeof row.body.mimeType === "string") {
      kept.push({ picture: row.body as unknown as PictureKept, at: row.at });
    } else if (row.kind === "released" && isRecord(row.body) && typeof row.body.length === "number") {
      released = row.body as unknown as Release;
    }
  }
  return { kept, released };
}

/**
 * Extracts every picture drawn or kept in a turn from its trace records and `turn_told`, flagging:
 * - any `picture_drawn` with no matching `picture_kept` after it (`not_kept`),
 * - any `picture_kept.unkept` (`unkept`), and
 * - optionally checking kept files on disk via `files.readBytes` to flag `missing_file`.
 */
export async function collectTurnPictures(options: {
  chat: string;
  turn: string;
  primaryScope: Scope;
  primaryFolder: string | null;
  records: readonly TraceRecord[];
  toldRows: readonly { kind: string; body: unknown; at: number }[];
  files?: FilesPort;
  verifyFiles?: boolean;
}): Promise<TurnPictureInventory> {
  const { chat, turn, primaryScope, primaryFolder, records, toldRows, files, verifyFiles = true } = options;
  const told = picturesToldIn(toldRows);
  const toldByPath = new Map<string, { picture: PictureKept; at: number }>();
  for (const entry of told.kept) toldByPath.set(entry.picture.path, entry);

  const drawnByKey = new Map<string, { callId: string; connection: string; model: string; pictures: number; said?: string; at: number }>();
  const pendingDrawn = new Map<string, { callId: string; connection: string; model: string; pictures: number; at: number }>();
  const keptByPath = new Map<string, KeptTurnPicture>();
  const lost: LostTurnPicture[] = [];
  let released: Release | null = told.released;

  for (const record of records) {
    const ev = record.event;
    if (ev.kind === "picture_drawn") {
      const key = `${record.run}:${ev.callId}`;
      const meta = { callId: ev.callId, connection: ev.connection, model: ev.model, pictures: ev.pictures, ...(ev.said !== undefined ? { said: ev.said } : {}), at: record.at };
      drawnByKey.set(key, meta);
      pendingDrawn.set(key, { callId: ev.callId, connection: ev.connection, model: ev.model, pictures: ev.pictures, at: record.at });
    } else if (ev.kind === "picture_kept") {
      const key = `${record.run}:${ev.callId}`;
      pendingDrawn.delete(key);
      const drawn = drawnByKey.get(key);
      for (const item of ev.kept) {
        const toldMeta = toldByPath.get(item.path)?.picture;
        const { sub, route } = pictureRouteOf(chat, turn, item.path, primaryFolder);
        const connection = drawn?.connection ?? toldMeta?.connection;
        const model = drawn?.model ?? toldMeta?.model;
        const said = drawn?.said;
        const prompt = toldMeta?.prompt;
        const by = toldMeta?.by ?? record.agent;
        keptByPath.set(item.path, {
          path: item.path,
          sub,
          route,
          mimeType: item.mimeType,
          bytes: item.bytes,
          ...(item.width !== undefined ? { width: item.width } : {}),
          ...(item.height !== undefined ? { height: item.height } : {}),
          ...(connection !== undefined ? { connection } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(prompt !== undefined ? { prompt } : {}),
          ...(said !== undefined ? { said } : {}),
          ...(by !== undefined ? { by } : {}),
          callId: ev.callId,
          at: record.at,
          forReply: item.reply,
          missing: false,
          scope: primaryScope,
        });
      }
      if (ev.unkept !== undefined && ev.unkept.pictures > 0) {
        lost.push({
          callId: ev.callId,
          connection: drawn?.connection ?? "unknown",
          model: drawn?.model ?? "unknown",
          count: ev.unkept.pictures,
          reason: "unkept",
          detail: ev.unkept.reason,
          at: record.at,
        });
      }
    } else if (ev.kind === "released") {
      if ((ev.release.pictures?.length ?? 0) > 0 || released === null) released = ev.release;
    }
  }

  for (const dropped of pendingDrawn.values()) {
    lost.push({
      callId: dropped.callId,
      connection: dropped.connection,
      model: dropped.model,
      count: dropped.pictures,
      reason: "not_kept",
      detail: "A picture draw was paid for, but no picture file was kept afterward.",
      at: dropped.at,
    });
  }

  for (const { picture, at } of told.kept) {
    if (keptByPath.has(picture.path)) continue;
    const { sub, route } = pictureRouteOf(chat, turn, picture.path, primaryFolder);
    keptByPath.set(picture.path, {
      path: picture.path,
      sub,
      route,
      mimeType: picture.mimeType,
      bytes: picture.bytes,
      ...(picture.width !== undefined ? { width: picture.width } : {}),
      ...(picture.height !== undefined ? { height: picture.height } : {}),
      connection: picture.connection,
      model: picture.model,
      prompt: picture.prompt,
      by: picture.by,
      callId: picture.callId,
      at,
      forReply: picture.reply,
      missing: false,
      scope: primaryScope,
    });
  }

  if (released !== null) {
    const replySet = new Set(released.pictures ?? []);
    for (const pic of keptByPath.values()) pic.forReply = replySet.has(pic.path);
  }

  const kept = [...keptByPath.values()];
  if (verifyFiles && files !== undefined && kept.length > 0) {
    await Promise.all(
      kept.map(async (pic) => {
        const read = await files.readBytes!(pic.scope, pic.path).catch(() => null);
        if (read === null || read.status !== "bytes") {
          pic.missing = true;
          lost.push({
            callId: pic.callId,
            connection: pic.connection ?? "unknown",
            model: pic.model ?? "unknown",
            count: 1,
            reason: "missing_file",
            detail: "The picture file was recorded as kept, but is missing or unreadable.",
            path: pic.path,
            at: pic.at,
          });
          return;
        }
        const verified = safePictureMime(read.data, pic.mimeType);
        if (verified !== null) pic.mimeType = verified;
        pic.bytes = read.size;
      }),
    );
  }

  return { kept, lost };
}
