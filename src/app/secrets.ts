// The secrets file (plan §4.5, §16): the model layer's keys and sign-ins, the values of connections'
// headers, and whatever else an area must keep secret (the Lumiverse session the adapter signs in
// with), each as a part under a name of its own. It is readable by its owner alone, in a folder only
// its owner may enter, outside the file tree agents see, and never sent to a page. Each part is
// written whole, one write after another, and the file is replaced in one step.

import { type BigIntStats, fstatSync, lstatSync, readSync, renameSync } from "node:fs";
import { open } from "node:fs/promises";
import type { JsonValue } from "../shared/json";
import { isRecord } from "../shared/json";
import { OneAtATime, OWNER_ONLY_FILE, readText, writeWhole } from "./disk";

const FORMAT = 1;

type Observation = { path: string; part: string; file: BigIntStats };

function sameFile(a: BigIntStats, b: BigIntStats | undefined) {
  return b?.isFile() && b.nlink === 1n && a.dev === b.dev && a.ino === b.ino &&
    a.size === b.size && a.ctimeNs === b.ctimeNs;
}

const at = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const held = (fd: number) => fstatSync(fd, { bigint: true });

// Check the staged bytes through the original descriptor. Keep only metadata
// across writes, and never put a value in a failure or an observation.
function matches(fd: number, data: Buffer) {
  const block = Buffer.alloc(4096);
  try {
    for (let i = 0; i < data.length;) {
      const n = readSync(fd, block, 0, Math.min(block.length, data.length - i), i);
      if (!n || !data.subarray(i, i + n).equals(block.subarray(0, n))) return false;
      i += n;
    }
    return true;
  } finally { block.fill(0); }
}

export class SecretsFile {
  readonly #observations = new Set<Observation>();
  private readonly writes = new OneAtATime();

  constructor(readonly path: string) {}

  /** Follows one already verified part only through our own unrelated writes. */
  observe(part: string, expected: string) {
    const path = this.path;
    const file = at(path);
    if (!file?.isFile() || file.nlink !== 1n ||
        [file.dev, file.ino, file.ctimeNs, file.size].join("/") !== expected) throw Error("unavailable");
    const item = { path, part, file };
    this.#observations.add(item);
    const close = () => { this.#observations.delete(item); };
    return {
      close,
      current: () => {
        if (this.#observations.has(item) && this.path === path && sameFile(item.file, at(path))) return true;
        close();
        return false;
      },
    };
  }

  /** Every part as the file holds it. */
  private parts(text: string | null): Record<string, JsonValue> {
    if (text === null) return {};
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      // The parser's own words are left out: they may quote the file, which holds secrets.
      throw new Error(`The secrets file (${this.path}) is not JSON: fix it or remove it, then start RPE again.`);
    }
    if (!isRecord(doc) || doc.v !== FORMAT || !isRecord(doc.parts)) throw new Error(`The secrets file (${this.path}) is not in a form this RPE reads: fix it or remove it, then start RPE again.`);
    return doc.parts as Record<string, JsonValue>;
  }

  /** A part as last written; null when there is none. */
  async read(part: string): Promise<JsonValue | null> {
    const parts = this.parts(await readText(this.path));
    return Object.hasOwn(parts, part) ? (parts[part] ?? null) : null;
  }

  /** Replaces a part whole; null takes it away. Waits for every write asked for before it. */
  write(part: string, value: JsonValue | null): Promise<void> {
    return this.writes.run(async () => {
      const path = this.path;
      const original = this.#observations.size ? await open(path, "r") : null;
      try {
        const before = original && held(original.fd);
        const parts = this.parts(original ? await original.readFile("utf8") : await readText(path));
        if (value === null) delete parts[part];
        else parts[part] = value;
        const text = `${JSON.stringify({ v: FORMAT, parts }, null, 2)}\n`;
        if (!original || !before) return writeWhole(path, text);
        const data = Buffer.from(text);
        try {
          await writeWhole(path, data, OWNER_ONLY_FILE, (beside, fd) => {
            const ready = held(fd);
            if (ready.size !== BigInt(data.length) || (ready.mode & 0o777n) !== 0o600n || !matches(fd, data) ||
                !sameFile(ready, at(beside)) || this.path !== path ||
                !sameFile(before, held(original.fd)) || !sameFile(before, at(path))) throw Error("stale");
            // No yield from checking the predecessor through recording the
            // successor. Rename can change ctime, so sample it from the fd.
            renameSync(beside, path);
            const after = held(fd);
            if (held(original.fd).nlink !== 0n || ready.mtimeNs !== after.mtimeNs || ready.size !== after.size ||
                ready.mode !== after.mode || !matches(fd, data) || !sameFile(after, at(path))) throw Error("stale");
            for (const item of this.#observations) {
              if (item.path === path && item.part !== part && sameFile(item.file, before)) item.file = after;
              else this.#observations.delete(item);
            }
          });
        } finally { data.fill(0); }
      } finally { await original?.close(); }
    });
  }
}

// §16. The owner socket can rotate the recovery identity. Only the public part leaves it.
export const RECOVERY_KEY = "recovery-signing";

export async function rotateRecovery(secrets: SecretsFile): Promise<string> {
  const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as CryptoKeyPair;
  const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("hex");
  const key = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
  await secrets.write(RECOVERY_KEY, { publicKey, key });
  return publicKey;
}

export async function signingKey(secrets: Pick<SecretsFile, "read">, publicKey: string): Promise<CryptoKey> {
  const part = await secrets.read(RECOVERY_KEY);
  if (!isRecord(part) || part.publicKey !== publicKey || typeof part.key !== "string") throw new Error("Recovery key unavailable.");
  const key = await crypto.subtle.importKey("pkcs8", Buffer.from(part.key, "base64"), "Ed25519", false, ["sign"]);
  const verify = await crypto.subtle.importKey("raw", Buffer.from(publicKey, "hex"), "Ed25519", false, ["verify"]);
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const proof = await crypto.subtle.sign("Ed25519", key, challenge);
  if (!await crypto.subtle.verify("Ed25519", verify, proof, challenge)) throw new Error("Recovery key mismatch.");
  return key;
}
