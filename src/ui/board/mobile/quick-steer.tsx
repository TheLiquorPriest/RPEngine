// Live §5.4. A drawer-local sheet, including the shared command feedback.
// Its keyboard boundary and return focus live only as long as the sheet.
import { words } from "./words";
import { useLayoutEffect, useRef } from "preact/hooks";
import { revealInScroller } from "../../../frontend/scroll";
import type { BoardTarget } from "../model";
import { type MobileProps, useMobileNavigation } from "./navigation";

function stops(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>("*")).filter(el =>
    ["button", "input", "select", "textarea", "summary", "a[href]", "[tabindex]", "[contenteditable]"].some(s => el.matches(s))
    && !el.matches(":disabled") && !el.closest("[hidden]") && !el.closest("[inert]")
    && el.getAttribute("tabindex") !== "-1" && el.getAttribute("type") !== "hidden"
    && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden");
}

export function QuickSheet({ data, target, prefix }: { data: MobileProps; target: BoardTarget | null; prefix?: string }) {
  const sheet = useRef<HTMLDivElement>(null);
  const nav = useMobileNavigation();
  useLayoutEffect(() => {
    const root = sheet.current!;
    const doc = root.ownerDocument;
    const enter = () => {
      const input = root.querySelector<HTMLElement>("textarea:not(:disabled)");
      (input ?? root).focus({ preventScroll: true });
      if (input) revealInScroller(input);
    };
    if (!root.contains(doc.activeElement)) enter();
    if (prefix) data.shortcut(prefix, target);
    const contain = (event: FocusEvent) => {
      if (event.target instanceof Node && !root.contains(event.target) && !event.composedPath?.().includes(root)) enter();
    };
    doc.addEventListener("focusin", contain);
    return () => doc.removeEventListener("focusin", contain);
  }, []);
  return <div class="rm-cover">
    <div class="rm-sheet" ref={sheet} role="dialog" aria-modal="true" aria-label={words.quick} tabIndex={-1}
      onKeyDown={event => {
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey) return;
        if (event.key === "Escape" && !event.shiftKey) {
          if (sheet.current?.querySelector('[role="dialog"]')) return;
          nav.close();
        } else if (event.key === "Tab") {
          const items = stops(event.currentTarget);
          const at = items.findIndex(el => el === event.currentTarget.ownerDocument.activeElement);
          if (at >= 0 && (event.shiftKey ? at > 0 : at < items.length - 1)) return;
          ((event.shiftKey ? items.at(-1) : items[0]) ?? event.currentTarget).focus();
        } else return;
        event.preventDefault();
        event.stopPropagation();
      }}>
      {data.commands?.(data.board.commands)}
      {data.line?.(target)}
      <button type="button" onClick={nav.close}>{words.closeQuick}</button>
    </div>
  </div>;
}
