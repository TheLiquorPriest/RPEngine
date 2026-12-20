// UX §3.3 and CORE §12.4. One paired feed for both Spindle surfaces.
import { render } from "preact";
import { hudFeed, spindleClient, surface, type SpindleContext } from "./client";
import { tabTitle } from "./proxy";
import { HudApp } from "./HudApp";
import { mountWidget } from "./widget";

export function setup(ctx: SpindleContext) {
  const drawer = ctx.ui.registerDrawerTab({ id: "rpe-companion", title: tabTitle, shortName: "Story" });
  const client = spindleClient(ctx);
  const feed = hudFeed(client);
  const root = surface(drawer.root);
  const active = () => {
    const { open, tabId } = ctx.ui.events.getDrawerState();
    return open && tabId === drawer.tabId;
  };
  const draw = () => render(<HudApp feed={feed} visible={active()} />, root);
  draw();
  const unsubscribe = ctx.ui.events.onDrawerChange(draw);
  const unmount = mountWidget(ctx, feed, async () => {
    if (active()) await client.toggle(true);
    else drawer.activate();
  });
  return () => {
    unsubscribe();
    unmount();
    render(null, root);
    client.close();
    drawer.destroy();
  };
}
