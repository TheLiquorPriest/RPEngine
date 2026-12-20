// API §§1.4, 12.4. Keep protocol stdout separate from diagnostics, including
// when the entry points are embedded and the caller owns all three streams.
import { open, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

export interface CliIo {
  env?: Record<string, string | undefined>;
  stdin?: AsyncIterable<string | Uint8Array> | string;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  fetch?: typeof fetch;
}
export class Usage extends Error {}
export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function streams(io: CliIo) {
  const env = io.env ?? process.env;
  const write = io.stdout ?? (s => { process.stdout.write(s); });
  const error = io.stderr ?? (s => { process.stderr.write(s); });
  const stdin = typeof io.stdin === "string" ? [io.stdin] : io.stdin ?? process.stdin;
  const print = (v: unknown, compact = false) => write((typeof v === "string" ? v :
    JSON.stringify(v, (_, x) => typeof x === "bigint" ? x.toString() : x, compact ? undefined : 2)) + "\n");
  return {
    env, write, print, stdin,
    fail(e: unknown) { error((e instanceof Error ? e.message : "Command failed.") + "\n"); },
    data: (dir?: string) => resolve(dir || env.RPE_DATA || resolve(homedir(), ".local/share/rpe")),
    async input() {
      if (stdin === process.stdin && process.stdin.isTTY) throw new Usage("Supply text or pipe it to standard input.");
      const chunks: Buffer[] = [];
      for await (const chunk of stdin) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks).toString("utf8");
    },
  };
}
export function flags(args: string[], strings: string[], booleans: string[] = []) {
  try {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, strict: true, options: {
      ...Object.fromEntries(strings.map(k => [k, { type: "string" }])),
      ...Object.fromEntries(booleans.map(k => [k, { type: "boolean" }])),
    } });
    if (Object.values(values).some(v => v === "")) throw Error("Empty option.");
    return { args: positionals, value: values as Record<string,string|undefined>, has: (k: string) => values[k] === true };
  } catch (error) { throw new Usage((error as Error).message); }
}
export function segment(value: string | undefined) {
  if (!value || value === "." || value === "..") throw new Usage("A name or reference is required.");
  return encodeURIComponent(value);
}
export function endpoint(url: string) {
  const base = new URL(url);
  if (!/^https?:$/.test(base.protocol) || base.search || base.hash || base.username || base.password)
    throw new Usage("Supply an HTTP or HTTPS server address without credentials.");
  return base.href.replace(/\/+$/, "");
}
export function apiClient(io: CliIo, url: string, token?: string, seat?: string) {
  const root = endpoint(url) + "/api/v1";
  async function request(path: string, method = "GET", body?: unknown) {
    const target = new URL(root + path);
    if (!path.startsWith("/") || !target.href.startsWith(root + "/")) throw new Usage("Invalid API path.");
    const file = body instanceof Blob;
    const response = await (io.fetch ?? fetch)(target, {
      method, redirect: "error", headers: {
        ...token && { authorization: "Bearer " + token },
        ...seat && { "x-rpe-veil": "down", "x-rpe-step-into-seat": seat },
        ...body !== undefined && { "content-type": file ? "application/octet-stream" : "application/json" },
      }, body: file ? body : JSON.stringify(body),
    });
    if (!response.ok) {
      const info = await response.json().catch(() => undefined);
      throw new HttpError(response.status, "HTTP " + response.status + " " + (info?.error?.message ?? info?.message ?? response.statusText));
    }
    return response;
  }
  return {
    request,
    async json(path: string, method?: string, body?: unknown) {
      const res = await request(path, method, body);
      return res.status === 204 ? { status: res.status } : await res.json();
    },
  };
}
export type ApiClient = ReturnType<typeof apiClient>;

export async function writeDownload(response: Response, path: string) {
  if (!response.body) throw Error("The server returned no archive.");
  const destination = await open(path,"wx",0o600);
  try {
    for await (const chunk of response.body) await destination.writeFile(chunk);
    await destination.sync();
  } catch (error) { await unlink(path); throw error; }
  finally { await destination.close(); }
  return { file:path };
}
