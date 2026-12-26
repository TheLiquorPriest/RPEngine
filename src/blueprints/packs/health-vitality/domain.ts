// CORE §§9.1–2, 15.3. Hidden conditions have no visible child rows. Signs carry only the witnessed surface.
export const healthSource = `
function conditionVisibility(c) {
  const revealed = c.discoveredByPov === true;
  return {...c,hidden:!revealed,revealed,lens:revealed ? "personal" : "legal_omniscient"};
}
async function ownCondition(allowHidden) {
  const c = await find("condition_entries",args.conditionId);
  if (!c.conditionId || c.actorEntityId !== args.actorEntityId || (!allowHidden &&
      (!c.discoveredByPov || c.hidden || c.revealed === false || c.lens === "legal_omniscient")))
    throw Error("Choose one of your known conditions.");
  return c;
}
async function writeCondition(c, recovery) {
  c = conditionVisibility(c);
  if (recovery && !c.discoveredByPov) throw Error("Start recovery when the condition is discovered.");
  if (recovery || c.clockId) {
    const old = c.clockId && await find("recovery_clocks",c.clockId);
    c.clockId ??= key("recovery");
    const r = {...old,...recovery,conditionId:c.conditionId,actorEntityId:c.actorEntityId,clockId:c.clockId};
    r.filled = c.status === "resolved" ? r.segments : old?.filled ?? 0;
    if (r.filled > r.segments) throw Error("Allow enough room for progress already made.");
    r.status = r.filled === r.segments ? "complete" : "open";
    if (r.status === "complete") delete r.nextCheckClockMs;
    await bp.put("condition_entries",c.conditionId,c);
    await bp.put("recovery_clocks",c.clockId,r);
  } else await bp.put("condition_entries",c.conditionId,c);
  const actorId = c.actorEntityId;
  if ((await bp.readEntity(actorId))?.kind !== "person") throw Error("Choose a person for this condition.");
  const salienceSignals = c.discoveredByPov && c.status !== "resolved"
    ? [{actorId,emitterId:"felt_condition",text:c.subjectiveSensation}] : [];
  return {output:c,salienceSignals,wordedSummary:c.discoveredByPov ? c.subjectiveSensation : "Recorded a concealed condition."};
}
async function recordCondition() {
  const {conditionId = key("condition"),recovery,witnessedByEntityIds,...facts} = args;
  const old = (await bp.get("condition_entries",conditionId))?.data;
  if (old && (!old.conditionId || old.actorEntityId !== facts.actorEntityId || old.discoveredByPov && !facts.discoveredByPov))
    throw Error("Keep the same person and preserve what they have learned.");
  const c = {...facts,conditionId,label:labelFor(facts.kind),clockId:old?.clockId};
  if (witnessedByEntityIds?.length && (!facts.discoveredByPov || !facts.visibleCue))
    throw Error("Only share a visible sign of a known condition.");
  // A later, unseen change cannot erase or update another person's last observation.
  const witnesses = (witnessedByEntityIds ?? []).filter(id => id !== facts.actorEntityId);
  if (witnesses.length) {
    await bp.put("condition_entries",key("sign"),{observedEntityId:c.actorEntityId,visibleCue:c.visibleCue,
      woundBand:c.woundBand,useGrants:witnesses,label:c.visibleCue,observedClockMs:clockMs});
  }
  return writeCondition(c,recovery);
}
async function revealCondition() {
  const c = await ownCondition(true);
  if (c.discoveredByPov) throw Error("This condition is already known.");
  return writeCondition({...c,discoveredByPov:true,
    subjectiveSensation:args.subjectiveSensation ?? c.subjectiveSensation},args.recovery);
}
async function recordCare(treatmentLabel,appliedByEntityId,steps,note,sensation) {
  const c = await ownCondition(false);
  if (c.status === "resolved") throw Error("This condition has cleared.");
  let filled;
  if (steps || args.nextCheckClockMs != null) {
    if (!c.clockId) throw Error("Set a recovery goal before recording progress.");
    const r = await find("recovery_clocks",c.clockId);
    if (r.actorEntityId !== c.actorEntityId || r.conditionId !== c.conditionId || r.status !== "open")
      throw Error("Choose an open recovery goal for this condition.");
    filled = safe(r.filled + steps);
    if (filled > r.segments) throw Error("Progress exceeds the remaining recovery goal.");
    const complete = filled === r.segments;
    await bp.put("recovery_clocks",c.clockId,{...r,filled,status:complete ? "complete" : "open",
      nextCheckClockMs:complete ? undefined : args.nextCheckClockMs ?? r.nextCheckClockMs});
    if (steps) c.status = complete ? "resolved" : "recovering";
  }
  if (sensation) c.subjectiveSensation = sensation;
  if (steps || sensation) await bp.put("condition_entries",c.conditionId,conditionVisibility(c));
  const logId = key("care");
  await bp.put("treatment_logs",logId,{logId,conditionId:c.conditionId,actorEntityId:c.actorEntityId,
    treatmentLabel,appliedByEntityId,clockMs,note});
  return {output:{logId,conditionId:c.conditionId,status:c.status,filled},wordedSummary:treatmentLabel + " · " + c.label};
}
async function logRest() { return recordCare("Rest",args.actorEntityId,args.steps,args.note); }
async function applyTreatment() {
  return recordCare(args.treatmentLabel,args.appliedByEntityId,args.steps ?? 0,args.note);
}
async function selfCheck() {
  return recordCare("Self check",args.actorEntityId,0,args.subjectiveSensation,args.subjectiveSensation);
}
`;
