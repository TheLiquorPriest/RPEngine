// The engine's interface for agents (plan §6.8): what the turn (`src/turn/`) calls to hand RPH the
// engine's tools, and the faces other modules fill in (what time brings due, the state search, the
// fact store, squares and maps).

export { engineTools, ENGINE_TOOLS, FIXED_TOOLS, ANSWERS_PART, answerLines } from "./tools";
export { stateScan } from "./search";
export { HISTORY_PARTS, type HistoryTexts, historyLines, historyTexts, installHistoryLines, installHistoryTexts, isHistoryFile, linesOf, withHistoryLines } from "./history-lines";
export { bestiaryOf, bestiaryRow, rulesetData, rulesetEntry, rulesetParts, rulesetPlayed, BESTIARY_TABLE, BESTIARY_COLUMNS, BESTIARY_SCHEMA, type BestiaryRow, type RulesetPart } from "./bestiary";
export { OPERATIONS, OPERATION_NAMES } from "./apply";
export { DELIVER_OP, PROMISE_OP, PROMISES } from "./ops-promise";
export { FRICTION } from "./friction";
export { allPromises, deliverCallFor, isPromised, promiseOf, promisesOf, type PromiseMark } from "../places/fold";
export { evaluateStandard, isPromiseLive, livePromiseOf, livePromises, standsInOrOn } from "../places/promises";
export { TRIAL } from "./trials";
export { foldInputsOnto } from "./reading";
export { shippedTexts, SHIPPED_GUIDANCE, Lines, Template, toolText, type GuidanceFiles, type TextKind, type ToolText } from "./texts";
export {
  IFACE_DEFAULTS,
  IFACE_SETTING_DEFS,
  IFACE_SETTINGS,
  type DueItem,
  type DueList,
  type DueListing,
  type EngineDeps,
  type FactStore,
  type FactWrite,
  type IfaceSettings,
  type SearchKind,
  type StateHit,
  type StateSearch,
  type ToolSpec,
  type Writes,
} from "./kit";
export { emitImprovisedLine, provenanceOf, SOURCE_KINDS, type Cited, type Provenance } from "./source";
export { classifyCastOp, classifyStoryOp, classifyWorldOp, improviseBoxFlags, summarizeNear, type ImprovisedRecordInput, type ImprovisedTarget, type ImprovisePort } from "./improvise";
export { isCastMakingOp, isCastNearLook, isStoryMakingOp, isStoryNearLook, isWorldMakingOp, isWorldNearLook, localNearSearch, NEAR_CAST_OPS, NEAR_STORY_OPS, NEAR_WORLD_OPS, nearData, renderNear, type NearAsk, type NearBearing, type NearLookPort, type NearResult, type NearStanding } from "./near";
export { timelapseOperation } from "./time-press";
export { MAP_TOOLS } from "./maptools";
export type { GridMoves, MapLayer, MapPrinted, MapView } from "./map/ports";
export { gridMoves, MAP_ANSWERS, mapLines, mapView, mapWording, NO_WORDING, noMapWords, type MapWording } from "./map/index";
