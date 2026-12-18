// The Assistant's `connections` family: the model layer's connections, as the Connections page lists, tests and changes them
// (`src/app/connections.ts`). The tools call the page's own service (`connectionsService`), so a connection is listed, tested,
// made the default, renamed, given another model, removed and checked for the reply's tags exactly as the page does it. No tool reads,
// writes or says a key or a sign-in's token: a connection is listed with whether a key is set, and a key or a sign-in is the
// user's to give on the Connections page, which the tools' words say.

import type { JsonValue } from "rp-harness/contracts";
import type { DefinitionRun } from "../../app/host-contracts";
import { type ConnectionShown, type ConnectionsService, connectionsService } from "../../app";
import { TEXT } from "../../iface/kit";
import { NO_CHAT } from "../../tree";
import { NO_SESSION } from "../../turn";
import { webShownOf } from "../../turn/web";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { plain } from "../plain";
import { refusing } from "../refused";

/** Where each of what an agent runs on comes from. */
type RunFrom = DefinitionRun["from"];

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The page's service over the connections of the user this RPE belongs to. */
function serviceOf(call: AssistantCall): ConnectionsService {
  const turns = call.deps.turns();
  return connectionsService(turns.harness.models, turns.harness.jobs, () => call.deps.app.config.lumiverse.user ?? call.scope.user, call.deps.app.log);
}

/** Which agent of the thread's chat (or of the shared levels, in a talk of no chat) runs on which connection and model, as the Agents page says it: each of the three with where it comes from, and the profile in force. */
async function agentsOf(call: AssistantCall): Promise<{ agent: string; off: boolean; connection: { id: string; name: string } | null; model: string | null; effort: string | null; from: RunFrom; profile: string | null }[]> {
  const found = await call.deps.turns().harness.definitions.list({ user: call.scope.user, chat: call.scope.chat ?? NO_CHAT, session: NO_SESSION });
  return found.map((d) => ({ agent: d.name, off: d.off, connection: d.runsOn.connection === null ? null : { id: d.runsOn.connection.id, name: d.runsOn.connection.name }, model: d.runsOn.model, effort: d.runsOn.effort, from: d.runsOn.from, profile: d.runsOn.profile }));
}

/** A connection as the tool tells it: the page's view, whose key is only whether one is set. */
function told(c: ConnectionShown, agents: readonly string[] = []): JsonValue {
  return { ...c, agents: [...agents] };
}

