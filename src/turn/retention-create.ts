// Issue only new identities on the installed writer. A page selects a chat,
// never a store, path, session, file identity, attempt or existing alias.
import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { join, relative } from "node:path";
import type { App } from "../app/app";
import { OWNER_ONLY_FILE, OWNER_ONLY_FOLDER } from "../app/disk";
import type { CallAuth } from "../app/routes";
import { TALK_SESSION } from "../assistant/kit";
import { CHATS_FOLDER, JOBS_FOLDER, SESSIONS_FOLDER } from "../tree/layout";
import { SESSION_DATABASE } from "../tree/session-database";
import { authenticated } from "./authority/owner";
import { requireEvidence, same } from "./evidence/scope";
import type { Turns } from "./lane";
import type { Birth, Creator } from "./retention-creator";

function placed(app: App, chat: string | null) {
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

async function fresh(app: App, turns: Turns, owner: Creator, chat: string | null,
  session: string, attempt: string, opened?: number): Promise<Birth> {
  const { user } = owner.scope;
  const placement = placed(app, chat);
  const root = app.paths.files;
  const folder = placement ? join(root, CHATS_FOLDER, placement.character, placement.folder)
    : join(root, JOBS_FOLDER, SESSIONS_FOLDER, session);
  const path = join(folder, SESSION_DATABASE);
  const disk = turns.env.durable;
  requireEvidence(disk && !disk.readOnly && path === await disk.file(chat === null ? { user, session } : { user, chat }), "forbidden");
  requireEvidence(lstatSync(root).isDirectory(), "conflict");
  const base = realpathSync(root);
  let parent = root;
  for (const part of relative(root, folder).split("/")) {
    parent = join(parent, part);
    if (!lstatSync(parent, { throwIfNoEntry: false })) await mkdir(parent, { mode: OWNER_ONLY_FOLDER });
    requireEvidence(lstatSync(parent).isDirectory() && realpathSync(parent) === join(base, relative(root, parent)), "conflict");
  }
  requireEvidence(owner.valid() && ["", "-wal", "-shm", "-journal"].every(ext =>
    !lstatSync(path + ext, { throwIfNoEntry: false })), "conflict");
  // Reserve the exact inode before Harness initializes it. A failed or
  // interrupted creation leaves an unissued file that cannot be adopted.
  const claim = await open(path, "wx", OWNER_ONLY_FILE);
  const original = await claim.stat({ bigint: true }).finally(() => claim.close());
  const check = () => {
    const now = lstatSync(path, { bigint: true });
    requireEvidence(owner.valid() && now.isFile() && now.nlink === 1n && now.dev === original.dev && now.birthtimeNs === original.birthtimeNs &&
      now.ino === original.ino && realpathSync(path) === join(base, relative(root, path)) &&
      same(placement, placed(app, chat)), "stale");
  };
  check();
  const subscription = await turns.harness.watches.watchTaskGraph({ user, chat: chat ?? undefined, session }, () => {});
  await subscription.stop();
  check();
  requireEvidence(lstatSync(path).size > 0, "unavailable");
  return { store: randomUUID(), session, chat, catalog: opened === undefined, attempt, placement, members: 1,
    device: String(original.dev), inode: String(original.ino), created: String(original.birthtimeNs), opened };
}

export async function alias(app: App, owner: Creator, auth: CallAuth, chat: string,
  current: () => boolean) {
  const at = owner.current();
  const catalog = owner.catalog(chat);
  const { user } = owner.scope;
  const session = TALK_SESSION + randomUUID();
  requireEvidence(current() && authenticated(app, auth) && at && catalog && catalog.chat === chat, "forbidden");
  await app.writes.run(db => {
    requireEvidence(current() && authenticated(app, auth) && same(placed(app, chat), catalog.placement), "stale");
    const opened = app.now();
    db.run("INSERT INTO talk(user,id,chat,opened) VALUES(?,?,?,?)", [user, session, chat, opened]);
    owner.publish(at, [], { catalog, session, opened });
  });
  return { session, store: catalog.store, attempt: catalog.attempt };
}

export async function provision(app: App, turns: Turns, owner: Creator, auth: CallAuth, chat: string | null,
  allowed: () => boolean) {
  const { user } = owner.scope;
  const existing = owner.catalog(chat);
  if (existing && chat !== null) return await alias(app, owner, auth, chat, allowed);
  const at = owner.initial;
  const attempt = existing?.attempt ?? randomUUID(), session = TALK_SESSION + randomUUID();
  const opened = app.now();
  const catalog = existing ?? await fresh(app, turns, owner, chat, randomUUID(), attempt);
  const added = existing ? [] : [catalog];
  const thread = chat === null ? await fresh(app, turns, owner, chat, session, attempt, opened) : undefined;
  if (thread) added.push(thread);
  await app.writes.run(db => {
    requireEvidence(allowed() && owner.valid() && same(placed(app, chat), catalog.placement), "stale");
    db.run("INSERT INTO talk(user,id,chat,opened) VALUES(?,?,?,?)", [user, session, chat, opened]);
    owner.publish(at, added, thread ? undefined : { catalog, session, opened });
  });
  return { session, store: thread?.store ?? catalog.store, attempt };
}
