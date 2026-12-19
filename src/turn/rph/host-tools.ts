// PLAN §§1,3. One implementation for direct and code-mode calls. Host context
// is derived from the mounted catalog and RPE owner, never from tool arguments.
import type { HostToolCall, HostToolResult, HostToolSpec, JsonObject, JsonValue } from "rp-harness/contracts";
import type { App, PgTx } from "../../app";
import { COMPANY } from "../rooms/company";
import { activeStory, storySpecs } from "../rooms/story";
import { TAP } from "../../store/change-units";
import { deskTool, type DeskWrite } from "../desk-effects";
import type { Turns } from "../lane";
import { definitionsApi, rights } from "./definitions-api";
import { describeChanges, lanes } from "./undo-routes";
import type { RphService } from "./service";

interface Tool {
  name: string;
  description: string;
  family: string;
  parameters: HostToolSpec["inputSchema"];
  replay?: HostToolSpec["replay"];
  tier: string;
  right?: string;
  lane?: string;
  lanes?: (args: JsonObject, ctx: object) => readonly string[] | Promise<readonly string[]>;
  run(args: JsonObject, ctx: object): Promise<{
    content?: HostToolResult["output"]; data?: JsonValue; details?: JsonObject; isError?: boolean; error?: boolean;
  }>;
}

const ASSISTANT_EXCLUDED_FAMILIES = new Set(["reply", "workflow", "revise"]);
const CORE_DIRECT_TOOLS = new Set(["world_query", "world_search", "world_apply", "perceive", "chat_read", "lore_read", "gap_check"]);

