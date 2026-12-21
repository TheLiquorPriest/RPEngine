// UX §§3.3, 9.2, 11. Open the same one-to-one desk without navigating away from a posture.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Dialog } from "../components/interactive-primitives";
import { AssistantDesk, type AssistantProps } from "./AssistantDesk";
import { useMedia } from "../shell/SheetStack";
import { id } from "../system/controls";

export function AssistantDrawer({ onClose, open = true, embedded = false, ...props }: AssistantProps & { onClose(): void; open?: boolean; embedded?:boolean }) {
  const { worldId, branchId, threadId, scope } = props;
  const drafts = useRef(new Map<string, string>());
  const [path, set] = useState<string>();
  const root = worldId && branchId ? "#/w/" + id(worldId) + "/b/" + id(branchId) : "#";
  const desktop=useMedia("(min-width: 1024px)");
  const dock=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{
    if (!desktop || !open) return;
    const previous=document.activeElement;
    dock.current?.focus({preventScroll:true});
    return ()=>{if (previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll:true});};
  },[open,desktop]);
  if (!open && !embedded) return null;
  const body=<><a class="assistant-full" href={path ?? root + "/assistant" + (threadId ? "/" + id(threadId) : "")+
    (scope==="general" ? "?scope=general" : "")}
    onClick={e => {
      if (props.onNavigate) { e.preventDefault(); props.onNavigate(e.currentTarget.hash); }
      onClose();
    }}>Open Full Assistant ↗</a>
    <AssistantDesk {...props} drafts={props.drafts ?? drafts.current} onNavigate={set} />
  </>;
  return desktop ? <aside class="assistant-dock" aria-label="Assistant" ref={dock} tabIndex={-1}>
    {!embedded && <button class="ghost dock-close" aria-label="Close Assistant" onClick={onClose}>×</button>}{body}
  </aside> : <div class="assistant-drawer">
    <Dialog title="Assistant" drawer close={onClose}>{body}</Dialog>
  </div>;
}
