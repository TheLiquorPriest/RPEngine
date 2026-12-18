// W3–W4. Real Chord transports backed by invented, in-memory catalog and
// session snapshots. No application instance, credentials or provider calls.
import { constant, createHost, defineFacet, memoryLinkPair, type Implementation, type Link } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { CatalogContract, ConversationContract, RoomContract, type ActorSummary, type RoomSummary, type RoomMessage,
  type ArtifactReadView, type ArtifactListView, type ContextInventory, ServerKind, SessionContract, SessionKind, type EntryRecord, type SessionSummary } from "rp-harness/client";
import { CHAT, USER } from "../../../test/ui/recorded";

const catalog: SessionSummary[] = [];
function add(id: string, kind: SessionSummary["kind"], title: string, scope: Record<string, string>) {
  const now = Date.now();
  const row = { id, kind, title, scope, createdAt: now, updatedAt: now, archived: false };
  catalog.unshift(row);
  return row;
}
for (const chat of [CHAT, "chat-1"]) {
  add("story-" + chat, "story", "Calder Quay", { user: USER, chat });
  add("tide-" + chat, "assistant", "The missing tide tables", { user: USER, chat });
  add("lamp-" + chat, "assistant", "The lighthouse keeper", { user: USER, chat });
}
add("general", "assistant", "Planning the next chapter", { user: USER });
add("author", "standing", "Author", { user: USER, chat: CHAT, key: "author", definition: "author" });
add("job-3", "job", "Chapter notes", { user: USER, chat: CHAT });
add("job-2", "job", "Rebuilding the harbor record", { user: USER, chat: CHAT });

function view(id: string, conversationId = 1) {
  const user = (text: string) => ({ kind: "pi.user", model: [{ role: "user", content: text }] });
  const reply = (text: string) => ({ kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text }] }] });
  const history = id.startsWith("story-") ? [
    user("Which details of the crossing can we give Ash from here?"),
    reply("The lamps reach the near side of the channel. Beyond the pilings there is only the sound of oars."),
    user("Leave space for Ash to decide whether to hail the boat."),
    reply("I’ll hold the crossing at the second bell. Moira has a clear view of the empty berth and can show Ash the cut rope."),
  ] : [
    user("Where did the crew last see the light?"),
    reply("At the end of the pier, just after the second bell. The log says the fog had lifted over the outer reef. The keeper could see all the way to the old customs house, but the ferry had already slipped its moorings.\n\n**One detail is still open.** The harbor clock stopped during the storm, so the bell is a better guide than the time in the ledger."),
    user("Add the keeper’s account to the harbor notes. Leave the ferry’s destination open."),
    { kind: "pi.tool-result", model: [{ role: "toolResult", toolName: "Read record", content: [{ type: "text", text: "The harbor log, entries 4–7." }] }] },
    { kind: "pi.tool-result", model: [{ role: "toolResult", toolName: "Update record", content: [],
      details: { receipt: { summary: "Harbor notes", worded: [{ change: 41, words: "Added the keeper’s sighting at the second bell." }] } } }] },
    reply("The keeper’s account is in **Harbor notes**. The ferry’s destination is still unknown."),
  ];
  const before = id.startsWith("lamp-") ? 2500 : 0;
  return { conversation: { id: conversationId },
    docs: { "pi.agent": { model: { provider: "anthropic", modelId: "claude-sonnet-4" }, thinkingLevel: "high" } }, ...(before && { before }), entries: id.startsWith("new-") ? [] :
    history.map((entry, i) => ({ ...entry, id: before + i + 1, conversationId })) };
}

function conversation(id: string, child = 1) {
  const snapshot = view(id, child);
  const items: ContextInventory["items"] = snapshot.entries.map((entry, i) => ({
    entryId: entry.id,
    kind: entry.kind === "pi.user" ? "user" : entry.kind === "pi.assistant" ? "assistant" : "tool_result",
    inContext: true,
    tokens: [24, 108, 34, 1258, 452, 44][i],
    omitted: false,
    preview: typeof entry.model?.[0]?.content === "string" ? entry.model[0].content.slice(0, 80) : "Preview entry",
    attachment: ([undefined, "reference", undefined, "required_read", "required_outlined"] as const)[i],
  }));
  return {
    view: constant(snapshot) as unknown as Implementation<typeof SessionContract>["view"],
    contextInventory: constant({ capacity: 64000, tokens: items.reduce((sum, row) => sum + (row.tokens ?? 0), 0), items }),
  };
}

