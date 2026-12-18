// Who may call RPE (plan §4.4, §16; Appendix B's `provider_key` and `page_token`), on PostgreSQL.
// Three keys are given out, each random, shown once and kept only as its SHA-256: the provider key
// Lumiverse sends on RPE's connection, kept in `provider_key`; and the light extension's registration
// and the web UI's token, kept in `page_token` with who made them and when they end. Every key and
// token is kept under the user it was made for. Nothing here switches anything that runs a command.

import { createHash, randomBytes } from "node:crypto";
import type { PgDb, PgQueryable } from "../store/postgres";
import type { WriteQueue } from "./database";
import type { Access, CallAuth, CallCredential } from "./routes";

export type KeyKind = "provider" | "extension" | "web";

/** Each kind's keys begin alike, so a user can tell which one they hold. */
export const KEY_PREFIXES: Readonly<Record<KeyKind, string>> = Object.freeze({ provider: "rpe_", extension: "rpx_", web: "rpw_" });
const PAGE_TOKEN_PREFIX = "rpp_";

/** A key as it is made: shown this once. */
export interface MadeKey {
  kind: KeyKind;
  key: string;
  last4: string;
  made: number;
  /** When it runs out; null: it has no end. */
  ends: number | null;
}

/** A key in force, as it may be shown: never the key. */
export interface KeyFacts {
  kind: KeyKind;
  last4: string | null;
  made: number;
  /** When the key runs out; null: it has no end. */
  ends: number | null;
  /** The provider key RPE took from today's connection at the swap. */
  taken: boolean;
}

export interface PageToken {
  token: string;
  user: string;
  expires: number;
}

/** Who made a token, as `page_token` keeps it. */
export type TokenMaker = "extension" | "command line" | "web shell" | "mcp server" | "rpe start";

/** The clients that sign in to RPE and are given a session. */
export const CLIENTS = ["web shell", "command line", "mcp server"] as const satisfies readonly TokenMaker[];
export type Client = (typeof CLIENTS)[number];

/** The kinds of token `page_token` holds. */
export type TokenKind = "page" | "web" | "extension";

/** Why RPE does not open its database, or write anything, before the install has named its user (R-179). */
export const NO_OWNER = "RPE belongs to no Lumiverse user yet, so nothing was written: `rpe up` names the user it belongs to.";

export class AuthRefused extends Error {
  override name = "AuthRefused";

  constructor(
    readonly status: 403 | 503,
    message: string,
  ) {
    super(message);
  }
}

