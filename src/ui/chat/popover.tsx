// A small panel drawn over Lumiverse's chat above the control that opened it, closed by a press outside it
// or by Escape. It is drawn in the page's body, not beside its control: Lumiverse's composer is a backdrop
// filter with layout containment, which makes it the box a fixed panel inside it is placed in, so a panel
// there would stand where the composer happens to be (on a phone with the keyboard up, far above it) and
// show the composer's own text through it. It is kept inside the visual viewport, so the on-screen
// keyboard never covers it and it never runs above the screen's top; what does not fit scrolls.

import type { ComponentChildren } from "preact";
import { createPortal } from "preact/compat";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

const MARGIN = 8;
const GAP = 6;

interface Place {
  left: number;
  bottom: number;
  /** The height there is between the control and the top of what the screen shows. */
  room: number;
}

export function Popover(props: { anchor: HTMLElement | null; label: string; onClose(): void; children: ComponentChildren }) {
  const panel = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const { anchor, onClose } = props;
  const lay = (): void => {
    const own = panel.current;
    if (anchor === null || own === null) return;
    const at = anchor.getBoundingClientRect();
    const width = own.offsetWidth;
    // What the screen shows: the visual viewport, which the keyboard shrinks and a pinch moves.
    const seen = window.visualViewport;
    const left0 = seen?.offsetLeft ?? 0;
    const top0 = seen?.offsetTop ?? 0;
    const right0 = left0 + (seen?.width ?? window.innerWidth);
    // Right edges line up where there is room, and the panel never leaves what the screen shows.
    const left = Math.max(left0 + MARGIN, Math.min(at.right - width, right0 - width - MARGIN));
    const bottom = Math.max(MARGIN, window.innerHeight - at.top + GAP);
    const room = Math.max(0, window.innerHeight - bottom - top0 - MARGIN);
    setPlace((was) => (was !== null && was.left === left && was.bottom === bottom && was.room === room ? was : { left, bottom, room }));
  };
  useLayoutEffect(lay, [anchor]);
  useEffect(() => {
    const away = (event: Event): void => {
      const target = event.target as Node | null;
      if (target !== null && (panel.current?.contains(target) || anchor?.contains(target))) return;
      onClose();
    };
    const key = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose();
    };
    const seen = window.visualViewport;
    // Its own content changing its width, the keyboard, a pinch or a turned phone all move it.
    const sized = new ResizeObserver(lay);
    if (panel.current !== null) sized.observe(panel.current);
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", lay);
    seen?.addEventListener("resize", lay);
    seen?.addEventListener("scroll", lay);
    return () => {
      sized.disconnect();
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", lay);
      seen?.removeEventListener("resize", lay);
      seen?.removeEventListener("scroll", lay);
    };
  }, [anchor]);
  return createPortal(
    <div ref={panel} class="lre rpe-chat-pop" role="dialog" aria-label={props.label} style={place === null ? { left: "0px", bottom: "0px", visibility: "hidden" } : { left: `${place.left}px`, bottom: `${place.bottom}px`, "--rpe-pop-room": `${place.room}px` }}>
      {props.children}
    </div>,
    document.body,
  );
}
