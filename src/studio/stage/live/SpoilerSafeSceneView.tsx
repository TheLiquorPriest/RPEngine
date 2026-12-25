// UX §§3.5, 6.7 and API §3.5. Render only the server's perceived scene.
// The shell owns the shared confirmation and the subsequent lens change.
import { useState } from "preact/hooks";
import type { SpoilerSafeSceneLiveView } from "../../live-store";
import { plainProse } from "../../play/thought";
import { MetricCanvas, type Plan, type Portal, type Point, type Zone } from "../MetricCanvas";
import { human, useStage } from "../state";
import { NeedsYouNow } from "./NeedsYouNow";
import { useCommand, type Store } from "./board";

function PerceivedRoom({room}:{room:NonNullable<SpoilerSafeSceneLiveView["roomFloorPlan"]>}) {
  const plan=room as Partial<Plan> & {portals?:Portal[]; zone?:Zone};
  const [point,inspect]=useState<Point>();
  const [selection,pick]=useState<string>();
  if (!plan.scaleMeters || !plan.rooms || !plan.walls || !plan.fixtures || !plan.anchorZones)
    return <p>The room map is incomplete. Refresh to check again.</p>;
  return <details open><summary>Room & sightlines</summary>
    <MetricCanvas plan={plan as Plan} people={[]} portals={plan.portals} editing="Inspect" zone={plan.zone}
      pick={key=>pick(key.tool+" "+(key.index+1))} select={pick} origin={point} draw={inspect}
      clear={()=>{inspect(undefined);pick(undefined);}}/>
    {selection && <p role="status">{selection}</p>}
  </details>;
}

export function SpoilerSafeSceneView({store,view}:{store:Store;view:SpoilerSafeSceneLiveView}) {
  const {onRequestShowrunner,readOnly}=useStage();
  const command=useCommand();
  const canSwitch=view.canSwitchToShowrunner && !!onRequestShowrunner && !readOnly;
  async function stop() {
    if (store.snapshot?.veil!=="down" || !store.snapshot.canStop || readOnly) return "That turn is no longer running.";
    const result=await store.requestStop({scope:"run_all"});
    return result.stopped ? result.beforeReleaseCommitPoint ? "■ Turn stopped" : "World update stopped. Released prose stays." :
      "Stop wasn’t confirmed. Refresh to check the turn.";
  }
  return <section class="stack live-safe">
    <header class="row st-heading"><h2>Live scene</h2><span class="pill">Veil DOWN</span>
      {view.settlementStatus==="updating" && <span role="status">World updating…</span>}
      <button class="danger" disabled={!!readOnly || command.busy || !view.canStop}
        onClick={()=>void command.run(stop)}>{command.busy ? "◼ Stopping…" : "■ Stop Turn"}</button>
    </header>
    {command.note && <p role="status">{command.note}</p>}
    {store.needsYouNow.length>0 && <NeedsYouNow store={store}/>}
    <div class="row"><strong>On stage</strong>
      {view.onStageSpeakers.length ? view.onStageSpeakers.map((s,i)=>
        <span class="pill" key={i}>{s.speakerColor && /^#[a-f0-9]{6}$/i.test(s.speakerColor) &&
          <span aria-hidden="true" style={{color:s.speakerColor}}>● </span>}{human(s.knownName,"Speaker")}</span>) :
        <small>No one else in view.</small>}
    </div>
    <div class="live-scene stack">
      {view.streamedBeats.length ? view.streamedBeats.map(beat=><article key={beat.beatIndex}>
        <small>Beat {beat.beatIndex+1}</small><p class="st-prose">{plainProse(beat.text)}</p>
      </article>) : <p>{view.canStop ? "The scene is unfolding…" : "Start a turn in Play to follow the scene here."}</p>}
      {view.roomFloorPlan && <PerceivedRoom room={view.roomFloorPlan}/>}
    </div>
    <div class="row">
      <button disabled={!canSwitch} onClick={()=>onRequestShowrunner?.()}>Hold at Outline</button>
      <small>Requires Showrunner mode. You’ll be asked before switching.</small>
      <button class="primary" disabled={!canSwitch} onClick={()=>onRequestShowrunner?.()}>Switch to Showrunner</button>
    </div>
  </section>;
}