function company() {
  const actors: ActorSummary[] = ["lead", "director", "referee", "gm", "author", "character:moira"].map((id, i) =>
    ({ id, name: ["Lead", "Director", "Referee", "GM", "Author", "Moira"][i]!, conversationId: i + 1 }));
  const stage = "play/quay", knot = "play/director/referee";
  const messages: RoomMessage[] = [];
  function say(roomId: string, actorId: string, text: string) {
    const id = messages.filter(m => m.roomId === roomId).length + 1;
    const message = { id, roomId, actorId, text, at: Date.now() };
    messages.push(message);
    return message;
  }
  say(stage, "director", "The second bell sounds across Calder Quay. Who can see the ferry?");
  say(stage, "character:moira", "“Look at the line, Ash. That rope didn’t break.”");
  say(stage, "gm", JSON.stringify({ trial: { title: "Spot the cut", roll: 17, target: 14, margin: 3, outcome: "Success" } }));
  say(knot, "referee", "Ash can see the knife marks. The ferryman is still out of sight.");
  const rooms: RoomSummary[] = [
    { id: stage, members: actors.slice(1).map(a => a.id), revision: 3, messageCount: 3, parts: {} },
    { id: knot, members: ["director", "referee"], revision: 1, messageCount: 1, parts: {} },
    { id: "outline", members: ["author"], revision: 4, messageCount: 0, parts: {
      "turn-31/b1": "Let the fog lift just enough to reveal the empty berth.",
      "turn-31/b2": "Moira offers Ash the severed line. Wait for his answer.",
    } },
    { id: "reply", members: ["author"], revision: 7, messageCount: 0, parts: {
      "turn-31/open": "On the second stroke the wind changed, and the fog came apart like wool on a comb. There was the pier, wet and black, and there was the pale square of water where the ferry ought to be.",
      "turn-31/rope": "Moira bent down. When she straightened she had the end of the mooring line in her hand. A single twist of hemp uncurled in the wind.\n\n“Look at the line, Ash. That rope didn’t break.”",
    } },
  ];
  return { actors, rooms, messages, say, knot };
}

