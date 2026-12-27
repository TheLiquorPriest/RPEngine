// API §14.1 and §14.2, CORE §16.7. Both entry points use one locked branch
// cut. Guest code runs in the Blueprint worker with the caller's signal.
import { num, obj, opt } from "@earendil-works/pi-schema";
import { blueprintGuestExecutor } from "../../blueprints";
import { lockedCut } from "../../blueprints/sdk/store";
import { atomic } from "../../kernel/cow/read";
import { isShowrunner } from "../../minds/tiers/access";
import { previewTimeSkip, type SkipPreview } from "../../pipeline/promises/skip";
import { branch, head, id, invalid, ref, route, type Context, type Route } from "../server/wire";
import { playContext } from "./perception";

// A veiled owner without a seat header still has a branch POV. Bind it
// before resolving visits, including when the requested reality is away.
export async function realityViewer(c:Context,asOfStateSeq?:number) {
  if (isShowrunner(c.viewer) || c.viewer.seatId && c.viewer.veilPolicy!=="open") return c;
  return playContext(c,await head(c,{asOfStateSeq}));
}

export function skipTarget(start:number,q:{targetClockMs?:number;deltaMs?:number},allowZero=false) {
  if ((q.targetClockMs==null)===(q.deltaMs==null)) invalid();
  const target=q.targetClockMs ?? start+q.deltaMs!;
  if (!Number.isFinite(target) || Math.abs(target)>Number.MAX_SAFE_INTEGER ||
      target<start || !allowZero && target===start) invalid();
  return target;
}

export function visiblePreview(c:Context,result:SkipPreview,legacy=false) {
  const {stoppingHinge:h}=result;
  if (isShowrunner(c.viewer)) {
    if (!h) return result;
    const {promiseKind,...details}=h;
    return {...result,stoppingHinge:{...details,kind:legacy && promiseKind ? promiseKind : h.kind}};
  }
  // The schedule and receipt stream is backstage too. Never disclose a
  // private promise through a title, source key, cycle count or summary.
  const summary="A development interrupts the passage of time.";
  return {...result,crossedCycles:[],wordedSummary:h ? summary : result.wordedSummary,
    stoppingHinge:h && {clockMs:h.clockMs,atClockMs:h.atClockMs,formattedDate:h.formattedDate,
      kind:"blueprint_hinge",title:"Time stops",summary}};
}

export const skipPreviewRoutes:Route[]=[
  route("POST",branch+"/turns/skip-preview","play",obj({
    targetClockMs:opt(num()),deltaMs:opt(num()),realityId:opt(id),
  }),async(caller,q)=>{
    const c=await realityViewer(caller);
    const h=await head(c,q),target=skipTarget(h.clock,q);
    const result=await atomic(c.sql,async tx=>{
      const cut=await lockedCut(tx,{...ref(c),realityId:h.r,expectedHeadSeq:h.n,actorSeat:"Clerk",signal:c.signal});
      return previewTimeSkip(tx,cut,h.clock,target,{signal:c.signal,executor:blueprintGuestExecutor(c.supervisor,c.signal)});
    });
    // The preview measures story time. Turn intake takes elapsed time before the reality scales it.
    const advanceMs=h.rate>0 ? Math.round((result.throughClockMs-result.startClockMs)/h.rate) : 0;
    if (!Number.isSafeInteger(advanceMs)) invalid("Choose a shorter span or adjust the clock rate.");
    return {...visiblePreview(c,result),advanceMs,paused:h.rate===0,dryRun:true,
      ...isShowrunner(c.viewer) && {clockRateRatio:h.rate}};
  },"main"),
];
