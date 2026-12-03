// The composer's two controls (plan §10.3, §10.10, §14): the workflow the next message is asked to be
// played by (Depth), and how the next swipe is played with a line of feedback. What each offers is what the
// workflows in force list (`../choices.ts`): Depth, each that says when it fits; Swipe, the modes of the
// workflow `swipe`. An ask is held in RPE for the next message (`../asks.ts`), shown as set until the turn
// takes it, and cleared with the control's own "none". Their panel opens above the control, kept on the
// screen above the keyboard (`../popover.tsx`).
//
// Where they stand follows the room the reply box has. On a wide screen they stand in Lumiverse's input
// row (`chat_input_tools_right`), one button each. On a phone (Lumiverse's own mobile layout) that row is
// the reply box's whole width, so they fold into one button with one panel, and while the status line
// stands above the composer they stand in it (`./hud.tsx`) and leave the input row to the reply box.

import { type ComponentChildren, render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { statusLineFull } from "../../../frontend/hud";
import { isMobile } from "../../../frontend/layout";
import { Icon } from "../../icons";
import { useSelect } from "../../store";
import { type Asks, useAsks } from "../asks";
import { chatPlay } from "../chat-play";
import { type Choice, useChoices } from "../choices";
import { Popover } from "../popover";
import type { DecoratorContext, FrameEnv, SurfaceDef } from "../surface";

const SCOPE = /^chat:(.+):input-tools-right$/;

/** The chat a composer anchor is for: Lumiverse names it in the anchor's scope. */
export function chatOfScope(scope: string): string | null {
  return SCOPE.exec(scope)?.[1] ?? null;
}

/** The depths offered, as radios; `picked` runs once a choice is held or withdrawn. */
function DepthOptions(props: { asks: Asks; choices: readonly Choice[]; picked?(): void }) {
  const chosen = props.asks.of("depth")?.asked.choice ?? null;
  return (
    <div class="rpe-chat-pop-part">
      <div class="rpe-chat-pop-head">Depth for the next message</div>
      <div role="radiogroup" aria-label="Depth">
        <button type="button" role="radio" aria-checked={chosen === null} class="rpe-chat-opt" onClick={() => void props.asks.withdraw("depth").then(() => props.picked?.())}>
          <span class="rpe-chat-opt-name">None</span>
          <span class="rpe-chat-opt-about">The Author chooses.</span>
        </button>
        {props.choices.map((choice) => (
          <button key={choice.name} type="button" role="radio" aria-checked={chosen === choice.name} class="rpe-chat-opt" onClick={() => void props.asks.hold("depth", choice.name, null).then(() => props.picked?.())}>
            <span class="rpe-chat-opt-name">{choice.name}</span>
            <span class="rpe-chat-opt-about">{choice.about}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** The swipe modes and the line of feedback, held together by Set; drawn only while its panel is open, so it starts from the ask held. */
function SwipeOptions(props: { asks: Asks; choices: readonly Choice[]; done(): void }) {
  const set = props.asks.of("swipe");
  const chosen = set?.asked.choice ?? null;
  const [mode, setMode] = useState<string | null>(chosen);
  const [words, setWords] = useState(set?.asked.words ?? "");
  const picked = mode ?? chosen ?? props.choices[0]?.name ?? null;
  return (
    <div class="rpe-chat-pop-part">
      <div class="rpe-chat-pop-head">How the next swipe is played</div>
      <div role="radiogroup" aria-label="Swipe mode">
        {props.choices.map((choice) => (
          <button key={choice.name} type="button" role="radio" aria-checked={picked === choice.name} class="rpe-chat-opt" onClick={() => setMode(choice.name)}>
            <span class="rpe-chat-opt-name">{choice.name}</span>
            <span class="rpe-chat-opt-about">{choice.about}</span>
          </button>
        ))}
      </div>
      <textarea class="rpe-chat-words" aria-label="Feedback for the next swipe" placeholder="What was wrong with it? (optional)" value={words} onInput={(event) => setWords(event.currentTarget.value)} />
      <div class="rpe-chat-row">
        {chosen === null ? null : (
          <button type="button" class="lre-btn" onClick={() => void props.asks.withdraw("swipe").then(props.done)}>
            Clear
          </button>
        )}
        <button type="button" class="lre-btn lre-btn-primary" disabled={picked === null} onClick={() => picked !== null && void props.asks.hold("swipe", picked, words).then(props.done)}>
          Set for the next swipe
        </button>
      </div>
    </div>
  );
}

function Failed(props: { asks: Asks }) {
  return props.asks.failed === null ? null : <div class="rpe-chat-note">{props.asks.failed}</div>;
}

/** One control: its button, and its panel while open. */
function Control(props: { name: string; label: string; chosen: string | null; children(close: () => void): ComponentChildren }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = (): void => setOpen(false);
  return (
    <span class="rpe-chat-ctl">
      <button ref={anchor} type="button" class="lre-btn rpe-chat-ctl-btn" data-set={props.chosen !== null} aria-haspopup="dialog" aria-expanded={open} aria-label={props.chosen === null ? props.label : `${props.label}: ${props.chosen}`} onClick={() => setOpen(!open)}>
        <span class="rpe-chat-ctl-name">{props.name}</span>
        {props.chosen === null ? null : <span class="rpe-chat-ctl-value">{props.chosen}</span>}
      </button>
      {open ? (
        <Popover anchor={anchor.current} label={props.label} onClose={close}>
          {props.children(close)}
        </Popover>
      ) : null}
    </span>
  );
}

/** Both controls folded into one button with one panel, for a phone's width. */
function Folded(props: { asks: Asks; depths: readonly Choice[]; modes: readonly Choice[] }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const depth = props.asks.of("depth")?.asked.choice ?? null;
  const swipe = props.asks.of("swipe")?.asked.choice ?? null;
  const label = props.modes.length === 0 ? "Depth for the next message" : props.depths.length === 0 ? "How the next swipe is played" : "Depth and swipe for the next message";
  const said = [depth === null ? null : `depth ${depth}`, swipe === null ? null : `swipe ${swipe}`].filter((part) => part !== null);
  return (
    <span class="rpe-chat-ctl">
      <button ref={anchor} type="button" class="lre-btn rpe-chat-ctl-btn rpe-chat-fold" data-set={said.length > 0} aria-haspopup="dialog" aria-expanded={open} aria-label={said.length === 0 ? label : `${label}: ${said.join(", ")}`} title={label} onClick={() => setOpen(!open)}>
        <Icon name="layers" size={18} />
      </button>
      {open ? (
        <Popover anchor={anchor.current} label={label} onClose={() => setOpen(false)}>
          {props.depths.length === 0 ? null : <DepthOptions asks={props.asks} choices={props.depths} />}
          {props.modes.length === 0 ? null : <SwipeOptions asks={props.asks} choices={props.modes} done={() => setOpen(false)} />}
          <Failed asks={props.asks} />
        </Popover>
      ) : null}
    </span>
  );
}

/** Whether the open chat's status line, drawn above the composer on a phone, holds the controls now. */
function lineHolds(env: FrameEnv): boolean {
  if (!isMobile(env.host.viewport.get())) return false;
  const play = chatPlay(env);
  return play !== null && play.statusLines.get() > 0 && statusLineFull(play.app.sync.get().view);
}

/** `lineHolds`, followed while `watching` (the input row on a phone); false otherwise. */
function useLineHolds(env: FrameEnv, watching: boolean): boolean {
  const [held, setHeld] = useState(() => watching && lineHolds(env));
  useEffect(() => {
    const play = watching ? chatPlay(env) : null;
    const follow = (): void => setHeld(watching && lineHolds(env));
    const offs = play === null ? [] : [play.app.sync.subscribe(follow), play.statusLines.subscribe(follow)];
    follow();
    return () => {
      for (const off of offs) off();
    };
  }, [env, watching]);
  return held;
}

/**
 * The controls for `chat`: in the input row (`row`, as the composer's anchor draws them, unless the status
 * line holds them) or in the status line (`line`, which draws them only on a phone), folded on a phone.
 */
export function Composer(props: { env: FrameEnv; chat: string; place?: "row" | "line" }) {
  const line = props.place === "line";
  const mobile = useSelect(props.env.host.viewport, isMobile);
  const held = useLineHolds(props.env, mobile && !line);
  if (held) return null;
  return <Controls env={props.env} chat={props.chat} folded={line || mobile} />;
}

/** The controls themselves, each offered only where the workflows in force give it choices. */
function Controls(props: { env: FrameEnv; chat: string; folded: boolean }) {
  const { client } = props.env;
  const asks = useAsks(client, props.chat);
  const { depths, modes } = useChoices(client, props.chat);
  if (depths.length === 0 && modes.length === 0) return null;
  if (props.folded)
    return (
      <div class="lre rpe-chat-controls">
        <Folded asks={asks} depths={depths} modes={modes} />
      </div>
    );
  return (
    <div class="lre rpe-chat-controls">
      {depths.length === 0 ? null : (
        <Control name="Depth" label="Depth for the next message" chosen={asks.of("depth")?.asked.choice ?? null}>
          {(close) => (
            <>
              <DepthOptions asks={asks} choices={depths} picked={close} />
              <Failed asks={asks} />
            </>
          )}
        </Control>
      )}
      {modes.length === 0 ? null : (
        <Control name="Swipe" label="How the next swipe is played" chosen={asks.of("swipe")?.asked.choice ?? null}>
          {(close) => (
            <>
              <SwipeOptions asks={asks} choices={modes} done={close} />
              <Failed asks={asks} />
            </>
          )}
        </Control>
      )}
    </div>
  );
}

function draw(env: FrameEnv, root: HTMLElement, ctx: DecoratorContext): void {
  const chat = chatOfScope(ctx.scope);
  render(chat === null ? null : <Composer key={chat} env={env} chat={chat} />, root);
}

export const surface: SurfaceDef = {
  id: "composer",
  surfaces: (env) => [
    {
      key: "composer",
      placement: "dom-decorator",
      options: {
        mount: "chat_input_tools_right",
        render(root, ctx) {
          draw(env, root, ctx);
          return () => render(null, root);
        },
        update: (root, ctx) => draw(env, root, ctx),
      },
    },
  ],
};
