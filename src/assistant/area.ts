// The Assistant's registration with the application (DESIGN-agents item 3): its settings. Its tools are the turn lane's to offer a
// talk (`index.ts`).

import type { Area } from "../app";
import { ASSISTANT_SETTINGS } from "./settings";

export function assistantArea(): Area {
  return { name: "assistant", settings: ASSISTANT_SETTINGS };
}
