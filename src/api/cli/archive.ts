// CORE §13.2, API §12.4. A stopped installation uses the very same verified
// COPY archive as the running service, under the local startup lease.
import { SessionCatalog } from "rp-harness";
import { ensureRpeV5Schema } from "../../kernel/ddl";
import { createBackupOp, restoreBackupOp, verifyBackupOp } from "../../kernel/backups";
import { ensureAcpSchema } from "../acp/store";
import { withStorage } from "../server/control";
import { ensureSystemOpsSchema } from "../system/schema";
import { exclusive, runningDatabase } from "./local";
import { hasSocket } from "./lifecycle";

type Options={dataDir:string;databaseUrl?:string};
async function archive({dataDir,databaseUrl}:Options,path:string,restore:boolean) {
  return exclusive(dataDir,async()=>{
    if (await hasSocket(dataDir) || await runningDatabase(dataDir))
      throw Error("Use the running server for this operation.");
    return withStorage(dataDir,databaseUrl,async(kernel,connectionUrl,sql)=>{
      // A rollback may open a newer database with the older binary. Only
      // validate its table registry after the transactional rebuild.
      if (restore) await kernel.dispatch(verifyBackupOp,{dataDir,path});
      else {
        await ensureRpeV5Schema(sql);
        await ensureSystemOpsSchema(sql,connectionUrl);
        await ensureAcpSchema(sql);
      }
      const catalog=await SessionCatalog.open(dataDir,{databaseUrl:connectionUrl});
      await catalog.close();
      const target={dataDir,connectionUrl,path};
      if (restore) return await kernel.dispatch(restoreBackupOp,target);
      return await kernel.dispatch(createBackupOp,target);
    });
  });
}
export const offlineBackup=(q:Options & {out:string})=>archive(q,q.out,false);
export const offlineRestore=(q:Options & {file:string})=>archive(q,q.file,true);