const unsupported = async (): Promise<never> => { throw Error("Not available in preview."); };
const server = createHost({ address: ServerKind({}), principal: { kind: "server" }, onError: console.error });
server.route(SessionKind, {
  authorize: () => true,
  async resolve(address) {
    const [link, parent] = memoryLinkPair();
    const principal = { kind: "worker" };
    const worker = createHost({ address, principal, onError: console.error });
    worker.connect(parent, { principal: { kind: "server" }, trusted: true }, context);
    const { actors, rooms, messages, say, knot } = company();
    let submission = 0;
    const accept = async ({ conversationId = 1 }: { conversationId?: number }) => ({ id: ++submission, conversationId });
    const facet = defineFacet(host => {
      host.serve(ConversationContract, ({ id, conversationId }) => conversation(id, conversationId));
      host.serve(RoomContract, ({ roomId }, _p, self) => {
        const summary = rooms.find(room => room.id === roomId);
        if (!summary) throw Error("Unknown room");
        const current = self.writable({ ...summary });
        function check(actorId?: string) {
          if (!actorId || !summary?.members.includes(actorId)) throw Error("Outside this room");
        }
        return {
          room: self.derive([current], ([row]) => roomId === knot
            ? { id: roomId, members: [], parts: {}, revision: 0, messageCount: 0 } : row),
          async listMessages({ actorId, before, limit = 50 }) {
            check(actorId);
            return messages.filter(m => m.roomId === roomId && (!before || m.id < before)).slice(-limit);
          },
          async postMessage({ actorId, text }) {
            check(actorId);
            const row = say(roomId, actorId, text);
            summary.messageCount++;
            summary.revision++;
            current.set({ ...summary });
            return row;
          },
          updatePart: unsupported, addMember: unsupported, removeMember: unsupported,
        };
      });
      host.serve(SessionContract, ({ id }, _p, self): Implementation<typeof SessionContract> => {
        const story = id.startsWith("story-");
        const questions = self.writable(id === "job-2" || story ? [{ taskId: 1, key: "source", question: "Which account should the record follow?", choices: ["The keeper", "The ferry crew"] }] : []);
        const approvals = self.writable(id.startsWith("tide-") || story ? [{ taskId: 2, key: "save", digest: "preview", tool: "Write note", args: { path: "harbor/chapter", name: "Second bell" } }] : []);
        const roster = self.writable(story ? actors : []);
        const records: ArtifactReadView[] = story ? [
          { id: "outline", kind: "outline", revision: 4, locked: true, text: Object.values(rooms[2]!.parts).join("\n") },
        ] : [];
        let workflow: Pick<ArtifactListView, "workflow" | "turnId" | "facts" | "obligations"> = {
          workflow: story ? "scene" : null, turnId: story ? "turn-31" : null, facts: {},
          obligations: story ? ["outline", "reply"].map(kind =>
            ({ id: kind, kind, active: true, satisfied: kind === "outline" })) : [],
        };
        return {
          pid: constant(1), ...conversation(id), taskGraph: constant({ tasks: {} }),
          rooms: constant(story ? rooms.filter(r => r.id !== knot) : []),
          actors: self.derive([roster], ([rows]) => rows),
          async ensureActor({ id, name, standing }) {
            let actor = roster.value.find(a => a.id === id);
            if (!actor) {
              actor = { id, name: name ?? id, conversationId: roster.value.length + 2 };
              roster.set([...roster.value, actor]);
            }
            return { ...actor, standing: standing ?? false };
          },
          async listRoomsForActor({ actorId }) {
            return story ? rooms.filter(r => r.id !== knot || r.members.includes(actorId)) : [];
          },
          async setWorkflow({ workflow: name, turnId, required, facts }) {
            workflow = { workflow: name ?? null, turnId: turnId ?? null, facts: facts ?? {},
              obligations: (required ?? []).map(item => ({ ...item, active: true, satisfied: false })) };
            return true;
          },
          async listArtifacts({ limit }) {
            const items = records.map(({ text, ...meta }) => meta);
            return { ...workflow, items: items.slice(0, limit), total: items.length };
          },
          async readArtifact({ id, revision }) {
            return records.find(r => r.id === id && (!revision || revision === r.revision)) ?? null;
          },
          async mutateArtifact({ action, id, text, kind, revision }) {
            const existing = records.find(r => r.id === id);
            if ((action === "create") === !!existing || (revision && revision !== existing?.revision))
              return { ok: false, error: "Check the artifact revision." };
            const item = existing ?? { id, kind: kind ?? id, text: "", revision: 0, locked: false };
            if (!existing) records.push(item);
            item.text = text ?? item.text;
            item.locked = action === "lock";
            item.revision++;
            return { ok: true, item };
          },
          pendingQuestions: self.derive([questions], ([rows]) => rows),
          pendingApprovals: self.derive([approvals], ([rows]) => rows),
          ping: async () => ({ id, pid: 1, conversationId: 1 }),
          submit: accept, continueRun: accept, abort: async () => true, async entries({ maxEntryId = 2500, limit = 50 }) {
            const items = Array.from({ length: Math.min(maxEntryId, limit) }, (_, offset) => {
              const n = maxEntryId - offset;
              return { id: n, conversationId: 1, kind: "pi.assistant", model: [{ role: "assistant", content: [
                { type: "text", text: "Harbor log " + n + ". The crew marked the channel as the tide began to turn. The passage along the breakwater is clear." },
              ] }] } as unknown as EntryRecord;
            });
            return { items, ...(maxEntryId > limit && { next: { before: maxEntryId - limit } }) };
          },
          configure: unsupported, fork: unsupported, compact: unsupported, windowOp: unsupported,
          async answerApproval({ taskId, key, digest }) {
            const item = approvals.value.find(a => a.taskId === taskId && a.key === key && a.digest === digest);
            if (item) approvals.set(approvals.value.filter(a => a !== item));
            return !!item;
          },
          async answerQuestion({ taskId, key }) {
            const item = questions.value.find(q => q.taskId === taskId && q.key === key);
            if (item) questions.set(questions.value.filter(q => q !== item));
            return !!item;
          },
          excise: unsupported,
        };
      });
    });
    await worker.load([{ name: "preview-session", facet }], context);
    return { link, principal, trusted: true };
  },
}, context);
const facet = defineFacet(host => host.serve(CatalogContract, () => ({
  sessions: constant([...catalog]), workers: constant({}), ready: constant(true),
  listSessions: async query => catalog.filter(row => (!query.kind || row.kind === query.kind) &&
    (!query.scope?.chat || row.scope.chat === query.scope.chat) && (!query.scope?.chatNone || !row.scope.chat) &&
    (!query.before || row.updatedAt < query.before.updatedAt || (row.updatedAt === query.before.updatedAt && row.id < query.before.id))
  ).slice(0, query.limit),
  getSession: async ({ id }) => catalog.find(row => row.id === id) ?? null,
  createSession: async ({ kind, title, scope }) => add("new-" + catalog.length, kind ?? "assistant", title ?? "", scope ?? {}),
  updateSession: unsupported, archiveSession: unsupported, deleteSession: unsupported, retryWorker: unsupported, migrateLegacy: unsupported,
  readConversation: async ({ id, conversationId = 1 }) => {
    const row = catalog.find(r => r.id === id);
    if (!row) return null;
    const snap = view(id, conversationId);
    const conv = conversation(id, conversationId);
    const c = company();
    return {
      session: row,
      conversationId,
      view: snap as unknown as never,
      entries: snap.entries as unknown as never,
      hasEarlier: Boolean(snap.before),
      taskGraph: { tasks: {} },
      actors: id.startsWith("story-") ? c.actors : [],
      rooms: id.startsWith("story-") ? c.rooms.filter(r => r.id !== c.knot) : [],
      pendingApprovals: [],
      pendingQuestions: [],
      contextInventory: conv.contextInventory.value,
      activeRun: false,
      provenance: {},
    } as unknown as never;
  },
  readContextInventory: async ({ id, conversationId = 1 }) => conversation(id, conversationId).contextInventory.value,
  readActors: async ({ id }) => (id.startsWith("story-") ? company().actors : []),
  readRooms: async ({ id, roomId }) => {
    const c = company();
    const rooms = id.startsWith("story-") ? c.rooms.filter(r => r.id !== c.knot) : [];
    return { rooms, ...(roomId ? { messages: c.messages.filter(m => m.roomId === roomId) } : {}) };
  },
  readStandingSummary: async () => null,
  listCompactions: async () => [],
  readUsageWindow: async ({ id, conversationId = 1 }) => ({
    sessionId: id,
    conversationId,
    contextInventory: conversation(id, conversationId).contextInventory.value,
  }),
})));
await server.load([{ name: "preview-catalog", facet }], context);