export const family: AssistantFamily = {
  name: "connections",
  tools: [
    {
      name: "connections_list",
      tier: "read",
      replay: "safe",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        const [list, agents] = await Promise.all([serviceOf(call).list(), agentsOf(call)]);
        const reply = call.reply();
        if (list.connections.length === 0) return reply.line("connections_none").data({ default: list.default, agents: plain(agents) });
        const on = (id: string): string[] => agents.filter((a) => a.connection?.id === id).map((a) => a.agent);
        return reply.line("connections_listed", { n: list.connections.length, one: list.connections.length === 1 }).data({ default: list.default, connections: list.connections.map((c) => told(c, on(c.id))), agents: plain(agents) });
      },
    },
    {
      name: "connection_test",
      tier: "read",
      reading: false,
      properties: { connection: TEXT },
      required: ["connection"],
      example: { connection: "Harbour" },
      async run(args, call) {
        const service = serviceOf(call);
        const ref = text(args.connection);
        const found = await service.find(ref);
        if (found === undefined) return call.reply().line("connection_unknown", { connection: ref }).fail();
        const tested = await service.test(found.id, call.signal);
        const reply = call.reply();
        return (tested.ok ? reply.line("connection_works", { name: found.name, ms: tested.ms, model: tested.model }) : reply.line("connection_failed", { name: found.name, ms: tested.ms, error: tested.error })).data({ connection: found.id, name: found.name, ...tested });
      },
    },
    {
      name: "connection_default",
      tier: "write",
      properties: { connection: TEXT },
      required: ["connection"],
      example: { connection: "Harbour" },
      async run(args, call) {
        const service = serviceOf(call);
        const ref = text(args.connection);
        const found = await service.find(ref);
        if (found === undefined) return call.reply().line("connection_unknown", { connection: ref }).fail();
        return await refusing(call, async () => {
          const was = (await service.list()).default;
          await service.setDefault(found.id);
          const reply = call.reply().line("connection_made_default", { name: found.name }).data({ connection: found.id, name: found.name, was });
          // The page has no Undo of it: the old default is made the default again.
          return receipt(reply, { changed: [`connection:${found.id}`], changes: [] });
        });
      },
    },
    {
      name: "connection_set",
      tier: "write",
      properties: { connection: TEXT, name: TEXT, model: TEXT },
      required: ["connection"],
      example: { connection: "Harbour", model: "the-larger-model" },
      async run(args, call) {
        const service = serviceOf(call);
        const ref = text(args.connection);
        const found = await service.find(ref);
        if (found === undefined) return call.reply().line("connection_unknown", { connection: ref }).fail();
        const name = text(args.name);
        const asked = typeof args.model === "string";
        if (name === "" && !asked) return call.reply().line("connection_nothing", { name: found.name }).fail();
        return await refusing(call, async () => {
          const model = text(args.model);
          const after = await service.change(found.id, { ...(name === "" ? {} : { name }), ...(asked ? { model: model === "" ? null : model } : {}) });
          const reply = call.reply().line("connection_changed", { was: found.name, name: after.name, model: after.model ?? "none" }).data({ connection: told(after), before: { name: found.name, model: found.model ?? null } });
          // The page has no Undo of it: the old name and model are set again.
          return receipt(reply, { changed: [`connection:${found.id}`], changes: [] });
        });
      },
    },
    {
      name: "connection_remove",
      asks: true,
      tier: "write",
      properties: { connection: TEXT },
      required: ["connection"],
      example: { connection: "Harbour" },
      async run(args, call) {
        const service = serviceOf(call);
        const ref = text(args.connection);
        const found = await service.find(ref);
        if (found === undefined) return call.reply().line("connection_unknown", { connection: ref }).fail();
        return await refusing(call, async () => {
          await service.remove(found.id);
          const reply = call.reply().line("connection_removed", { name: found.name }).data({ connection: found.id, name: found.name, wasDefault: found.default });
          // The key goes with the connection, and the page has no Undo of it.
          return receipt(reply, { changed: [`connection:${found.id}`], changes: [] });
        });
      },
    },
    {
      name: "connection_tag_check",
      tier: "write",
      properties: { connection: TEXT },
      required: ["connection"],
      example: { connection: "Harbour" },
      async run(args, call) {
        const service = serviceOf(call);
        const ref = text(args.connection);
        const found = await service.find(ref);
        if (found === undefined) return call.reply().line("connection_unknown", { connection: ref }).fail();
        const started = await service.tagCheck(found.id);
        if ("refusal" in started) return call.reply().line("tag_check_refused", { name: found.name, why: started.refusal.refused }).data({ connection: found.id, refusal: started.refusal }).fail();
        const reply = call.reply().line("tag_check_started", { name: found.name, job: started.job.id }).data({ connection: found.id, job: { id: started.job.id, agent: started.job.agent, state: started.job.state, started: started.job.started } });
        // A job is stopped on the Jobs page: the check has no Undo.
        return receipt(reply, { changed: [`job:${started.job.id}`], changes: [] });
      },
    },
    {
      name: "web_provider_read",
      tier: "read",
      replay: "safe",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        const shown = await webShownOf(call.deps.app.secrets);
        // Only whether a key is kept: the address and that, never the key.
        return call.reply().line(shown.address === null ? "web_none" : "web_set", { address: shown.address ?? "", key: shown.key }).data({ address: shown.address, key: shown.key });
      },
    },
  ],
};
