// Build world cards (UX §3.7.2). All metadata arrives in the world index reply.
import type { WorldIndexRow } from "../../shared/api";
import { Icon } from "../../ui/icons";
import { Badge, IdText } from "../components";

type Card = WorldIndexRow & { editedAt?: number; entityCount?: number; placeCount?: number; activeChats?: number };
const date = new Intl.DateTimeFormat("en-US", { month: "2-digit", day: "2-digit", year: "numeric" });

export function WorldSummary({ world, current }: { world: Card; current: boolean }) {
  const { editedAt, entityCount, placeCount, activeChats } = world;
  const facts = [
    editedAt === undefined ? null : `Last edited ${date.format(editedAt)}`,
    entityCount === undefined ? null : `${entityCount} ${entityCount === 1 ? "entity" : "entities"}`,
    placeCount === undefined ? null : `${placeCount} ${placeCount === 1 ? "place" : "places"}`,
    activeChats === undefined ? null : `${activeChats} active ${activeChats === 1 ? "chat" : "chats"}`,
  ].filter(Boolean);
  return (
    <>
      <span class="lre-build-tile"><Icon name="globe" /></span>
      <span class="lre-build-world-text">
        <span class="lre-build-world-name">{world.name} {current && <Badge tone="accent">This chat</Badge>}</span>
        <span class="lre-build-note">{facts.join(" · ") || `${world.revisions.length} ${world.revisions.length === 1 ? "revision" : "revisions"}`}</span>
        <IdText id={world.id} />
      </span>
    </>
  );
}
