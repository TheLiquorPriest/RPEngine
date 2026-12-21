// CORE §§3.1, 11.1 and CONTRACT §8.2. File edits run in terminal workers.
// Rewinds and promotions also move rows outside the editor. Publish only on
// COMMIT, once per transaction, including when the caller disconnected.
import type { Database } from "../kernel/cow/read";
import type { Sql, TransactionSql } from "postgres";

export const revisionChannel = "rpe_guidance_changed";
export async function ensureGuidanceRevision(sql:Sql) {
  await sql.begin(async tx=>{
    await tx`select pg_advisory_xact_lock(7245011)`;
    await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
      values('global','','','guidance:revision','0'::jsonb) on conflict do nothing`;
    // Only update a provisioned counter. The offline restore truncates and
    // copies all tables, including the saved counter, in a single transaction.
    await tx.unsafe(`
      create or replace function rpe_v5.guidance_changed() returns trigger language plpgsql as $$
      declare rev text;
      begin
        if current_setting('rpe.guidance_changed',true) = 'yes' then return null; end if;
        update rpe_v5.rpe_system_setting set value=to_jsonb((value::text)::bigint+1)
          where scope='global' and world_id='' and branch_id='' and key='guidance:revision'
          returning value::text into rev;
        if found then
          perform set_config('rpe.guidance_changed','yes',true);
          perform pg_notify('${revisionChannel}',rev);
        end if;
        return null;
      end $$;
      create or replace trigger guidance_changed after insert or update or delete
        on rpe_v5.rpe_guidance_artifact for each row execute function rpe_v5.guidance_changed();
      create or replace trigger guidance_rewound after update of head_seq on rpe_v5.rpe_branch
        for each row when (new.head_seq < old.head_seq) execute function rpe_v5.guidance_changed();
    `).simple();
  });
}

export async function guidanceRevision(sql:Database):Promise<string> {
  const [r]=await sql`select value::text as revision from rpe_v5.rpe_system_setting
    where scope='global' and world_id='' and branch_id='' and key='guidance:revision' limit 1`;
  if (!r) throw new Error("Missing guidance revision");
  return r.revision;
}

// Existing model bindings, named profiles and pins change the effective set
// without modifying a document. Use the same commit-ordered notification.
export async function advanceSettingsRevision(tx:TransactionSql):Promise<string> {
  const [r]=await tx`update rpe_v5.rpe_system_setting set value=to_jsonb((value::text)::bigint+1)
    where scope='global' and world_id='' and branch_id='' and key='guidance:revision'
    returning value::text as revision,pg_notify(${revisionChannel},value::text)`;
  return r.revision;
}
