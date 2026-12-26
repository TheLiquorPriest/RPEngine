// CORE §§9.2, 15.4. Source references are bookmarks. Never resolve them through an objective read.
export const investigationSource = `
async function openBoard() {
  const boardId = args.boardId ?? key("case");
  await fresh("case_boards",boardId);
  await live(args.ownerEntityId,"person");
  return save("case_boards",boardId,{...args,boardId,status:"open",nextRow:0},"Opened " + args.title + ".");
}
async function openCase() {
  const b = await find("case_boards",args.boardId);
  if (b.ownerEntityId !== args.actorEntityId || b.status !== "open") throw Error("Choose an open case of your own.");
  return b;
}
function boardLink(b) {
  return {ownerEntityId:b.ownerEntityId,boardId:b.boardId};
}
async function onBoard(table,id) {
  const entry = await find(table,id);
  if (entry.boardId !== args.boardId || entry.ownerEntityId !== args.actorEntityId || entry.status === "archived")
    throw Error("Choose an active entry on this board.");
  return entry;
}
async function pinClue() {
  const board = await openCase();
  const parent = boardLink(board);
  const pinId = args.pinId ?? key("clue");
  const old = args.pinId && await onBoard("clue_pins",pinId);
  const sourceRef = args.sourceRef ?? old?.sourceRef ?? (args.sourceKind === "manual" ? pinId : undefined);
  if (!sourceRef || old && (old.sourceKind !== args.sourceKind || old.sourceRef !== sourceRef))
    throw Error("Choose a source or make a separate note.");
  const {title,sourceKind,excerptMd} = args;
  let posY = args.posY ?? old?.posY;
  if (posY == null) {
    posY = board.nextRow;
    await bp.put("case_boards",board.boardId,{...board,nextRow:safe(posY + 1)});
  }
  const pin = {...parent,pinId,createdClockMs:old?.createdClockMs ?? clockMs,sourceKind,sourceRef,title,excerptMd:excerptMd ?? old?.excerptMd,
    posX:args.posX ?? old?.posX ?? 0,posY,status:"active",visibleToEntityIds:[parent.ownerEntityId]};
  return save("clue_pins",pinId,pin,"Pinned " + title + ".");
}
async function connect() {
  const parent = boardLink(await openCase());
  const {fromPinId,toPinId,relationKind,label} = args;
  if (fromPinId === toPinId) throw Error("Choose two different clues.");
  await onBoard("clue_pins",fromPinId);
  await onBoard("clue_pins",toPinId);
  const edgeId = JSON.stringify([parent.boardId,fromPinId,toPinId,relationKind]);
  return save("evidence_edges",edgeId,{...parent,edgeId,fromPinId,toPinId,relationKind,label},"Connected clues · " + label);
}
async function logTheory() {
  const parent = boardLink(await openCase());
  const {statement,confidence,contradictionNote,hypothesisId = key("theory")} = args;
  if (args.hypothesisId) await onBoard("working_hypotheses",hypothesisId);
  const result = await save("working_hypotheses",hypothesisId,{...parent,hypothesisId,statement,confidence,contradictionNote},
    "Saved your theory · " + statement);
  if (contradictionNote) {
    await bp.readEntity(parent.ownerEntityId);
    result.salienceSignals = [{actorId:parent.ownerEntityId,emitterId:"open_contradiction",text:contradictionNote}];
  }
  return result;
}
async function archive() {
  await openCase();
  const pin = await onBoard("clue_pins",args.pinId);
  return save("clue_pins",pin.pinId,{...pin,status:"archived"},"Archived " + pin.title + ".");
}
`;
