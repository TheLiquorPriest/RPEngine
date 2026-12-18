// The company's registration with the application (plan 3.2.2 build 4, §1 point 1): the views of what changed that the heads of the
// company are handed at each stretch of their standing sessions (`since.ts`), the gm lane's view of who is due off-screen
// (`offscreen.ts`), the settings they are read by, and his presence at a chat (`presence.ts`): with `offscreen.whileAway` off, the
// chat's off-screen scenes are held while no page follows it. The company's further means are added here beside them.

import type { FilesPort, Log } from "rp-harness/contracts";
import type { ChatPort, JobsApi, JobView, LiveApi } from "../app/host-contracts";
import type { Area } from "../app";
import { loadGuidance } from "../app/guidance";
import { LIVE_JOBS } from "../app/live";
import { isRecord } from "../shared/json";
import type { Store } from "../store";
import { NO_SESSION, tokenCount, turnSettings } from "../turn";
import { JOB_KIND } from "../turn/jobs";
import { OFFSCREEN_VIEW, type OffscreenDeps, offscreenView, UNDER_WAY } from "./offscreen";
import { Presence } from "./presence";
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
  /** The harness's jobs: the chat's off-screen scenes, read for the gm and held while he is away. */
  jobs(): Pick<JobsApi, "list" | "get" | "hold" | "letGo">;
  /** The harness's runs: an off-screen scene at work is held as his pause holds a run. */
  runs(): Pick<LiveApi, "pause" | "letGo">;
  log: Log;
}

export function companyArea(takes: () => CompanyTakes): Area {
  let deps: SinceDeps | null = null;
  let due: OffscreenDeps | null = null;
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
  const offscreen = (): OffscreenDeps => {
    if (due !== null) return due;
    const t = takes();
    due = {
      store: t.store,
      parts: (scope) => loadGuidance(t.files, scope),
      settings: async (scope) => (await companySettings(t.files, scope, t.log)).offscreen,
      jobs: async (user, chat) => (await t.jobs().list({ user, chat, states: [...UNDER_WAY] })).jobs,
      log: t.log,
    };
    return due;
  };
  return {
    name: "company",
    settings: COMPANY_SETTINGS,
    // The views are a chat's: a job of no chat is given none of them.
    fills: {
      views: (scope, agent, ref, moment) => {
        if (scope.chat === undefined) return Promise.resolve(null);
        return ref === OFFSCREEN_VIEW ? offscreenView(offscreen(), scope, agent, ref) : sinceView(made(), scope, agent, ref, moment);
      },
    },
    mounted: (at) => {
      const t = takes();
      const presence = new Presence({
        owner: () => at.config.lumiverse.user ?? "",
        jobs: t.jobs(),
        runs: t.runs(),
        whileAway: async (user, chat) => (await companySettings(t.files, { user, chat, session: NO_SESSION }, t.log)).offscreen.whileAway,
        log: t.log,
      });
      at.live.presence((chat, present) => presence.followed(chat, present));
      // Every change of his jobs, as the Jobs list is told it: a scene that comes to wait or to work while nobody follows its chat.
      at.live.follow(LIVE_JOBS, {
        own: true,
        take: (batch) => {
          for (const e of batch.events) if (e.kind === JOB_KIND.name && isRecord(e.data) && isRecord(e.data.job)) presence.told(e.data.job as unknown as Pick<JobView, "id" | "state" | "scope">);
          return true;
        },
      });
    },
  };
}
