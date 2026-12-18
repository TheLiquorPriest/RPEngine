// PLAN §2B. The gathering follows the active chat in either shell.
import type { PageEntry } from "../../page-entry";
import { LivePage } from "./page";
export { LivePage };

export const entry: PageEntry = { id: "live", title: "Live", icon: "pulse", shells: ["web", "drawer"], needsChat: false, withChat: true, often: true, order: 20, render: (route) => <LivePage chat={route.chat ?? null} at={route.at} /> };
