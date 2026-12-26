// CORE §§1.3, 11.1, 13.2 and API §11. Serialize schema setup across isolates and
// share in-flight setup on each database. A failed attempt must be retryable.
import { ensureSystemOpsSchema } from "../../kernel/backups/schema";
import { route, type Context } from "../server/wire";
import { assistantScope } from "../auth";
import type { Schema } from "@earendil-works/pi-schema";

export { ensureSystemOpsSchema, resetSystemOpsSchemaCache } from "../../kernel/backups/schema";

// Main binds top-level threads to their authenticated viewer before dispatch.
// The generic worker request intentionally does not contain the owner's daemon.
export function opsRoute<I>(method:string,path:string,schema:Schema<I>,run:(c:Context,q:I)=>Promise<unknown>) {
  const assistant=path==="/assistant/threads" || path==="/assistant/threads/:threadId";
  return route(method,path,assistant ? "play" : "owner",schema,async (c,q)=>{
    const bound=assistant && assistantScope(c.viewer,q as Record<string,unknown>);
    // The owner initializes system tables before accepting requests. A nested
    // consent transaction already has that schema and holds the branch lock.
    if (!("savepoint" in c.sql)) await ensureSystemOpsSchema(c.sql,c.connectionUrl);
    return await run(c,bound ? {...q,...bound} : q);
  },"main");
}