/** What is kept of a key or a token. */
export function secretHash(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/** A new key of `kind`, not yet in force. */
export function newKeyText(kind: KeyKind): string {
  return `${KEY_PREFIXES[kind]}${randomBytes(32).toString("hex")}`;
}

/** Who makes each key RPE gives out, as `page_token` says it. */
const MAKER: Readonly<Record<"web" | "extension", TokenMaker>> = { web: "command line", extension: "rpe start" };

/** Puts a key of `kind` for `user` in force and retires the previous one. Runs inside a transaction. */
export async function insertKey(
  db: PgQueryable,
  user: string,
  kind: KeyKind,
  now: number,
  key: string = newKeyText(kind),
  webKeyMs: number | null = null,
): Promise<MadeKey> {
  const hash = secretHash(key);
  if (kind === "provider") {
    await db.run('DELETE FROM provider_key WHERE "user" = $1', [user]);
    await db.run(
      'INSERT INTO provider_key ("user", hash, last4, made, taken) VALUES ($1, $2, $3, $4, 0)',
      [user, hash, key.slice(-4), now],
    );
    return { kind, key, last4: key.slice(-4), made: now, ends: null };
  }
  const ends = keyEnds(kind, now, webKeyMs);
  await db.run('DELETE FROM page_token WHERE "user" = $1 AND kind = $2', [user, kind]);
  await db.run(
    'INSERT INTO page_token (hash, "user", kind, made_by, made, expires) VALUES ($1, $2, $3, $4, $5, $6)',
    [hash, user, kind, MAKER[kind], now, ends],
  );
  return { kind, key, last4: key.slice(-4), made: now, ends };
}

/** Puts in force for `user` a taken provider key hash paired with `models`. Runs inside a transaction. */
export async function takeKeyHash(
  db: PgQueryable,
  user: string,
  hash: string,
  models: readonly string[],
  now: number,
): Promise<void> {
  await db.run('DELETE FROM provider_key WHERE "user" = $1 AND taken = 0 AND hash <> $2', [user, hash]);
  const before = await db.get<{ models: string | null }>(
    'SELECT models FROM provider_key WHERE "user" = $1 AND hash = $2',
    [user, hash],
  );
  const paired = JSON.stringify([...new Set([...modelsOf(before?.models ?? null), ...models])]);
  await db.run(
    'INSERT INTO provider_key ("user", hash, last4, made, taken, models) VALUES ($1, $2, \'\', $3, 1, $4) ON CONFLICT (hash) DO UPDATE SET models = EXCLUDED.models',
    [user, hash, now, paired],
  );
}

/** A provider key's paired model names as its row keeps them (a JSON list); none where it names none. */
function modelsOf(kept: string | null): string[] {
  if (kept === null) return [];
  try {
    const list: unknown = JSON.parse(kept);
    return Array.isArray(list) ? list.filter((m): m is string => typeof m === "string") : [];
  } catch {
    return [];
  }
}

/** Whether `user`'s provider key is one taken from a prior connection at the swap. */
export async function providerKeyTaken(db: PgQueryable, user: string): Promise<boolean> {
  const row = await db.get<{ n: number }>(
    'SELECT count(*) AS n FROM provider_key WHERE "user" = $1 AND taken = 1',
    [user],
  );
  return (row?.n ?? 0) !== 0;
}

/** `user`'s key of each kind in force: never a key's text. */
export async function currentKeys(db: PgQueryable, user: string): Promise<KeyFacts[]> {
  const provider = await db.all<{ last4: string; made: number; taken: number }>(
    'SELECT last4, made, taken FROM provider_key WHERE "user" = $1 ORDER BY made ASC, hash ASC',
    [user],
  );
  const tokens = await db.all<{ kind: "web" | "extension"; made: number; expires: number | null }>(
    'SELECT kind, made, expires FROM page_token WHERE "user" = $1 AND kind IN (\'web\', \'extension\') ORDER BY kind ASC',
    [user],
  );
  return [
    ...provider.map((k): KeyFacts => ({ kind: "provider", last4: k.taken === 1 ? null : k.last4, made: k.made, ends: null, taken: k.taken === 1 })),
    ...tokens.map((k): KeyFacts => ({ kind: k.kind, last4: null, made: k.made, ends: k.expires, taken: false })),
  ].sort((a, b) => a.kind.localeCompare(b.kind));
}

/** A page token for `user`, holding for `ttlMs`; expired page tokens are pruned in the same write. */
export async function insertPageToken(
  db: PgQueryable,
  user: string,
  by: TokenMaker,
  ttlMs: number,
  now: number,
): Promise<PageToken> {
  const token = `${PAGE_TOKEN_PREFIX}${randomBytes(32).toString("hex")}`;
  await db.run("DELETE FROM page_token WHERE kind = 'page' AND expires <= $1", [now]);
  await db.run(
    'INSERT INTO page_token (hash, "user", kind, made_by, made, expires) VALUES ($1, $2, \'page\', $3, $4, $5)',
    [secretHash(token), user, by, now, now + ttlMs],
  );
  return { token, user, expires: now + ttlMs };
}

/** The credential a request carries as `Authorization: Bearer …`; null when it carries none. */
export function bearerOf(request: Request): string | null {
  return /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
}

export interface AuthDeps {
  db: PgDb;
  writes: WriteQueue;
  /** The Lumiverse user this RPE belongs to: RPE opens for no one before the install names him. */
  owner: string;
  now: () => number;
  pageTokenMs: number;
  /** How long a session of a client holds (`auth.webSessionMinutes`). */
  sessionMs: number;
  /** How long the web UI's key holds after it is made (`auth.webKeyDays`); null: it has no end. */
  webKeyMs: number | null;
}

/** When a key runs out: only the web UI's key does, `webKeyMs` after it was made; null where it has no end. */
export function keyEnds(kind: KeyKind, made: number, webKeyMs: number | null): number | null {
  return kind === "web" && webKeyMs !== null ? made + webKeyMs : null;
}

interface TokenRow {
  user: string;
  kind: TokenKind;
  made_by: TokenMaker;
  expires: number | null;
}

// Mount-scoped observer binding minted page tokens to this live Auth instance.
// Proofs are only recorded once the PostgreSQL transaction commits and are cross-checked
// against the live `page_token` row so revoked/expired tokens never verify.
type PageIssues = { db: PgDb; salt: string; proofs: Map<string, string>; verifiedOnly: boolean };
const issues = new WeakMap<Auth, PageIssues>();

function issueProof(mount: PageIssues, hash: string, user: string, by: string, made: number, expires: number): string {
  return secretHash(JSON.stringify([mount.salt, hash, user, by, made, expires]));
}

export function observePageIssues(auth: Auth, db: PgDb, verifiedOnly = false) {
  const current: PageIssues = { db, salt: randomBytes(32).toString("hex"), proofs: new Map(), verifiedOnly };
  issues.set(auth, current);
  return async (credential: CallCredential, now: number): Promise<boolean> => {
    if (credential.kind !== "page" || issues.get(auth) !== current) return false;
    const expectedProof = current.proofs.get(credential.hash);
    if (!expectedProof) return false;
    const page = await db.get<{ made_by: string; made: number; expires: number }>(
      'SELECT made_by, made, expires FROM page_token WHERE hash = $1 AND "user" = $2 AND kind = \'page\'',
      [credential.hash, auth.owner],
    );
    if (!page) {
      current.proofs.delete(credential.hash);
      return false;
    }
    return page.made_by === credential.madeBy
      && page.expires === credential.until
      && page.made <= now
      && now < page.expires
      && expectedProof === issueProof(current, credential.hash, auth.owner, page.made_by, page.made, page.expires);
  };
}

/** The server's checks. Every check reads PostgreSQL so keys made or retired take effect immediately. */
export class Auth {
  constructor(private readonly deps: AuthDeps) {}

  get owner(): string {
    return this.deps.owner;
  }

  /** Whether `presented` is the key of `kind` in force and in time, made for the user this RPE belongs to. */
  async holds(kind: KeyKind, presented: string | null): Promise<boolean> {
    if (presented === null || presented === "") return false;
    const hash = secretHash(presented);
    if (kind === "provider") {
      const row = await this.deps.db.get<{ n: number }>(
        'SELECT count(*) AS n FROM provider_key WHERE "user" = $1 AND hash = $2',
        [this.deps.owner, hash],
      );
      return (row?.n ?? 0) > 0;
    }
    const row = await this.deps.db.get<{ expires: number | null }>(
      'SELECT expires FROM page_token WHERE "user" = $1 AND hash = $2 AND kind = $3',
      [this.deps.owner, hash, kind],
    );
    return row !== null && (row.expires === null || row.expires > this.deps.now());
  }

  /** The model names the provider key `presented` opens a request for, or null where it is no provider key of this RPE's. */
  async providerModels(presented: string | null, configured: readonly string[]): Promise<string[] | null> {
    if (presented === null || presented === "") return null;
    const hash = secretHash(presented);
    const rows = await this.deps.db.all<{ hash: string; models: string | null }>(
      'SELECT hash, models FROM provider_key WHERE "user" = $1',
      [this.deps.owner],
    );
    const row = rows.find((r) => r.hash === hash);
    if (row === undefined) return null;
    if (row.models !== null) return modelsOf(row.models);
    const paired = new Set(rows.flatMap((r) => modelsOf(r.models)));
    return configured.filter((m) => !paired.has(m));
  }

  /** Makes a key of `kind`, retiring the one before it. */
  makeKey(kind: KeyKind): Promise<MadeKey> {
    return this.deps.writes.run(
      (tx) => insertKey(tx, this.deps.owner, kind, this.deps.now(), undefined, this.deps.webKeyMs),
      `a new ${kind} key`,
    );
  }

  private async mint(by: TokenMaker, ttl: number, label: string, verified?: PageIssues): Promise<PageToken> {
    const mount = issues.get(this);
    const { owner } = this.deps;
    const { page, made, observed } = await this.deps.writes.run(async (tx) => {
      const madeAt = this.deps.now();
      const created = await insertPageToken(tx, owner, by, ttl, madeAt);
      const isObserved = mount !== undefined
        && mount.db === this.deps.db
        && issues.get(this) === mount
        && owner === this.owner
        && (!mount.verifiedOnly || mount === verified)
        ? mount
        : undefined;
      return { page: created, made: madeAt, observed: isObserved };
    }, label);
    if (observed) {
      const hash = secretHash(page.token);
      observed.proofs.set(hash, issueProof(observed, hash, page.user, by, made, page.expires));
    }
    return page;
  }

  /** A page token for `user`, refused unless `user` is the one this RPE belongs to. */
  async mintPageToken(user: string, by: TokenMaker): Promise<PageToken> {
    if (user !== this.deps.owner) {
      throw new AuthRefused(403, "Page tokens are made only for the Lumiverse user this RPE belongs to.");
    }
    return this.mint(by, this.deps.pageTokenMs, "a page token", by === "extension" ? issues.get(this) : undefined);
  }

  /** A session for `client` traded for a printed web token or Lumiverse sign-in. */
  async mintSession(client: Client): Promise<PageToken> {
    return this.mint(client, this.deps.sessionMs, "a session");
  }

  verifyingSession(client: Client) {
    const mount = issues.get(this);
    return () => this.mint(client, this.deps.sessionMs, "a session", mount);
  }

  /** Ends the session by its hash: it opens nothing from now on. */
  async endSession(hash: string): Promise<void> {
    await this.deps.writes.run(
      (tx) => tx.run('DELETE FROM page_token WHERE hash = $1 AND "user" = $2 AND kind = \'page\'', [hash, this.deps.owner]),
      "ending a session",
    );
    issues.get(this)?.proofs.delete(hash);
  }

  /** The user a page's credential stands for, or null. */
  async pageUser(presented: string | null): Promise<string | null> {
    if (presented === null || presented === "") return null;
    const cred = await this.pageCredential(secretHash(presented));
    return cred === null ? null : this.deps.owner;
  }

  /** When a page's credential runs out (null: no end), or false when no longer valid. */
  async holdOf(hash: string): Promise<number | null | false> {
    const credential = await this.pageCredential(hash);
    return credential === null ? false : credential.until;
  }

  /** What auth answers for a call to a route of `access` that came on `listener` carrying `presented`. */
  async answer(access: Access, presented: string | null, listener: CallAuth["listener"]): Promise<CallAuth | null> {
    const user = this.deps.owner;
    if (listener === "command" || access === "public" || access === "command") {
      return { user, access, listener, credential: null };
    }
    if (presented === null || presented === "") return null;
    const hash = secretHash(presented);
    const credential = access === "page"
      ? await this.pageCredential(hash)
      : access === "extension"
        ? await this.tokenCredential(hash, "extension")
        : await this.providerCredential(hash);
    return credential === null ? null : { user, access, listener, credential };
  }

  private async pageCredential(hash: string): Promise<CallCredential | null> {
    const token = await this.tokenRow(hash);
    return token === null || token.kind === "extension" ? null : { kind: token.kind, hash, madeBy: token.made_by, until: token.expires };
  }

  private async tokenCredential(hash: string, kind: TokenKind): Promise<CallCredential | null> {
    const token = await this.tokenRow(hash);
    return token === null || token.kind !== kind ? null : { kind, hash, madeBy: token.made_by, until: token.expires };
  }

  private async providerCredential(hash: string): Promise<CallCredential | null> {
    const held = await this.deps.db.get<{ n: number }>(
      'SELECT count(*) AS n FROM provider_key WHERE "user" = $1 AND hash = $2',
      [this.deps.owner, hash],
    );
    return (held?.n ?? 0) > 0 ? { kind: "provider", hash, madeBy: null, until: null } : null;
  }

  private async tokenRow(hash: string): Promise<TokenRow | null> {
    const token = await this.deps.db.get<TokenRow>(
      'SELECT "user", kind, made_by, expires FROM page_token WHERE hash = $1',
      [hash],
    );
    if (token === null || token.user !== this.deps.owner) return null;
    return token.expires === null || token.expires > this.deps.now() ? token : null;
  }
}
