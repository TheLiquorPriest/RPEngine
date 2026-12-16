// Live §5.1, §5.6. Like board/read, declare only routes missing from
// the checked-in table. Regeneration checks these against the mounted routes.
import type { SteerPress, SteerReply } from "../../shared/steer";
import type { RpeClient, RouteShapes } from "../client";
import type { SteerCall } from "./command-types";

type Request = Parameters<SteerCall>;
type Live = Extract<Request, [`POST /api/v1/${"runs/" | "chats/:chat/lanes/" | "chats/:chat/sessions/"}${string}`
  | "POST /api/v1/chats/:chat/say" | "GET /api/v1/live/receipts/:op", object, object]>;
type Routes = {
  [R in Live as R[0]]: {
    params: R[1]; query: Record<string, never>; joined: false; long: false; paged: false;
    body: R[2] extends { body: infer Body } ? Body : undefined;
    reply: R[0] extends `GET ${string}` ? Pick<SteerReply, "receipt"> : SteerReply;
  }
};

declare module "../../shared/api" {
  interface ApiRoutes extends Routes {}
}

// Narrow before calling so each body and parameter set is checked against
// its own route. A positional reply still has to pass the receipt check.
export function steerCall(client: RpeClient): SteerCall {
  return (...[key, params, options]) => {
    switch (key) {
      case "GET /api/v1/live/receipts/:op":
        return client.call(key, params, options);
      case "POST /api/v1/runs/:run/pause":
      case "POST /api/v1/runs/:run/resume":
        return client.call(key, params, options);
      case "POST /api/v1/runs/:run/stop":
        return client.call(key, params, options);
      case "POST /api/v1/chats/:chat/lanes/:lane/pause":
      case "POST /api/v1/chats/:chat/lanes/:lane/resume":
      case "POST /api/v1/chats/:chat/lanes/:lane/stop":
        return client.call(key, params, options);
      case "POST /api/v1/chats/:chat/sessions/:session/pause":
      case "POST /api/v1/chats/:chat/sessions/:session/resume":
      case "POST /api/v1/chats/:chat/sessions/:session/stop":
        return client.call(key, params, options);
      case "POST /api/v1/chats/:chat/say":
        return client.call(key, params, options);
      case "POST /api/v1/chats/:chat/turns/:turn/say":
        return client.call(key, params, options);
      case "POST /api/v1/runs/:run/agents/:agent/retry":
        return client.call(key, params, options);
      case "POST /api/v1/runs/:run/agents/:agent/runs-on":
        return client.call(key, params, options);
      case "POST /api/v1/runs/:run/agents/:agent/answer":
        return client.call(key, params, options);
      case "POST /api/v1/chats/:chat/approvals/:approval/answer":
        return client.call(key, params, options);
      case "POST /api/v1/jobs/:job/questions/:question/answer":
        return client.call(key, params, options);
      case "POST /api/v1/jobs/:job/answer":
        return client.call(key, params, options);
      case "POST /api/v1/jobs/:job/word":
        return client.call(key, params, options);
    }
  };
}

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
