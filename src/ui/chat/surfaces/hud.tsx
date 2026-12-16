// The HUD over the chat (plan §14, PlanChatUI-2 items 1 and 4): today's pill in a float widget while the
// open chat plays a world, sized by its content and placed where Lumiverse keeps it, and on a phone the
// status line above the composer doing the pill's job (the pill hides where a status line is mounted),
// with the composer's controls in it so that the input row is the reply box's (`./composer.tsx`).
// While the chat's world cannot be drawn yet, both say why in its place (`../wait-words.ts`): RPE gets
// the chat ready for its build, with how far it is, or works out its world and lines. Phone and desktop
// each save the pill's place under their own key, so crossing the phone's width makes a new widget under
// the other layout's key (the surface's key says which).

import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Button } from "../../../frontend/components";
import { useSelect } from "../../store";
import { recoveryWords } from "../../recovery-words";
import { AppContext, useApp } from "../../../frontend/app";
import { Hud, type HudSize, StatusLine } from "../../../frontend/hud";
import { hudCentreX, hudFloatRect, isMobile } from "../../../frontend/layout";
import { chatPlay } from "../chat-play";
import type { FloatHandle, FrameEnv, SurfaceDef } from "../surface";
import { waitWords } from "../wait-words";
import { Composer } from "./composer";

/** What the HUD's place says while the chat's world cannot be drawn yet, read again as it changes. */
function useWaiting(env: FrameEnv): string | null {
  const words = waitWords(env);
  const [now, setNow] = useState(words.get());
  useEffect(() => {
    setNow(words.get());
    return words.subscribe(setNow);
  }, [words]);
  return now;
}

function outage(env: FrameEnv): boolean {
  const { phase } = env.client.state.get();
  return !!env.openRecovery && ((phase !== "direct" && phase !== "relay") || !!chatPlay(env)?.app.sync.get().failed);
}

function useOutage(env: FrameEnv) {
  const disconnected = useSelect(env.client.state, (s) => s.phase !== "direct" && s.phase !== "relay");
  const failed = useSelect(useApp().sync, (s) => !!s.failed);
  return env.openRecovery && (disconnected || failed);
}

function Entry({ env, resize }: { env: FrameEnv; resize?(size: HudSize): void }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el || !resize) return;
    const observer = new ResizeObserver(() => {
      if (el.offsetWidth && el.offsetHeight) resize({ width: el.offsetWidth, height: el.offsetHeight });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [resize]);
  return <div ref={root} style={{ width: "max-content" }}>
    <Button onClick={(event) => env.openRecovery?.(event.currentTarget as HTMLElement)}>{recoveryWords.title}</Button>
  </div>;
}

function Pill(props: { env: FrameEnv; resize(size: HudSize): void }) {
  const waiting = useWaiting(props.env);
  return useOutage(props.env) ? <Entry {...props} /> : <Hud resize={props.resize} waiting={waiting} />;
}

function Line(props: { env: FrameEnv; chat: string }) {
  const mobile = useSelect(props.env.host.viewport, isMobile);
  const lost = useOutage(props.env);
  return <>
    {mobile && lost && <Entry env={props.env} />}
    <StatusLine waiting={useWaiting(props.env)} extra={<Composer env={props.env} chat={props.chat} place="line" />} />
  </>;
}

/** Whether the pill shows: the chat plays a world and the state has its values, or the HUD's place says why not yet; and a phone's status line does not already say it. */
function pillShown(env: FrameEnv): boolean {
  const play = chatPlay(env);
  const view = play?.app.sync.get().view ?? null;
  const world = view !== null && view.status !== "not_world" && view.hud !== null;
  return (outage(env) || world || waitWords(env).get() !== null) && (!isMobile(env.host.viewport.get()) || (play?.statusLines.get() ?? 0) === 0);
}

function drawPill(env: FrameEnv, handle: FloatHandle): () => void {
  const play = chatPlay(env);
  if (play === null) return () => undefined;
  handle.root.style.width = "100%";
  handle.root.style.height = "100%";
  let size: HudSize = { width: 0, height: 0 };
  const rect = hudFloatRect(env.host.viewport.get());
  // Where the code last put the pill: while it is still there (the player has not moved it), it stays centred as its content resizes it.
  let placed = { x: rect.x, y: rect.y };
  const widget = handle as FloatHandle & { getPosition?(): { x: number; y: number }; moveTo?(x: number, y: number): void };
  render(
    <AppContext.Provider value={play.app}>
      <div class="lre" style={{ width: "max-content", height: "100%" }}>
        <Pill
          env={env}
          resize={(next) => {
            if (next.width === size.width && next.height === size.height) return;
            size = next;
            handle.setSize(next.width, next.height);
            const at = widget.getPosition?.();
            if (at === undefined || at.x !== placed.x || at.y !== placed.y) return;
            placed = { x: hudCentreX(env.host.viewport.get(), next.width), y: placed.y };
            widget.moveTo?.(placed.x, placed.y);
          }}
        />
      </div>
    </AppContext.Provider>,
    handle.root,
  );
  const follow = (): void => handle.setVisible(pillShown(env));
  const offs = [env.client.state.subscribe(follow), play.app.sync.subscribe(follow), play.statusLines.subscribe(follow), env.host.viewport.subscribe(follow), waitWords(env).subscribe(follow)];
  follow();
  return () => {
    for (const off of offs) off();
    render(null, handle.root);
  };
}

export const surface: SurfaceDef = {
  id: "hud",
  surfaces(env) {
    const play = chatPlay(env);
    if (play === null) return [];
    const rect = hudFloatRect(env.host.viewport.get());
    return [
      {
        key: `hud:${play.chat}:${rect.key}`,
        placement: "float-widget",
        options: { width: rect.width, height: rect.height, initialPosition: { x: rect.x, y: rect.y }, chromeless: true, tooltip: "World status", persistGeometry: rect.key },
        render: (handle) => drawPill(env, handle),
      },
      {
        key: `status-line:${play.chat}`,
        placement: "dom-decorator",
        options: {
          mount: "chat_composer_above",
          render(root) {
            render(
              <AppContext.Provider value={play.app}>
                <div class="lre">
                  <Line env={env} chat={play.chat} />
                </div>
              </AppContext.Provider>,
              root,
            );
            play.statusLines.update((count) => count + 1);
            return () => {
              render(null, root);
              play.statusLines.update((count) => count - 1);
            };
          },
        },
      },
    ];
  },
};
