// UX §7.5 and API §9. A fresh price and branch revision are required
// before a paid run. Resume shares the original durable job's checkpoints.
import { useState } from "preact/hooks";
import { Action, branch, count, id, PageButtons, query, ReadStatus, stamp, title, useGet,
  usePages, type Page, type StudioClient, type Story } from "../system/controls";
import { useLive } from "./IngestionDraftingTable";

type Quote = { previewOnly:boolean;pendingActors:number;estimatedCalls:number;
  estimatedCostBand: [number,number] | null; headSeq:number; jobId?:string };
type Job = { jobId:string;branchId:string;status:string;updatedAt:number;checkpoint:number;spentUsd:number;
  preflight:{fullCast?:boolean;detectedPrincipals:number};pauseReason?:string };
type Props = { client: StudioClient; story: Story };
function Progress({ client, path, update }: { client:StudioClient;path:string;update():void }) {
  const read = useLive(signal => client.get<Job>(path,signal),path,job => job.status === "running");
  const job = read.data;
  if (!job) return <ReadStatus {...read} label="Cast progress" />;
  return <div class="stack">
    <strong>{job.status === "committed" ? "Complete" : title(job.status)} · {job.checkpoint} of {job.preflight.detectedPrincipals}
      {" · $"}{Number(job.spentUsd).toFixed(3)}</strong>
    <progress value={job.checkpoint} max={Math.max(1,job.preflight.detectedPrincipals)} />
    {read.error && <ReadStatus {...read} label="Progress" />}
    {job.pauseReason && <p role="status">{title(job.pauseReason)} · Preview the remaining cost to resume.</p>}
    <div class="row">{job.status === "running" && <Action perform={async () => {
      await client.write(path + "/pause",{}); read.refresh(); update();
    }}>Pause</Action>}
    {["running","paused"].includes(job.status) && <Action confirm="Cancel the remaining work? Completed characters will keep their memories."
      perform={async () => { await client.write(path + "/cancel",{}); read.refresh(); update(); }}>Cancel</Action>}</div>
  </div>;
}
export function FullCast({ client, story }: Props) {
  const [quote, set] = useState<Quote>();
  const [job, open] = useState<string>();
  const pages = usePages();
  const jobs = "/worlds/" + id(story.worldId) + "/import/jobs";
  const path = branch(story) + "/cast/crystallize-all";
  const read = useGet<Page<Job>>(client,jobs + query({limit:25,cursor:pages.cursor}));
  const relevant = read.data?.items.filter(j => j.branchId === story.branchId && j.preflight.fullCast);
  return <section class="sys-card stack">
    <h2>Crystallize Full Cast ($)</h2>
    <p>Characters normally develop beliefs as they enter play. This optional job prepares everyone with imported memories ahead of time.</p>
    <Action perform={async () => set(await client.write<Quote>(path,{previewOnly:true}))}>Preview cost</Action>
    {quote && <div class="stack">
      <strong>{count(quote.pendingActors)} characters remaining · {count(quote.estimatedCalls)} calls</strong>
      {quote.estimatedCostBand ? <p>Estimated cost · {quote.estimatedCostBand.map(n => "$" + n.toFixed(3)).join(" – ")}</p> :
        <p>Choose a character model in Connections to get a quote.</p>}
      {quote.pendingActors > 0 && quote.estimatedCostBand && <Action primary perform={async () => {
        const result = await client.write<Quote>(path,{ previewOnly:false, expectedHeadSeq:quote.headSeq });
        open(result.jobId); set(result.jobId ? undefined : result); pages.reset(); read.refresh();
      }}>Start or resume paid job</Action>}
    </div>}
    {job && <Progress client={client} path={jobs + "/" + id(job)} update={read.refresh} />}
    {!read.data ? <ReadStatus {...read} label="Cast jobs" /> : <>
      {relevant?.map(row => <button aria-pressed={row.jobId === job} onClick={() => open(row.jobId)}>
        {stamp(row.updatedAt)} · {title(row.status)}</button>)}
      <PageButtons {...pages} next={read.data.nextCursor} />
    </>}
  </section>;
}
