// The story lane's public face: what the application registers (its tables, and its area of the store, whose changes fold along the
// path with the engine's), and what the turn lane calls (the tools for a chat, the brief for a turn, the record's parts for the story
// so far, what the record covers and the facts counted from it, the session a turn plays in). Taking back a sub-agent's or a continue's
// story writes, and joining a continue's held writes to the turn it extended, are the store's own.

export { STORY_MIGRATIONS } from "./schema";
export { type HorizonEntry, horizonOf, openSceneOf, openThreadsOf, STORY_AREA_ID, STORY_OPS, STORY_STORE_AREA, storySliceOf, type OverlayDoc, type StoryItemDoc, type StorySlice } from "./fold";
export { type LeftOpen, leftOpen, type OpenThread } from "./open";
export { storyTools, STORY_TOOLS } from "./tools";
export { sceneDigest, storyBrief, storyRecordParts, type SceneDigestFields, type StoryBrief, type StoryBriefFields, type StoryPoint } from "./brief";
export { namesOf, STORY_ANSWERS, STORY_DEFAULTS, type LoreOverlay, type StoryDeps, type StorySettings } from "./kit";
export { STORY_LANE, STORY_OPERATIONS, THREAD_ENDS, type ThreadEnd } from "./write";
export { nameKey, recordStory, STORY_PARTS, storyHead, StoryRecord, untoldCommitments, writeStory, type StoryItem, type StoryPart, type StoryRecorded, type StoryRow, type StoryWrite, type StoryWriter, type UntoldCommitment } from "./record";
export { storyCoverage, type StoryCoverage } from "./cover";
export { STORY_FACT_DEFAULTS, STORY_FACT_DEFS, storyFacts, type StoryFacts, type StoryFactSettings, type StoryFactsDeps } from "./facts";
export { closeOpenScene, sceneSession, type SceneSession } from "./sessions";
export { STORY_FACT_SETTING_DEFS, STORY_SETTING_DEFS, STORY_SETTINGS, STORY_SETTINGS_RETIRED, STORY_SO_FAR_SETTING_DEFS } from "./settings";
export { STORY_CORRECT_PATH, STORY_COVERAGE_PATH, STORY_PATH, STORY_SO_FAR_PATH, STORY_STRIKE_PATH, STORY_TIMELINE_PATH, storyRoutes, type StoryRoutesDeps } from "./routes";
export {
  type StoryAnswer,
  type StoryCorrect,
  type StoryCorrected,
  type StoryCoverageAnswer,
  type StoryHorizonEntry,
  type StoryItemShown,
  type StoryList,
  type StoryListPart,
  type StorySoFarAnswer,
  type StoryStrike,
  type StoryStruck,
  type StoryTimelinePage,
  type StoryTimelineRow,
  type StoryWriteShown,
} from "./shapes";