export function previewLink() {
  const [link, peer] = memoryLinkPair();
  server.accept(peer, { principal: { kind: "owner" } }, context);
  return link;
}

const relay = new Map<string, { link: Link; pieces: string[] }>();
const undone = new Set<number>();
export async function rphAnswer(request: Request, url: URL, publish: (channel: string, event: unknown) => void) {
  const { pathname, searchParams } = url;
  if (pathname.endsWith("/sessions")) {
    const chat = searchParams.get("chat");
    const kind = searchParams.get("kind");
    return Response.json({ sessions: catalog.filter(row => (!kind || row.kind === kind) &&
      (!chat || (row.scope.chat ?? "none") === chat)) });
  }
  const change = Number(pathname.split("/")[5]);
  if (pathname.endsWith("/undo")) {
    undone.add(change);
    return Response.json({ undone: [change] });
  }
  if (pathname.includes("/changes/")) return Response.json({ change, undone: undone.has(change) });
  const { op, linkId, frame } = await request.json() as { op: string; linkId: string; frame: string };
  if (op === "open") {
    const link = previewLink();
    relay.set(linkId, { link, pieces: [] });
    let seq = 0;
    link.onMessage(bytes => {
      const data = Buffer.from(bytes).toString("base64");
      const size = 180 * 1024, total = Math.ceil(data.length / size);
      for (let i = 0; i < total; i++) {
        const frame = `:${++seq}:${i}:${total}:${data.slice(i * size, (i + 1) * size)}`;
        publish("rph-chord:" + linkId, { kind: "rph.chord", data: { linkId, frame } });
      }
    });
    link.onClose(() => relay.delete(linkId));
  } else if (op === "send") {
    const state = relay.get(linkId);
    if (!state) return Response.json({}, { status: 503 });
    const [, index, total, piece] = frame.split(":");
    if (index !== "ack") {
      state.pieces.push(piece!);
      if (state.pieces.length === Number(total)) state.link.send(Buffer.from(state.pieces.splice(0).join(""), "base64"));
    }
  } else relay.get(linkId)?.link.close();
  return Response.json({});
}
