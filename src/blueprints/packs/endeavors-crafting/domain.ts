// CORE §§9.1–2, 15.4. Manual steps and scheduled work consume the same project-local allocations.
export const endeavorSource = `
function amounts(items) {
  const byLabel = new Map();
  for (const {label,quantity} of items) byLabel.set(label,safe((byLabel.get(label) ?? 0) + quantity));
  return Array.from(byLabel,([label,quantity]) => ({label,quantity}));
}
async function registerRecipe() {
  const recipeId = args.recipeId ?? key("recipe");
  const requiredMaterials = amounts(args.requiredMaterials);
  const copies = [];
  // Each knower can see the plan without learning who else knows it. Return each usable key to the steward.
  for (const ownerEntityId of args.knownByEntityIds) {
    const copy = copies.length ? key("recipe") : recipeId;
    await fresh("recipes_blueprints",copy);
    await bp.put("recipes_blueprints",copy,{...args,recipeId:copy,ownerEntityId,requiredMaterials,knownByEntityIds:[ownerEntityId]});
    copies.push({ownerEntityId,recipeId:copy});
  }
  return {output:{recipeId,copies},wordedSummary:"Recorded " + args.title + "."};
}
function needed(p) {
  if (p.filled >= p.segments) return;
  if (p.allocatedBudgetMinor - p.spentMinor < (p.costPerStepMinor ?? 0)) return "More funds";
  if (p.filled > 0) return;
  const supplies = new Map(p.allocatedMaterials.map(m => [m.label,m.quantity]));
  for (const m of p.requiredMaterials) {
    if ((supplies.get(m.label) ?? 0) < m.quantity) return m.label;
  }
}
function stepsDue(p) {
  if (p.nextStepClockMs == null || p.nextStepClockMs > clockMs) return 0;
  return Math.min(p.segments - p.filled,Math.floor(safe(clockMs - p.nextStepClockMs) / p.periodMs) + 1);
}
async function storeProject(p,summary) {
  p.progress = p.filled + " of " + p.segments + " steps";
  p.shortage = needed(p);
  // A shortage pauses work in the due index only. Keep the first unpaid
  // step and all elapsed intervals intact when supplies run out mid-batch.
  p.pendingStepClockMs = p.shortage ? undefined : p.nextStepClockMs;
  p.remainingSteps = stepsDue(p);
  p.pressureGroup = p.shortage ? "material_shortage" : undefined;
  return save("endeavor_projects",p.projectId,p,summary);
}
async function startProject() {
  const {actorEntityId,segments,...fields} = args;
  const plan = fields.recipeId && await find("recipes_blueprints",fields.recipeId);
  if (plan && (plan.ownerEntityId !== actorEntityId || !plan.knownByEntityIds.includes(actorEntityId)
      || segments && segments !== plan.segments))
    throw Error("Choose a plan you know and keep its number of steps.");
  if (!plan && !segments) throw Error("Choose how many steps the project needs.");
  if (fields.costPerStepMinor && !fields.currency) throw Error("Choose the currency for this work.");
  const site = fields.workshopPlaceId && await live(fields.workshopPlaceId,"place");
  if (plan?.requiredPlaceKind && plan.requiredPlaceKind !== site?.place?.level)
    throw Error("Choose a suitable work site for this plan.");
  const p = {...fields,projectId:key("project"),ownerEntityId:actorEntityId,filled:0,segments:plan?.segments ?? segments,
    collaboratorEntityIds:[],allocatedBudgetMinor:0,spentMinor:0,allocatedMaterials:[],consumedMaterials:[],
    requiredMaterials:plan?.requiredMaterials ?? [],status:"active",
    nextStepClockMs:fields.periodMs && safe(clockMs + fields.periodMs)};
  return storeProject(p,"Started " + p.title + ".");
}
async function activeProject(budgetMinor) {
  const p = await find("endeavor_projects",args.projectId);
  if (p.status !== "active" || p.ownerEntityId !== args.actorEntityId &&
      (!budgetMinor || args.materials?.length || !await holdsOfficeIn(args.actorEntityId,p.ownerEntityId,
        "treasury_spend",p.projectId,budgetMinor,p.currency ?? args.currency)))
    throw Error("Choose an active project you can manage.");
  return p;
}
async function allocate() {
  const p = await activeProject(args.budgetMinor);
  if (!args.materials?.length && !args.budgetMinor) throw Error("Choose materials or funds to set aside.");
  if (args.currency && p.currency && args.currency !== p.currency) throw Error("Use the project currency.");
  p.currency ??= args.currency;
  if (args.budgetMinor && !p.currency) throw Error("Choose a currency for the budget.");
  p.allocatedBudgetMinor = safe(p.allocatedBudgetMinor + (args.budgetMinor ?? 0));
  p.allocatedMaterials = amounts([...p.allocatedMaterials,...args.materials ?? []]);
  return storeProject(p,"Set aside supplies for " + p.title + ".");
}
async function assign() {
  const p = await activeProject();
  const id = args.collaboratorEntityId;
  const team = new Set(p.collaboratorEntityIds);
  if (id === p.ownerEntityId || team.has(id) === args.assigned) throw Error("Choose a different assignment.");
  if (args.assigned) { await live(id,"person"); team.add(id); }
  else team.delete(id);
  p.collaboratorEntityIds = Array.from(team);
  return storeProject(p,"Updated the team for " + p.title + ".");
}
async function advance(p,label,note) {
  const shortage = needed(p);
  if (shortage) throw Error("Needed before the next step · " + shortage);
  p.spentMinor = safe(p.spentMinor + (p.costPerStepMinor ?? 0));
  if (p.filled === 0) {
    const required = new Map(p.requiredMaterials.map(m => [m.label,m.quantity]));
    p.allocatedMaterials = p.allocatedMaterials.map(m => ({label:m.label,quantity:m.quantity - (required.get(m.label) ?? 0)}))
      .filter(m => m.quantity > 0);
    p.consumedMaterials = p.requiredMaterials;
  }
  p.filled++;
  if (p.filled === p.segments) { p.status = "ready"; delete p.nextStepClockMs; }
  const stepId = JSON.stringify([p.projectId,p.filled]);
  const step = {stepId,projectId:p.projectId,ordinal:p.filled,label,note,completed:true};
  await bp.put("milestone_steps",stepId,step);
  return step;
}
async function downtime() {
  const p = await activeProject();
  const output = await advance(p,args.label,args.note);
  if (p.status === "active" && p.periodMs)
    p.nextStepClockMs = safe((stepsDue(p) ? p.nextStepClockMs : clockMs) + p.periodMs);
  const result = await storeProject(p,p.title + " · " + output.label);
  return {...result,output};
}
async function completeProject() {
  const p = await find("endeavor_projects",args.projectId);
  if (p.status !== "ready" || p.filled !== p.segments) throw Error("Finish the remaining steps first.");
  return storeProject({...p,...args,status:"completed"},"Completed " + p.title + " · " + args.outputLabel);
}
async function periodProgress() {
  const actorId = event.entityId;
  let advanced = 0, writesLeft = 32;
  for (const p of await dueBatch("endeavor_projects","pendingStepClockMs",32)) {
    if (writesLeft < 2) break;
    // Reserve the project write before spending any milestones. The next
    // unpaid ordinal and its original clock advance together on commit.
    writesLeft--;
    const count = Math.min(stepsDue(p),writesLeft);
    for (let i = 0; i < count && !needed(p); i++) {
      await advance(p,p.title + " · Step " + (p.filled + 1));
      writesLeft--;
      advanced++;
      if (p.status === "active") p.nextStepClockMs = safe(p.nextStepClockMs + p.periodMs);
    }
    await storeProject(p,"Advanced " + p.title + ".");
  }
  const [next] = await dueBatch("endeavor_projects","pendingStepClockMs",1);
  const late = await firstDeadline("endeavor_projects");
  const filters = {ownerEntityId:actorId,statusKey:"active",parentRecordId:"material_shortage"};
  const blocked = (await bp.query("endeavor_projects",{filters,sortBy:"sortNum",limit:1})).items[0]?.data;
  const salienceSignals = [];
  if (late && late.dueClockMs <= clockMs)
    salienceSignals.push({actorId,emitterId:"endeavor_deadline",text:late.title + " · due"});
  if (blocked) salienceSignals.push({actorId,emitterId:"material_shortage",
    text:blocked.title + " · material_shortage"});
  return {output:{advanced,hasMore:!!next,remainingSteps:next ? stepsDue(next) : 0},
    salienceSignals,wordedSummary:"Project steps completed · " + advanced};
}
`;
