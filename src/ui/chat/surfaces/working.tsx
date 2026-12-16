// A chat can have two anchors for one message. Draw once and promote the next anchor
// on removal or when the host reuses a row for another message.

import { render } from "preact";
import { releaseWorking, working } from "../working";
import type { FrameEnv, SurfaceDef } from "../surface";

export function messageOfScope(scope: string): string | null {
  return /^message:(.+):(?:bubble|minimal)(?::[a-z-]+)?:body-after$/.exec(scope)?.[1] ?? null;
}

function placements(env: FrameEnv, chat: string) {
  const roots = new Map<HTMLElement, string>();
  let source: ReturnType<typeof working> | undefined;
  let drawn: HTMLElement | undefined;
  let off: (() => void) | undefined;
  const draw = (): void => {
    const store = source;
    const now = store?.get();
    const root = now?.chat === chat ? [...roots].find(([, id]) => id === now.message)?.[0] : undefined;
    if (drawn && drawn !== root) render(null, drawn);
    drawn = root;
    if (!now || !root || !store) return;
    render(
      <div class="lre rpe-chat-marker" data-rpe-marker="working">
        <button type="button" class="lre-activity" onClick={() => {
          if (env.chat.get() === chat && store.get() === now) env.open({ page: "live", chat });
        }}>
          <span class="lre-chat-pulse" aria-hidden="true" />
          <span class="rpe-chat-marker-text" role="status">{now.line}</span>
          <span class="rpe-chat-marker-link">Live</span>
        </button>
      </div>,
      root,
    );
  };
  const update = (root: HTMLElement, scope: string): void => {
    const message = messageOfScope(scope);
    if (message === null) roots.delete(root);
    else roots.set(root, message);
    if (roots.size && env.chat.get() === chat) {
      source ??= working(env);
      off ??= source.subscribe(draw);
    } else {
      off?.();
      off = undefined;
      if (source) releaseWorking(env, source);
      source = undefined;
    }
    draw();
  };
  return {
    mount: "message_body_after",
    render(root: HTMLElement, ctx: { scope: string }) {
      update(root, ctx.scope);
      return () => update(root, "");
    },
    update: (root: HTMLElement, ctx: { scope: string }) => update(root, ctx.scope),
  };
}

export const surface: SurfaceDef = {
  id: "working",
  surfaces(env) {
    const chat = env.chat.get();
    return chat === null ? [] : [{ key: `working:${chat}`, placement: "dom-decorator", options: placements(env, chat) }];
  },
};
