// CORE §§1.3, 11.1, 13.2 and API §11. Serialize schema setup across isolates and
// share in-flight setup on each database. A failed attempt must be retryable.
import type { Sql } from "postgres";
import { BoundedLru } from "../../supervisor";
import { systemDdl } from "../../kernel/backups/schema";
import { route, type Context } from "../server/wire";
import { assistantScope } from "../auth";
import type { Schema } from "@earendil-works/pi-schema";

const ready = new BoundedLru<string,Promise<void>>({maxBytes:65536,maxEntries:32,sizeOf:(_,k)=>Buffer.byteLength(k)+256});
export function ensureSystemOpsSchema(sql:Sql,connectionUrl?:string) {
  const {host,port,database,user} = sql.options;
  const key = JSON.stringify([host,port,database,user]);
  const known = ready.get(connectionUrl ?? key) ?? ready.get(key);
  if (known) {
    if (connectionUrl) ready.set(connectionUrl,known);
    return known;
  }
  const promise = sql.begin(async tx=>{
    await tx`select pg_advisory_xact_lock(7245011)`;
    await tx.unsafe(systemDdl).simple();
  }).catch(error=>{ ready.delete(key);if (connectionUrl) ready.delete(connectionUrl);throw error; });
  ready.set(key,promise);
  if (connectionUrl) ready.set(connectionUrl,promise);
  return promise;
}

// Main binds top-level threads to their authenticated viewer before dispatch.
// The generic worker request intentionally does not contain the owner's daemon.
export function opsRoute<I>(method:string,path:string,schema:Schema<I>,run:(c:Context,q:I)=>Promise<unknown>) {
  const assistant=path==="/assistant/threads" || path==="/assistant/threads/:threadId";
  return route(method,path,assistant ? "play" : "owner",schema,async (c,q)=>{
    const bound=assistant && assistantScope(c.viewer,q as Record<string,unknown>);
    await ensureSystemOpsSchema(c.sql,c.connectionUrl);
    return await run(c,bound ? {...q,...bound} : q);
  },"main");
}
