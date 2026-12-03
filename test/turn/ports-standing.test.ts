// The parts of RPH's contract kit that play the harness over a whole host, on RPE: standing sessions, saying and listening, and
// shared windows, with every optional port RPE gives declared (`RPE_GIVES`): its sessions' databases, the chat's line and its source,
// the characters `played` finds, and the chat's own windows' folder.

import { KIT_PLAY_PARTS, runKitPlay } from "rp-harness/testing/kit";
import { RPE_GIVES, rpeKitFactory } from "./kit-host";

for (const part of KIT_PLAY_PARTS) runKitPlay(`RPE, ${part}`, part, rpeKitFactory, RPE_GIVES);
