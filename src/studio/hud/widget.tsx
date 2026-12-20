// CORE §12.4 and UX §3.3. Use the same badge in the desktop pop-out
// and the in-page widget. The drawer owns its activation handle.
import { render } from "preact";
import { useState } from "preact/hooks";
import { useMode } from "../tokens";
import { hudFeed, spindleClient, surface, useFeed, type HudFeed, type SpindleContext } from "./client";
import { settlement, StudioLink } from "./HudApp";

export function Widget({ feed, toggle }: { feed: HudFeed; toggle: () => Promise<void> }) {
  const { snapshot, status } = useFeed(feed);
  const [failed, setFailed] = useState(false);
  const label = failed ? "Retry drawer" : status === "offline" ? "Offline" : status === "pair" ? "Pair story" : settlement(snapshot);
  return <aside class="hud-widget hud-line" data-voice={snapshot?.cast?.voice ?? "parchment"} data-mode={useMode()}>
    <button aria-label={"Toggle story drawer · " + label} title={label}
      onClick={() => void toggle().then(() => setFailed(false), () => setFailed(true))}>
      <span aria-hidden="true">☰</span> {label}</button>
    {snapshot && <StudioLink snapshot={snapshot} />}
  </aside>;
}

export function mountWidget(ctx: SpindleContext, feed: HudFeed, toggle: () => Promise<void>) {
  const widget = ctx.ui.createFloatWidget({ width: 300, height: 48, chromeless: true, tooltip: "Story Companion" });
  const root = surface(widget.root);
  render(<Widget feed={feed} toggle={toggle} />, root);
  return () => { render(null, root); widget.destroy(); };
}

export function setupWidget(ctx: SpindleContext) {
  const client = spindleClient(ctx);
  const unmount = mountWidget(ctx, hudFeed(client), () => {
    const { open, tabId } = ctx.ui.events.getDrawerState();
    return client.toggle(open && !!tabId?.includes(":tab:rpe-companion:"));
  });
  return () => { client.close(); unmount(); };
}
