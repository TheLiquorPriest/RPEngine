// Live §5.4. A drawer-local sheet, including the shared command feedback.
// Its keyboard boundary and return focus live only as long as the sheet.
import { words } from "./words";
import { useLayoutEffect, useRef } from "preact/hooks";
import { revealInScroller } from "../../../frontend/scroll";
import { CommandStatus } from "../controls";
import { QuickSteer } from "../line";
import type { Focus, Steering } from "../steer";
import { useMobileNavigation } from "./navigation";

function stops(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>("*")).filter(el =>
    ["button", "input", "select", "textarea", "summary", "a[href]", "[tabindex]", "[contenteditable]"].some(s => el.matches(s))
    && !el.matches(":disabled") && !el.closest("[hidden]") && !el.closest("[inert]")
    && el.getAttribute("tabindex") !== "-1" && el.getAttribute("type") !== "hidden"
    && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden");
}

export function QuickSheet({ steer, focus, prefix }: { steer: Steering; focus: Focus | null; prefix?: string }) {
  const sheet = useRef<HTMLDivElement>(null);
  const nav = useMobileNavigation();
  const trigger = useRef<HTMLElement | null>(null);
  const panel = !!steer.panel;
  useLayoutEffect(() => {
    if (!panel && trigger.current) {
      const el = trigger.current;
      trigger.current = null;
      (el.isConnected && !el.matches(":disabled") ? el : sheet.current)?.focus({ preventScroll: true });
    }
  }, [panel]);
  useLayoutEffect(() => {
    const root = sheet.current!;
    const doc = root.ownerDocument;
    const enter = () => {
      const dialog = root.querySelector<HTMLElement>('[role="dialog"]');
      if (dialog) return dialog.focus({ preventScroll: true });
      const input = root.querySelector<HTMLElement>("textarea:not(:disabled)");
      (input ?? root).focus({ preventScroll: true });
      if (input) revealInScroller(input);
    };
    const contain = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && root.contains(event.target)) {
        if (!steer.panel) trigger.current = event.target;
      } else if (!event.composedPath?.().includes(root)) enter();
    };
    doc.addEventListener("focusin", contain);
    if (!root.contains(doc.activeElement)) enter();
    if (prefix) steer.shortcut(prefix, focus);
    return () => {
      doc.removeEventListener("focusin", contain);
      if (steer.panel) steer.dismiss();
    };
  }, []);
  return <div class="rm-cover">
    <div class="rm-sheet" ref={sheet} role={panel ? undefined : "dialog"} aria-modal={panel ? undefined : "true"} aria-label={words.quick} tabIndex={-1}
      onKeyDown={event => {
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey) return;
        if (event.key === "Escape" && !event.shiftKey) {
          if (sheet.current?.querySelector('[role="dialog"]')) return;
          nav.close();
        } else if (event.key === "Tab") {
          const items = stops(event.currentTarget.querySelector<HTMLElement>('[role="dialog"]') ?? event.currentTarget);
          const at = items.findIndex(el => el === event.currentTarget.ownerDocument.activeElement);
          if (at >= 0 && (event.shiftKey ? at > 0 : at < items.length - 1)) return;
          ((event.shiftKey ? items.at(-1) : items[0]) ?? event.currentTarget).focus();
        } else return;
        event.preventDefault();
        event.stopPropagation();
      }}>
      <CommandStatus steer={steer}/>
      <div inert={panel}>
        <QuickSteer steer={steer} focus={focus} onExit={nav.close} onWaiting={nav.waiting}/>
      </div>
    </div>
  </div>;
}
