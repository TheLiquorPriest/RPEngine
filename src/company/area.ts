// The company's registration with the application (plan 3.2.2 build 4, §1 point 1): the views of what changed that the heads of the
// company are handed at each stretch of their standing sessions (`since.ts`), and the settings they are sized by. The company's
// further means are added here beside them.

import type { ChatPort, FilesPort, Log } from "rp-harness/contract";
import type { Area } from "../app";
import { loadGuidance } from "../app/guidance";
import type { Store } from "../store";
import { tokenCount, turnSettings } from "../turn";
import { COMPANY_SETTINGS, companySettings } from "./settings";
import { type SinceDeps, sinceView } from "./since";

/** What the company takes from the composition, asked once its views are first given. */
export interface CompanyTakes {
  store: Store;
  /** The agents' files, for the parts the views are laid out by and the settings they are sized by. */
  files: FilesPort;
  /** A turn's reply as saved, with when it went out; null before it has gone out, or for a turn RPE did not play. */
  reply: SinceDeps["reply"];
  /** The chat as the agents' `chat_read` reads it; null where RPE has no Lumiverse to read. */
  chat(): Pick<ChatPort, "read"> | null;
  log: Log;
}

export function companyArea(takes: () => CompanyTakes): Area {
  let deps: SinceDeps | null = null;
  const made = (): SinceDeps => {
    if (deps !== null) return deps;
    const t = takes();
    deps = {
      store: t.store,
      parts: (scope) => loadGuidance(t.files, scope),
      sizes: async (scope) => {
        const [turn, company] = await Promise.all([turnSettings(t.files, scope, t.log), companySettings(t.files, scope, t.log)]);
        return { tokens: tokenCount(turn.charsPerToken), most: company.sinceTokens, dueItems: turn.engine.dueItems };
      },
      reply: t.reply,
      chat: t.chat,
      log: t.log,
    };
    return deps;
  };
  return {
    name: "company",
    settings: COMPANY_SETTINGS,
    // The views are a chat's: a job of no chat is given none of them.
    fills: { views: (scope, agent, ref, moment) => (scope.chat === undefined ? Promise.resolve(null) : sinceView(made(), scope, agent, ref, moment)) },
  };
}
