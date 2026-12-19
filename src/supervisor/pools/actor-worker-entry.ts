// CORE §§1.2–1.3. Keep a single session's warm guard in the actor isolate behind Chord.
import { createHost, defineFacet, type EventSource } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { LeafPlane, PoolStats } from "./terminal-pool";
import { serializeStructuredError } from "../ipc";
import { startWorkerPlane } from "../planes";
import {
  ActorContract, ActorKind, actorFrame, readActorFrame, actorLink, InlineCodemodeSandbox,
  type ActorRequest, type BlueprintCall,
} from "./actor-pool";

const transport = actorLink((frame, transfer) => postMessage(frame, transfer));
self.onmessage = event => transport.deliver(event.data);
const host = createHost({
  address: ActorKind({}), principal: { kind: "actor" },
  onError: error => postMessage({ error: serializeStructuredError(error) }),
});
host.accept(transport.link, { principal: { kind: "control" }, trusted: true }, BACKGROUND_CONTEXT);
const arena = await InlineCodemodeSandbox.create();
type ChildResources = { plane: LeafPlane; snapshot: PoolStats };
let events: EventSource<ChildResources>;
const supervisor = startWorkerPlane("worker-actor", arena, (plane, snapshot) => events.emit({ plane, snapshot }));
const facet = defineFacet(service => {
  service.serve(ActorContract, (_params, _principal, owner) => ({
    resources: events = owner.events<ChildResources>(),
    cancel: id => supervisor.cancel(id),
    async drain() {
      await supervisor.close();
      const stats = supervisor.resources();
      return (stats["worker-terminal"]?.workers ?? 0) + (stats["worker-blueprint"].workers ?? 0);
    },
    async heartbeat() {
      const { heapUsed, rss } = process.memoryUsage();
      return { heapMiB: heapUsed / 1048576, rssMiB: rss / 1048576 };
    },
    async execute(frame, context) {
      try {
        const { op, actorKey, input, deadlineAtMs } = readActorFrame<ActorRequest>(frame);
        if (!op.moduleUrl && op.name !== "guard.invoke") throw new Error("Unknown actor operation");
        const value = op.moduleUrl
          ? await supervisor.receive(op, input, {
            deadlineAtMs, actorKey, signal: context.abortSignal, telemetry: context.telemetry,
          })
          : await arena.execute(input as BlueprintCall, context.abortSignal);
        return actorFrame({ value });
      } catch (error) {
        return actorFrame({ error: serializeStructuredError(error) });
      }
    },
  }));
});
await host.load([{ name: "rpe.actor.kernel", facet }], BACKGROUND_CONTEXT);
const { heapUsed, rss } = process.memoryUsage();
postMessage({ ready: true, heapMiB: heapUsed / 1048576, rssMiB: rss / 1048576 });
