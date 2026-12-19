// 4.1.1 PLAN §2A, W3. Scope belongs in the address with the selected thread.
import { useApp } from "../../app";
import type { PageEntry } from "../../page-entry";
import { RphChatDesk } from "../../rph/desk";

export function AssistantPage({ chat, at }: { chat: string | null; at?: readonly string[] }) {
  const app = useApp();
  const id = at?.[0] === "new" ? undefined : at?.[0];
  const scope = !chat || at?.[1] === "none" ? "none" : "chat";
  return <RphChatDesk key={chat} chat={chat} scopeFilter={scope} kindFilter="assistant" mode="assistant" evidence
    initialSessionId={id} onSelect={(selected, filter) => app.go({
      page: "assistant", chat, at: [selected || "new", filter],
    })} />;
}

export const entry: PageEntry = { id: "assistant", title: "Assistant", icon: "sparkle", shells: ["web", "drawer"],
  needsChat: false, withChat: true, often: true, order: 15,
  render: route => <AssistantPage chat={route.chat ?? null} at={route.at} /> };
