// Assistant uses the same generated routes as the two installed shells.
import type { ApiRoutes, TalkAsk, TalkEntryShown, TalkShown, TalkWork, TalkWorker } from "../../../shared/api";
import type { BoardRun } from "../../../shared/board";

export type CatalogItem = ApiRoutes["GET /api/v1/talks"]["reply"]["items"][number];
export type Locator = Extract<CatalogItem, { kind: "earlier" }>;
export type Inspection = ApiRoutes["POST /api/v1/talks/:talk/earlier"]["reply"];
export type Head = TalkShown;
export type StopTarget = NonNullable<Head["stoppable"]>;
export type Field = Exclude<ApiRoutes["GET /api/v1/talks/:talk/entries/:entry/range"]["query"]["field"], "thinking">;
export type Part = ApiRoutes["GET /api/v1/talks/:talk/entries/:entry/range"]["reply"];
export type Question = NonNullable<BoardRun["asking"]>[number];
export type Receipt = ApiRoutes["GET /api/v1/live/receipts/:op"]["reply"]["receipt"];

// Optional display evidence. Without the exact invocation or approval revision
// from the producer, the corresponding link or action stays unavailable.
export type Saved = TalkEntryShown & { work?: { run: string; generation: string; invocation: string } };
export type Ask = TalkAsk & { rev?: string };
export type Worker = TalkWorker & { parentInvocation?: string };
export type Work = Omit<TalkWork, "asks" | "agents"> & { asks: Ask[]; agents: Worker[] };
export type Page = ApiRoutes["GET /api/v1/talks/:talk"]["reply"];
