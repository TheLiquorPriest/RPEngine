// UX §§3.3, 9.2, 11. Open the same one-to-one desk without navigating away from a posture.
import { useRef, useState } from "preact/hooks";
import { Dialog } from "../components/interactive-primitives";
import { AssistantDesk, type AssistantProps } from "./AssistantDesk";
import { id } from "../system/controls";

export function AssistantDrawer({ onClose, open = true, ...props }: AssistantProps & { onClose(): void; open?: boolean }) {
  const { worldId, branchId, threadId, scope } = props;
  const drafts = useRef(new Map<string, string>());
  const [path, set] = useState<string>();
  const root = scope !== "general" && worldId && branchId ? "#/w/" + id(worldId) + "/b/" + id(branchId) : "#";
  return open ? <div class="assistant-drawer">
    <Dialog title="Assistant" drawer close={onClose}>
      <a class="assistant-full" href={path ?? root + "/assistant" + (threadId ? "/" + id(threadId) : "")}
        onClick={e => {
          if (props.onNavigate) { e.preventDefault(); props.onNavigate(e.currentTarget.hash); }
          onClose();
        }}>Open full workspace ↗</a>
      <AssistantDesk {...props} drafts={props.drafts ?? drafts.current} onNavigate={set} />
    </Dialog>
  </div> : null;
}
