// UX §7.1 and CORE §§1, 10. The branch owns the Architect. Read its transcript
// without starting a worker and upgrade only that conversation when the user writes.
import { createContext } from "preact";
import { useContext } from "preact/hooks";
import { createReadPlaneSessionClient, type CatalogClient, type SessionClient } from "rp-harness/client";
import { RphChat, RPH_UI_CSS, useCatalogSnapshot } from "rp-harness/ui";
import { query, type StudioScope } from "../wiki/reader";
import { explain, StudioError, studioRequests } from "./http";
import { ReadStatus, useAction, useRead } from "./state";

type Binding = { catalog: CatalogClient; sessionId: string; drafts: Map<string, string> };
export const SculptingChat = createContext<Binding | undefined>(undefined);
const role = "workshop-architect";
const name = "Workshop Architect";

export function ArchitectChat({ scope }: { scope: StudioScope }) {
  const binding = useContext(SculptingChat);
  return binding && <Connected key={binding.sessionId} {...binding} scope={scope} />;
}

function Connected(props: Binding & { scope: StudioScope }) {
  const snapshot = useCatalogSnapshot(props.catalog);
  return snapshot.ready ? <Conversation {...props} /> : <small role="status">Connecting to the Workshop Architect…</small>;
}

function Conversation({ catalog, sessionId: id, drafts, scope }: Binding & { scope: StudioScope }) {
  const { worldId, branchId } = scope;
  const start = useAction();
  const read = useRead(async signal => {
    const session = await catalog.getSession({ id });
    if (!session || session.archived || session.scope.worldId !== worldId || session.scope.branchId !== worldId + ":" + branchId)
      throw Error("Branch unavailable");
    const actor = (await catalog.readActors({ id })).find(a => a.id === role);
    if (!actor) return null;
    const conversationId = actor.conversationId;
    const initial = await catalog.readConversation({ id, conversationId, limit: 50 });
    if (initial?.conversationId !== conversationId) throw Error("Conversation unavailable");
    signal.throwIfAborted();
    let parent: SessionClient | undefined;
    // The default read-plane upgrade opens the root. Preserve the actor's transcript and target.
    const client = createReadPlaneSessionClient(catalog, initial, async transcript => {
      const root = await catalog.openSession(id);
      try {
        signal.throwIfAborted();
        const child = await root.openChild(conversationId, transcript);
        parent = root;
        if (signal.aborted) await root.close();
        return child;
      } catch (error) {
        await root.close();
        throw error;
      }
    });
    signal.addEventListener("abort", () => void client.close().finally(() => parent?.close()), { once: true });
    return client;
  }, [catalog, id, worldId, branchId]);
  if (read.data === undefined) return <ReadStatus {...read} label="Sculpting Chat" />;
  if (!read.data) return <>
    <button disabled={start.busy} onClick={() => void start.run(async () => {
      const http = studioRequests("");
      const [file, agents] = await Promise.all([
        http.get<{ content: string; off: boolean }>("/files/content" + query({
          worldId, branchId, path: ".agents/workshop-architect/system-prompt.md", full: "true",
        })),
        http.get<{ items: { role: string; enabled: boolean; connectionId?: string; modelId?: string }[] }>("/agents"),
      ]);
      const agent = agents.items.find(a => a.role === role);
      if (!agent?.enabled || file.off || !file.content.trim()) throw new StudioError({
        code: "schema_invalid", message: "Enable the Workshop Architect and its instructions in Company & Guidance to start a conversation.",
      });
      const parent = await catalog.openSession(id);
      try {
        const model = agent.connectionId && agent.modelId ? { provider: agent.connectionId, modelId: agent.modelId } : undefined;
        await parent.ensureActor({ id: role, role, name, standing: true, systemPrompt: file.content, model });
      } finally {
        await parent.close();
      }
      read.refresh();
    })}>{start.busy ? "Opening…" : "Start Sculpting Chat"}</button>
    {start.error && <p role="alert">{explain(start.error)}</p>}
  </>;
  return <div class="assistant-desk sculpting-chat">
    <style>{RPH_UI_CSS}</style>
    <RphChat client={read.data} speakerName={name} title={name} mode="actor" drafts={drafts} />
  </div>;
}
