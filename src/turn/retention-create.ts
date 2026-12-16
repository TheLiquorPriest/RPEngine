// Issue only new identities on the installed writer. A page selects a chat,
// never a store, path, session, file identity, attempt or existing alias.
import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { join, relative } from "node:path";
import type { DurablePort } from "rp-harness/contract";
import type { App } from "../app/app";
import { OWNER_ONLY_FILE, OWNER_ONLY_FOLDER } from "../app/disk";
import type { CallAuth } from "../app/routes";
import { TALK_SESSION } from "../assistant/kit";
import { CHATS_FOLDER, JOBS_FOLDER, SESSIONS_FOLDER } from "../tree/layout";
import { SESSION_DATABASE } from "../tree/session-database";
import { authenticated } from "./authority/owner";
import { requireEvidence, same } from "./evidence/scope";
import type { Birth, Creator } from "./retention-creator";

export function placed(app: App, chat: string | null) {
  if (chat === null) return null;
  const part = (s: string) => s && s !== "." && s !== ".." && !/[\\/\0]/.test(s);
  const row = app.db.query<NonNullable<Birth["placement"]>, [string, string, number]>(`
    SELECT t.character,t.folder,c.created,c.seed FROM tree_chat t JOIN chat c ON c.user=t.user AND c.id=t.chat
    WHERE t.user=? AND t.chat=? AND c.deleted IS NULL AND t.deleted IS NULL AND c.source_chat IS NULL
      AND octet_length(t.character)+octet_length(t.folder)+coalesce(octet_length(c.seed),0)<=?`
  ).get(app.auth.owner, chat, app.config.workers.readBytes);
  requireEvidence(chat && row && part(row.character) && part(row.folder), "unavailable");
  return row;
}

type Prepare = {
  disk: DurablePort;
  initialize(item: Birth, current: () => boolean): Promise<void>;
  verify?(added: readonly Birth[]): Promise<void>;
  publish?(): void;
};

async function fresh(app: App, prepare: Prepare, owner: Creator, allowed: () => boolean, chat: string | null,
  session: string, attempt: string, opened?: number): Promise<Birth> {
  const { user } = owner.scope;
  const placement = placed(app, chat);
  const root = app.paths.files;
  const folder = placement ? join(root, CHATS_FOLDER, placement.character, placement.folder)
    : join(root, JOBS_FOLDER, SESSIONS_FOLDER, session);
  const path = join(folder, SESSION_DATABASE);
  const { disk } = prepare;
  requireEvidence(disk && !disk.readOnly && path === await disk.file(chat === null ? { user, session } : { user, chat }), "forbidden");
  requireEvidence(allowed() && lstatSync(root).isDirectory(), "conflict");
  const base = realpathSync(root);
  let parent = root;
  for (const part of relative(root, folder).split("/")) {
    requireEvidence(allowed(), "stale");
    parent = join(parent, part);
    if (!lstatSync(parent, { throwIfNoEntry: false })) await mkdir(parent, { mode: OWNER_ONLY_FOLDER });
    requireEvidence(lstatSync(parent).isDirectory() && realpathSync(parent) === join(base, relative(root, parent)), "conflict");
  }
  requireEvidence(allowed() && owner.valid() && ["", "-wal", "-shm", "-journal"].every(ext =>
    !lstatSync(path + ext, { throwIfNoEntry: false })), "conflict");
  // Reserve the exact inode before Harness initializes it. A failed or
  // interrupted creation leaves an unissued file that cannot be adopted.
  const claim = await open(path, "wx", OWNER_ONLY_FILE);
  const original = await claim.stat({ bigint: true }).finally(() => claim.close());
  let held = true;
  const current = () => {
    if (!held) return false;
    try {
      const now = lstatSync(path, { bigint: true });
      if (allowed() && owner.valid() && now.isFile() && now.nlink === 1n && now.dev === original.dev &&
          now.birthtimeNs === original.birthtimeNs && now.ino === original.ino &&
          realpathSync(path) === join(base, relative(root, path)) && same(placement, placed(app, chat))) return true;
    } catch { /* A missing placement permanently ends this reservation. */ }
    held = false;
    return false;
  };
  const item = { store: randomUUID(), session, chat, catalog: opened === undefined, attempt, placement, members: 1,
    device: String(original.dev), inode: String(original.ino), created: String(original.birthtimeNs), opened };
  try {
    requireEvidence(current() && lstatSync(path).size === 0, "conflict");
    await prepare.initialize(structuredClone(item), current);
    requireEvidence(current() && lstatSync(path).size > 0, "unavailable");
    return item;
  } finally { held = false; }
}

export type SceneOpening = {
  scene: string;
  turn: string;
  current(): boolean;
  open(): { id: string };
};

export async function provision(app: App, prepare: Prepare, owner: Creator, auth: CallAuth, chat: string | null,
  allowed: () => boolean, job?: { session: string; reserve(store: string): void }, scene?: SceneOpening) {
  const { user } = owner.scope;
  const existing = owner.catalog(chat);
  requireEvidence(!existing || existing.chat === chat && existing.catalog, "conflict");
  const at = owner.initial && owner.current();
  requireEvidence(allowed() && authenticated(app, auth) && (!owner.initial || at), "stale");
  requireEvidence(!scene || !job && !existing && chat && scene.current(), "conflict");
  const attempt = existing?.attempt ?? randomUUID();
  const assigned = scene ? undefined : job?.session ?? TALK_SESSION + randomUUID();
  const opened = app.now();
  const catalog = existing ?? await fresh(app, prepare, owner, allowed, chat, randomUUID(), attempt);
  const added = existing ? [] : [catalog];
  const thread = chat === null && assigned !== undefined ? await fresh(app, prepare, owner, allowed, chat, assigned, attempt, opened) : undefined;
  if (thread) added.push(thread);
  await prepare.verify?.(added);
  prepare.publish?.();
  const session = await app.writes.run(db => {
    requireEvidence(allowed() && authenticated(app, auth) && owner.valid() && same(placed(app, chat), catalog.placement)
      && same(owner.catalog(chat), existing), "stale");
    let session = assigned;
    if (scene) {
      requireEvidence(!existing && chat && scene.current(), "stale");
      session = scene.open().id;
      requireEvidence(session && db.query("SELECT 1 FROM session WHERE user=? AND id=? AND chat=? AND scene=? AND opened_by=? AND closed_by IS NULL")
        .get(user, session, chat, scene.scene, scene.turn), "conflict");
      catalog.first = { session, scene: scene.scene, openedBy: scene.turn };
    }
    requireEvidence(session, "conflict");
    if (!scene && !job) db.run("INSERT INTO talk(user,id,chat,opened) VALUES(?,?,?,?)", [user, session, chat, opened]);
    owner.publish(at, added, thread ? undefined : { catalog, session, opened });
    job?.reserve(thread?.store ?? catalog.store);
    return session;
  });
  return { session, store: thread?.store ?? catalog.store, attempt };
}
