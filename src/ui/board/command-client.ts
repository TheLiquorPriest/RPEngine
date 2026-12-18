// PLAN §2A. The job record and generation-bound switches.
import type { SteerPress } from "../../shared/steer";
import type { RpeClient, RouteShapes } from "../client";

export type JobSwitch = "cancel" | "hold" | "pause" | "release";
type Change = `POST /api/v1/jobs/:job/${JobSwitch}`;
type Read = "GET /api/v1/jobs/:job/record";
type Selection = { generation?: string; rev?: string; session?: string; chat?: string; turn?: string };
type Press = Omit<SteerPress, "chat"> & { chat?: string };

// These routes already exist in the old table with an empty query. Keep
// the precise query on the wire and expose only the common options there.
type RequestWith<Q> = { signal: AbortSignal; singleAttempt: true; query: Q };
type WithQuery<K extends Change | Read, Q> = RouteShapes<K>["query"] extends Record<string, never>
  ? Omit<RequestWith<Q>, "query"> : RequestWith<Q>;

export function jobRecord(client: Pick<RpeClient, "call">, job: string, query: Selection, signal: AbortSignal) {
  const request: RequestWith<Selection> = { signal, singleAttempt: true, query };
  const options: WithQuery<Read, Selection> = request;
  return client.call("GET /api/v1/jobs/:job/record", { job }, options);
}

export function changeJob(client: Pick<RpeClient, "call">, action: JobSwitch, job: string, press: SteerPress, signal: AbortSignal) {
  const { chat, ...rest } = press;
  const request: RequestWith<Press> = { signal, singleAttempt: true, query: { ...rest, chat: chat ?? undefined } };
  const options: WithQuery<Change, Press> = request;
  return client.call<Change>(`POST /api/v1/jobs/:job/${action}`, { job }, options);
}
