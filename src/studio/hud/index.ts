// UX §3.3 and API §12.3. Drawer, widget and first-party pairing entry points.
export { HudApp, type HudProps } from "./HudApp";
export { Widget, setupWidget } from "./widget";
export { setup } from "./frontend";
export { hudFeed, type HudFeed, type SpindleContext } from "./client";
export { createHudClient, playLink, type Snapshot, type Pairing, type Companion } from "./proxy";