export function bindHostTools(service: RphService, turns: Turns, app: App) {
  lanes.set(service, turns);
  const { catalog } = service.daemon;
  async function resolve(id: string) {
    const session = await catalog.getSession(id);
    const user = app.auth.owner ?? app.config.lumiverse.user;
    if (!session || !user || (session.scope.user && session.scope.user !== user)) return;
    const { meta } = await catalog.location(id);
    if (meta.legacy && meta.user && (meta.user !== user || meta.chat !== (session.scope.chat ?? null))) return;
    const chat = session.scope.chat || undefined;
    const key = meta.legacy && typeof meta.session === "string" ? meta.session : id;
    const story = activeStory(service, id);
    if (story && (story.scope.user !== user || story.scope.chat !== chat)) return;
    const scope = story?.scope ?? (chat ? { user, chat, session: key } : { user, session: key });
    if (chat && !(await turns.store.user(user).chat(chat))) return;
    const assistant = session.kind === "assistant";
    const job = session.kind === "job" ? (meta.legacy ? session.scope.legacyId : session.scope.job) : undefined;
    if (assistant && !(await turns.receipts.scopeOf(user, scope.session))) {
      await app.writes.run((db) => db.run(
        'INSERT INTO talk("user", id, chat, opened) VALUES ($1, $2, $3, $4) ON CONFLICT ("user", id) DO NOTHING',
        [user, scope.session, chat ?? null, session.createdAt],
      ), "linking a tool session");
    }
    const thread = await turns.receipts.scopeOf(user, scope.session);
    if (thread && thread.chat !== chat) return;
    const tools = await turns.env.tools.all(scope) as unknown as Tool[];
    return { scope, tools, story, kind: session.kind, job, definition: assistant ? "assistant" : session.scope.definition ?? "author" };
  }

  async function invoke(call: HostToolCall): Promise<HostToolResult> {
    const resolved = await resolve(call.sessionId);
    if (resolved?.kind === "story") {
      if (!resolved.story) return { isError: true, text: "turn_closed" };
      const response = await resolved.story.invoke(call);
      if (response) return response;
    }
    const tool = resolved?.tools.find(t => t.name === call.tool);
    if (!resolved || !tool) return { isError: true, text: "tool_unavailable" };
    const { scope, job, story } = resolved;
    const definition = story ? call.actorId.split(":")[0] : resolved.definition;
    const { user, session } = scope;
    const signal = story?.signal ?? app.builds.stopping;
    const agent = { id: call.actorId, key: call.actorId, plays: call.actorId.split(":")[1], definition, ...(job ? { job } : {}) };
    const run = call.sessionId + "/" + call.conversationId;
    const invocation = JSON.stringify([run, call.actorId, call.callId, call.tool]);
    const right = tool.right && (await rights(turns.env.files, scope, definition === "referee" ? "director" : definition))(tool.right);
    if (tool.right && (!right || right === "no")) return { isError: true, text: "not_held" };
    const permissions: Record<string, { lane: string; setting: string; answer?: { go: boolean } }> = {};
    const write = tool.tier !== "read";
    if (write) {
      let dynamicLanes: readonly string[] = [];
      if (!tool.lane && tool.lanes) {
        try {
          dynamicLanes = await tool.lanes(call.args, { scope, agent, run, callId: call.callId, signal });
        } catch {
          dynamicLanes = [];
        }
      }
      const touchedLanes = tool.lane ? [tool.lane] : dynamicLanes;
      for (const lane of new Set([...touchedLanes, "engine", "story", "external"])) {
        if (!lane) continue;
        const setting = await turns.approvals.permission(scope, lane);
        permissions[lane] = {
          lane,
          setting,
          ...(setting === "confirm" ? { answer: { go: call.approved === true } } : {}),
        };
      }
      for (const lane of touchedLanes) {
        if (!lane) continue;
        const laneSetting = permissions[lane]?.setting;
        if (laneSetting === "never") return { isError: true, text: "lane_disabled" };
        if (laneSetting === "confirm" && call.approved !== true) return { isError: true, text: "approval_denied" };
      }
    }
    const destination = scope.chat ?? (typeof call.args.chat === "string" ? call.args.chat : undefined);
    if (destination && !(await turns.store.projections.isCurrent(user, destination))) {
      await turns.store.projections.ensureReady(user, destination);
    }
    const hostDesk: DeskWrite | undefined = !story && deskTool(tool.name) ? {
      ids: [], replayed: false,
      async authorize(owner, chat) {
        signal.throwIfAborted();
        if (owner !== user || chat !== destination || !(await turns.store.user(owner).chat(chat))) throw new Error("desk.scope");
      },
      async record(owner, chat, warm, perform) {
        await this.authorize(owner, chat);
        await warm();
        const { changes, undo, advised } = await app.writes.run(async () => {
          await this.authorize(owner, chat);
          return await perform();
        }, "applying a desk edit", signal, `${owner}:${chat}`);
        this.ids = changes.map(c => c.id);
        return { undo, advised };
      },
      undo: async (owner, chat, edit) => {
        await hostDesk!.authorize(owner, chat);
        if (edit !== call.args.edit) return false;
        const row = await app.db.get<{ id: number }>(
          `SELECT id FROM change WHERE "user"=$1 AND chat=$2 AND ${TAP}=$3 ORDER BY id LIMIT 1`,
          [owner, chat, edit],
        );
        if (!row) return false;
        const done = await turns.receipts.undoAll(owner, [row.id], undefined, await turns.receipts.limits(scope), signal);
        hostDesk!.ids = done.changes.map(c => c.id);
        return !!hostDesk!.ids.length;
      },
    } : undefined;
    const keepChanges = (db: PgTx, ids: number[]) =>
      turns.receipts.keepHostChanges(db, scope, tool.name, call.callId, invocation, ids, signal, destination, job);
    const execute = () => tool.run(call.args, { scope, agent, run, callId: call.callId, signal, right, permissions, ...(!story && { keepChanges }), hostDesk, onUpdate() {} });
    let result: Awaited<ReturnType<Tool["run"]>>;
    try {
      result = await (write && !story ? app.writes.trackChanges(keepChanges, execute) : execute());
    } catch (error) {
      return { isError: true, text: error instanceof Error ? error.message : String(error) };
    }
    const text = result.content?.flatMap(block => block.type === "text" ? [block.text] : []).join("\n") ?? "";
    const answer: HostToolResult = {
      text,
      ...(result.content ? { output: result.content } : {}),
      ...(result.details ? { details: result.details } : {}),
      ...(result.data !== undefined ? { structuredOutput: result.data } : {}),
      ...(result.isError || result.error ? { isError: true } : {}),
    };
    if (!write || story) return answer;
    const changes = (await app.db.all<{ change: number }>(
      'SELECT change FROM talk_change WHERE "user"=$1 AND talk=$2 AND call=$3 AND invocation=$4 ORDER BY change',
      [user, session, call.callId, invocation],
    )).map(r => r.change);
    if (!changes.length) return answer;
    const { rows } = await describeChanges(turns, user, changes);
    const worded = rows.map(({ change, op, words, with: others }) => ({ change, op, words, with: others }));
    const chat = rows[0]?.chat ?? null;
    const summary = worded.map(r => r.words ?? r.op).join("\n");
    if (chat) app.live.publish(chat, { kind: "state", data: {} });
    return { ...answer, receipt: { changes, worded, chat, summary } };
  }
  service.setHostTools({
    async definitions({ sessionId }) {
      const result = await resolve(sessionId);
      if (!result) return [];
      const operations = result.kind === "story" && result.scope.chat
        ? await storySpecs(turns, { ...result.scope, chat: result.scope.chat }) : [];
      const opNames = new Set(operations.map(op => op.name));
      const allDefs = await definitionsApi(app, turns.env).definitions.list(result.scope).catch(() => []);
      const storyNames = new Set<string>([...COMPANY, "character", "ensemble"]);
      const activeDefs = result.kind === "story"
        ? allDefs.filter(d => !d.off && storyNames.has(d.name))
        : allDefs.filter(d => d.name === result.definition);
      const held = new Set<string>(CORE_DIRECT_TOOLS);
      for (const d of activeDefs) for (const name of d.tools) held.add(name);
      const isExcluded = (tool: Tool) => {
        if (result.kind === "assistant" && ASSISTANT_EXCLUDED_FAMILIES.has(tool.family)) return true;
        if (!activeDefs.length) return false;
        return activeDefs.every(d => d.outOfReach.includes(tool.family) || d.outOfReach.includes(tool.name));
      };
      const laneCache = new Map<string, string>();
      const lanePermission = async (lane: string | undefined): Promise<string> => {
        if (!lane) return "auto";
        let cached = laneCache.get(lane);
        if (cached === undefined) {
          cached = await turns.approvals.permission(result.scope, lane);
          laneCache.set(lane, cached);
        }
        return cached;
      };
      const scoped: HostToolSpec[] = [];
      for (const t of result.tools) {
        if (opNames.has(t.name) || isExcluded(t)) continue;
        const direct = held.has(t.name);
        let confirmLane: string | undefined;
        if (t.tier !== "read") {
          if (t.lane) {
            if (await lanePermission(t.lane) === "confirm") confirmLane = t.lane;
          } else if (t.lanes) {
            for (const candidate of ["engine", "story", "external"] as const) {
              if (await lanePermission(candidate) === "confirm") {
                confirmLane = candidate;
                break;
              }
            }
          }
        }
        scoped.push({
          name: t.name,
          description: t.description,
          inputSchema: t.parameters,
          replay: t.replay ?? (t.tier === "read" ? "safe" : "unsafe"),
          ...(!direct ? { namespace: t.family, deferred: true } : {}),
          ...(confirmLane ? {
            requiresApproval: true,
            approvalPreview: { lane: confirmLane, family: t.family, tool: t.name },
          } : {}),
        });
      }
      return operations.concat(scoped);
    },
    invoke,
  });
}
