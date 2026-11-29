// What an Assistant tool answers when RPE refuses its call in RPE's own words: the service a page's route calls refuses a call it
// cannot do (a key no setting has, a connection that is not there, a scene that is closed already) with a `RouteError`. The tool
// gives those words back in its family's line `refused` as a failed answer, so that the model can mend the call; a throw of any
// other kind is a fault in RPE's own code, which the kit answers and logs.

import { RouteError } from "../app";
import type { Reply } from "../iface/kit";
import type { AssistantCall } from "./kit";

/** `run`'s answer; where the service refused the call in its words, the family's line `refused` with them, failed, and nothing was done. */
export async function refusing(call: AssistantCall, run: () => Promise<Reply>): Promise<Reply> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof RouteError) return call.reply().line("refused", { why: error.message }).fail();
    throw error;
  }
}
