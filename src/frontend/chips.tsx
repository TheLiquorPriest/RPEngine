// Chips under each reply (DESIGN §11, §12), rendered by a DOM decorator on
// `message_body_after`: one quiet receipt line for what the turn did (its `done` chips), a card for
// each decision the player owes, and compact offers. Nothing is dropped: the receipt opens to the full
// list, where every chip shows with its own buttons. A pack can override a kind's rendering through
// `UiRegistry.chip`; its component replaces the default wherever that chip shows. Buttons send exactly
// the request `chipIntent` builds; an action that asks for a value first (an amount, a catalog item)
// opens a small form in the chip. An agent turn's review card (`review`) shows as its own card
// (review-card.tsx), its changes read through `lre.review`.

import type { ComponentChildren, ComponentType } from "preact";
import { Fragment } from "preact";
import { useEffect, useId, useState } from "preact/hooks";
import type { ChatId, MessageId } from "../shared/ids";
import type { JsonObject } from "../shared/json";
import type { KeepLine } from "../shared/ledger";
import { formatMoneyInput, parseMoneyInput } from "../shared/money";
import { type Chip, type ChipAction, type ChipInput, type ChipKind, type GenerateAs, WHOLE_FILES_CHIP } from "../shared/state-view";
import type { ReviewCardView } from "../ui/kept/protocol";
import { DEFAULT_CURRENCY, type WorldCurrency } from "../shared/world";
import { type App, openAt, orgRoute, useApp, useView } from "./app";
import { chipRole, chipTone } from "./chip-roles";
import { Badge, Button, Field, useBusy } from "./components";
import type { IconName } from "../ui/icons";
import { Icon } from "../ui/icons";
import { MoneyInput } from "./money-input";
import type { ChipProps } from "./registry";
import { chipIntent, convertRequest } from "./requests";
import { toastQueued } from "./queued";
import { followReview, ReviewCard, reviewHandlers, ReviewUnread } from "./review-card";

const CHIP_ICON: Record<ChipKind, IconName> = {
  change: "check",
  elapsed: "clock",
  roll: "dice",
  price: "card",
  confirm: "help",
  decline: "alert",
  undo: "undo",
  retry_read: "refresh",
  not_action: "message",
  swipe_option: "refresh",
  overdue: "calendar",
  timelapse_offer: "fast-forward",
  continue_timelapse: "fast-forward",
  keep_report: "flag",
  reread: "eye",
  retry: "refresh",
  degraded: "alert",
  pending: "hourglass",
  mode_change: "gear",
  choice: "send",
  read_failed: "alert",
  engine_failed: "alert",
  reply_failed: "alert",
  claim: "help",
  check: "dice",
  claimed: "sparkle",
  tidied: "box",
  routine_ask: "calendar",
  routine_added: "calendar",
  fix: "edit",
  world_made: "globe",
  turn: "list",
  refused: "alert",
  intent_gate: "pause",
  outline_gate: "list",
  review: "list",
  next_message: "hourglass",
  improvised_ask: "sparkle",
  understudy_notice: "info",
  objection_ask: "alert",
  played_for_user: "info",
  untracked: "info",
};

/** Icons for the actions players reach for most; every button keeps its words. */
const ACTION_ICON: Partial<Record<string, IconName>> = { undo: "undo", regenerate: "refresh", rerun: "refresh", send: "send", timelapse: "fast-forward", play: "play", edit: "edit" };

/**
 * The receipt's order: what went wrong first, so it never hides behind "n more";
 * then time, money, the roll, the changes, how the message was read, and what the engine didn't track.
 */
const RECEIPT_ORDER: readonly ChipKind[] = ["decline", "degraded", "pending", "played_for_user", "turn", "elapsed", "price", "undo", "roll", "change", "not_action", "fix", "world_made", "mode_change", "untracked"];

/** Segments the receipt line shows before "n more". */
const RECEIPT_SEGMENTS = 3;

/** A reply's `done` chips in receipt order, the few the line shows, and how many more its full list holds. */
export function receiptLine(done: readonly Chip[]): { sorted: Chip[]; shown: Chip[]; more: number } {
  const rank = (chip: Chip) => {
    const at = RECEIPT_ORDER.indexOf(chip.kind);
    return at < 0 ? RECEIPT_ORDER.length : at;
  };
  const sorted = [...done].sort((a, b) => rank(a) - rank(b));
  return { sorted, shown: sorted.slice(0, RECEIPT_SEGMENTS), more: Math.max(0, sorted.length - RECEIPT_SEGMENTS) };
}

/** Matches the decorator scope `message:<id>:…` (dom-decorator-service scope templates). */
export function messageIdFromScope(scope: string): MessageId | null {
  const match = /^message:([^:]+):/.exec(scope);
  return match?.[1] ?? null;
}

/** A reply's chips; with `clock`, the world's time after its turn first (the line under the reply says it wherever that line is given). */
export function MessageChips(props: { messageId: MessageId; clock: boolean }) {
  const app = useApp();
  const view = useView();
  if (!view || view.status === "not_world") return null;
  const chips = view.chips.filter((chip) => chip.messageId === props.messageId);
  const when = props.clock ? view.replyClocks[props.messageId] : undefined;
  if (chips.length === 0 && when === undefined) return null;
  // A pack's rendering for a kind replaces the default wherever that chip shows.
  const show = (chip: Chip, fallback: ComponentType<ChipProps>) => {
    const Chosen = app.catalog.chips.get(chip.kind) ?? fallback;
    return <Chosen key={chip.id} chip={chip} chatId={view.chatId} send={app.send} />;
  };
  const done = chips.filter((chip) => chipRole(chip) === "done");
  const offers = chips.filter((chip) => chipRole(chip) === "offer");
  const isTurnBlocker = (chip: Chip): boolean => chip.id.startsWith(WHOLE_FILES_CHIP) || chip.kind === "next_message" || chip.id.startsWith("approval:");
  const decisions = chips.filter((chip) => chipRole(chip) === "decision");
  const blockers = decisions.filter(isTurnBlocker);
  const otherDecisions = decisions.filter((chip) => !isTurnBlocker(chip));
  const renderDecision = (chip: Chip) =>
    show(chip, chip.kind === "keep_report" ? KeepReportChip : chip.kind === "review" ? ReviewChip : chip.kind === "next_message" ? NextMessageChip : chip.kind === "improvised_ask" ? ImprovisedAskChip : DecisionCard);
  return (
    <div class="lre-chips" data-lre-chips={props.messageId}>
      {when !== undefined ? (
        <span class="lre-chat-when lre-small lre-muted" data-lre-reply-clock>
          <span class="lre-sr">World time after this turn: </span>
          {when}
        </span>
      ) : null}
      {blockers.map(renderDecision)}
      {done.length > 0 ? <Receipt chips={done} show={(chip) => show(chip, DefaultChip)} /> : null}
      {otherDecisions.map(renderDecision)}
      {offers.length > 0 ? <div class="lre-chat-offers">{offers.map((chip) => show(chip, OfferChip))}</div> : null}
    </div>
  );
}

/** One quiet line for what the turn did; a tap opens the full list, each chip with its own buttons. */
function Receipt(props: { chips: readonly Chip[]; show(chip: Chip): ComponentChildren }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const { sorted, shown, more } = receiptLine(props.chips);
  return (
    <div class="lre-chat-receipt">
      <button type="button" class="lre-chat-receipt-line" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setOpen(!open)}>
        <span class="lre-sr">What this turn did: </span>
        <span class="lre-chat-segs">
          {shown.map((chip, index) => {
            const tone = chipTone(chip);
            return (
              <Fragment key={chip.id}>
                {index > 0 ? (
                  <span class="lre-chat-dot" aria-hidden="true">
                    ·
                  </span>
                ) : null}
                <span class="lre-chat-seg" data-tone={tone}>
                  {tone === "neutral" ? null : <Icon name="alert" size={14} />}
                  <span class="lre-chat-seg-text">{chip.kind === "not_action" ? "Read as an action" : chip.label}</span>
                </span>
              </Fragment>
            );
          })}
          {more > 0 ? (
            <>
              <span class="lre-chat-dot" aria-hidden="true">
                ·
              </span>
              <span class="lre-chat-seg more">{more} more</span>
            </>
          ) : null}
        </span>
        <Icon name={open ? "chevron-up" : "chevron-down"} size={16} class="lre-chat-chev" />
      </button>
      {open ? (
        <div id={listId} class="lre-chat-receipt-list">
          {sorted.map((chip) => props.show(chip))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Sends a chip's choice as the player made it (with any payload), then starts the reply the choice
 * waits for: Lumiverse's Regenerate or Continue, or, for a new reply after a reply, which only the
 * player can start, a word to press Send. False when the engine refused it, which the player is told.
 */
export async function sendChipChoice(app: App, chip: Chip, choice: string, chatId: ChatId, payload?: JsonObject): Promise<boolean> {
  const intent = chipIntent(chip, choice, chatId, payload);
  if (intent.request) {
    const message = await app.send(intent.request);
    if (message.type === "lre.error") {
      app.toast(message.message, "error");
      return false;
    }
    if (message.request === "lre.chip" && intent.start === null) toastQueued(app, message.body);
  }
  await startGeneration(app, intent.start);
  return true;
}

/** Starts the reply a choice waits for: Lumiverse's Regenerate or Continue, or, for a new reply after a reply, which only the player can start, a word to press Send. */
export async function startGeneration(app: App, start: GenerateAs | null): Promise<void> {
  if (start === "send") app.toast("Press Send, with nothing typed, for the reply.", "info");
  else if (start !== null && !(await app.host.generate(start))) {
    const command = start === "continue" ? "Continue" : "Regenerate";
    app.toast(`Couldn't start ${command} here; use the message's ${command} button.`, "error");
  }
}

/**
 * An agent turn's review card (INC2-SPEC C13), in place of the chip's own buttons: the chat's cards
 * asked for on mount (`lre.review get`) and followed by `lre.review.update`, the one for this chip's
 * message and swipe shown with its pick. At a gate, an answer starts the turn again as it says. A
 * `get` that failed, with no push since, says so with Retry, so a turn waiting at its gate always has
 * something to press.
 */
function ReviewChip(props: ChipProps) {
  const app = useApp();
  const [busy, run] = useBusy();
  const [cards, setCards] = useState<ReviewCardView[] | null>(null);
  const [failed, setFailed] = useState(false);
  // Each Retry asks again.
  const [asked, setAsked] = useState(0);
  const [picked, setPicked] = useState<readonly string[]>([]);
  useEffect(() => followReview(props.chatId, { onReview: (listener) => app.client.onReview(listener), get: () => app.request<"lre.review">({ type: "lre.review", op: "get", chatId: props.chatId }) }, { cards: setCards, failed: setFailed }), [props.chatId, asked]);
  if (failed) return <ReviewUnread onRetry={() => setAsked((n) => n + 1)} />;
  const card = cards?.find((c) => c.messageId === props.chip.messageId && c.swipeId === props.chip.swipeId);
  if (!card) return null;
  const on = reviewHandlers(props.chatId, card.turn, {
    ask: (body) => app.request<"lre.review">(body),
    run,
    picked,
    setPicked,
    answered: async (next, start) => {
      setCards(next);
      await startGeneration(app, start);
    },
  });
  return <ReviewCard card={card} picked={picked} busy={busy} on={on} />;
}

function useChipAction(chip: Chip, chatId: ChatId): [boolean, (choice: string, payload?: JsonObject) => void] {
  const app = useApp();
  const view = useView();
  const [busy, run] = useBusy();
  return [
    busy,
    (choice, payload) =>
      run(async () => {
        // A failed run's way to what failed, and a reply's footer's way to its turn's record: the turn's page (the Live page where the chip names no turn), and nothing is sent.
        if (choice === "diagnostics" || (chip.kind === "turn" && choice === "record")) {
          const turn = chip.turns?.at(-1);
          app.open?.(turn === undefined ? { page: "live", chat: chatId } : { page: "turns", chat: chatId, at: [turn] });
          return;
        }
        // A harness turn's change to the world's document: Open in Build opens the chat's world there, and sends nothing.
        if (chip.kind === "world_made" && choice === "build") {
          const worldId = view?.worldId ?? null;
          if (worldId !== null) app.open?.({ page: "build", chat: chatId, at: [worldId] });
          return;
        }
        await sendChipChoice(app, chip, choice, chatId, payload);
      }),
  ];
}

interface ChipControls {
  busy: boolean;
  /** The action whose form is open. */
  asking: string | null;
  press(action: ChipAction): void;
  /** The open action's form, or null. */
  form: ComponentChildren;
}

/**
 * A chip's actions as the player presses them: one that asks for a value opens its form first, one
 * that picks an action again opens the Actions palette at it (the intent gate's Edit), or the
 * Timelapse sheet for a time skip, one that names an organization opens its page in Orgs (the
 * plan's Edit), and any other sends at once.
 */
function useChipControls(chip: Chip, chatId: ChatId): ChipControls {
  const app = useApp();
  const view = useView();
  const [busy, choose] = useChipAction(chip, chatId);
  const [asking, setAsking] = useState<string | null>(null);
  const open = chip.actions.find((action) => action.id === asking);
  const press = (action: ChipAction): void => {
    const input = action.input;
    if (input?.type === "action") void app.overlays.openPalette(input.action === view?.palette?.timelapse?.action ? "timelapse" : "actions", { chatId, chip, action: input.action, params: input.params });
    else if (input?.type === "org") app.ui.update((ui) => openAt(ui, "orgs", orgRoute(input.org, input.tab)));
    else if (input) setAsking(asking === action.id ? null : action.id);
    else choose(action.id);
  };
  return {
    busy,
    asking,
    press,
    form: open?.input && open.input.type !== "action" && open.input.type !== "org" ? <ChipInputForm key={open.id} action={open} input={open.input} currency={view?.currency ?? DEFAULT_CURRENCY} busy={busy} onSend={(payload) => choose(open.id, payload)} onCancel={() => setAsking(null)} /> : null,
  };
}

/** One chip action as a button; one that opens a form says whether it is open. */
function ActionButton(props: { action: ChipAction; controls: ChipControls; pill?: boolean }) {
  const { action, controls } = props;
  const icon = ACTION_ICON[action.id];
  const style = action.style === "primary" ? " primary" : action.style === "danger" ? " danger" : "";
  return (
    <button type="button" class={props.pill ? `lre-chat-pill${style}` : `lre-btn small${style}`} disabled={controls.busy} aria-expanded={action.input && action.input.type !== "action" && action.input.type !== "org" ? controls.asking === action.id : undefined} onClick={() => controls.press(action)}>
      {icon ? <Icon name={icon} size={16} /> : null}
      {action.label}
    </button>
  );
}

/**
 * The small form an action with an input opens: an amount in the world's currency, one of its
 * options, or text to edit, which an `optional` input may send empty (a swipe's "What should
 * change?"); Apply sends it as the chip's payload.
 */
function ChipInputForm(props: { action: ChipAction; input: Exclude<ChipInput, { type: "action" } | { type: "org" }>; currency: WorldCurrency; busy: boolean; onSend(payload: JsonObject): void; onCancel(): void }) {
  const { input } = props;
  const [text, setText] = useState(() => (input.type === "money" && input.value !== undefined ? formatMoneyInput(input.value, props.currency) : input.type === "text" ? input.value : ""));
  const [picked, setPicked] = useState(() => (input.type === "choice" ? (input.options[0]?.value ?? "") : ""));
  const cents = input.type === "money" ? parseMoneyInput(text, props.currency) : null;
  const optional = input.type === "text" && input.optional === true;
  const ok = input.type === "money" ? cents !== null && cents > 0 : input.type === "text" ? optional || text.trim() !== "" : picked !== "";
  return (
    <form
      class="lre-chat-form"
      data-lre-chip-input={props.action.id}
      onSubmit={(event) => {
        event.preventDefault();
        if (ok) props.onSend(input.type === "money" ? { cents } : input.type === "text" ? { text } : { value: picked });
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") props.onCancel();
      }}
    >
      <Field label={optional ? `${input.label} (optional)` : input.label}>
        {input.type === "money" ? (
          <MoneyInput currency={props.currency} value={text} onInput={setText} label={input.label} invalid={text.trim() !== "" && !ok} autoFocus />
        ) : input.type === "text" ? (
          <textarea class="lre-input" aria-label={input.label} rows={Math.min(12, Math.max(3, text.split("\n").length))} value={text} onInput={(event) => setText(event.currentTarget.value)} autoFocus />
        ) : (
          <select class="lre-input" aria-label={input.label} value={picked} onChange={(event) => setPicked(event.currentTarget.value)}>
            {input.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        )}
      </Field>
      <div class="lre-chat-actions">
        <Button type="submit" variant="primary" size="sm" icon="check" disabled={props.busy || !ok}>
          Apply
        </Button>
        <Button variant="ghost" size="sm" disabled={props.busy} onClick={props.onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** How many lines of a chip's detail show before the rest fold under "+N more". */
const DETAIL_LINES = 8;

/**
 * A chip's detail, a line each: past `DETAIL_LINES` lines the rest fold under "+N more", which
 * opens them, so a long list (every move a Things tidied chip made) is all there without crowding
 * the receipt.
 */
export function ChipDetail(props: { detail: string }) {
  const lines = props.detail.split("\n");
  if (lines.length <= DETAIL_LINES) return <span class="lre-chip-detail">{props.detail}</span>;
  return (
    <div class="lre-chip-detail">
      {lines.slice(0, DETAIL_LINES).join("\n")}
      <details class="lre-chip-more" data-lre-chip-more>
        <summary>{`+${lines.length - DETAIL_LINES} more`}</summary>
        {lines.slice(DETAIL_LINES).join("\n")}
      </details>
    </div>
  );
}

/** A chip in full, as the receipt's list shows it: its icon, label and detail, its buttons and any open form. */
export function DefaultChip(props: ChipProps) {
  const { chip } = props;
  const controls = useChipControls(chip, props.chatId);
  return (
    <div class={controls.busy ? "lre-chip busy" : "lre-chip"} data-kind={chip.kind} data-tone={chipTone(chip)}>
      <div class="lre-chip-row">
        <Icon name={CHIP_ICON[chip.kind]} size={16} class="lre-chip-icon" />
        <div class="lre-chip-text">
          <span class="lre-chip-label">{chip.label}</span>
          {chip.detail ? <ChipDetail detail={chip.detail} /> : null}
        </div>
        {chip.actions.length > 0 ? (
          <div class="lre-chat-actions">
            {chip.actions.map((action) => (
              <ActionButton key={action.id} action={action} controls={controls} />
            ))}
          </div>
        ) : null}
      </div>
      {controls.form}
    </div>
  );
}

/** The lines of a decision's detail a migrated chip carries apart (`Chip.spoilers`: an outline gate's lines carrying a secret), shown as plain lines; nothing when it holds none. */
export function DetailLines(props: { lines: readonly string[] | undefined }) {
  const { lines } = props;
  if (!lines || lines.length === 0) return null;
  return (
    <ul class="lre-chat-lines">
      {lines.map((line, i) => (
        <li key={i} class="lre-chat-line">
          {line}
        </li>
      ))}
    </ul>
  );
}

/** Next-message gate chip under the last reply (`turn.onNextMessage`, 4.01-tasks §5.1). */
function NextMessageChip(props: ChipProps) {
  const { chip } = props;
  const [busy, choose] = useChipAction(chip, props.chatId);
  const [remember, setRemember] = useState(false);
  const asking = chip.actions.some((action) => action.id === "wait");
  const hintOf = (id: string): string | undefined =>
    id === "wait"
      ? "Hold my message until it is recorded."
      : id === "go on" && asking
        ? "Play my message now. What is still owed is recorded after the new reply."
        : undefined;
  return (
    <div class={busy ? "lre-chat-decision busy" : "lre-chat-decision"} data-kind={chip.kind} data-tone="warn" role="group" aria-label={chip.label}>
      <div class="lre-chat-decision-head">
        <Icon name={CHIP_ICON[chip.kind]} class="lre-chat-decision-icon" />
        <div class="lre-chat-decision-text">
          <strong class="lre-chat-decision-label">{chip.label}</strong>
          {chip.detail ? <span class="lre-chat-decision-detail">{chip.detail}</span> : null}
        </div>
      </div>
      <div class="lre-chat-actions">
        {chip.actions.map((action) => {
          const hint = hintOf(action.id);
          const style = action.style === "primary" ? " primary" : action.style === "danger" ? " danger" : "";
          return (
            <button
              key={action.id}
              type="button"
              class={`lre-btn small${style}`}
              disabled={busy}
              title={hint}
              onClick={() => choose(action.id, asking && remember ? { remember: true } : undefined)}
            >
              {action.label}
            </button>
          );
        })}
      </div>
      {asking ? (
        <div class="lre-chat-decision-detail">
          <div>
            <strong>Wait:</strong> Hold my message until it is recorded.
          </div>
          <div>
            <strong>Go on:</strong> Play my message now. What is still owed is recorded after the new reply.
          </div>
          <label class="lre-check">
            <input type="checkbox" checked={remember} disabled={busy} onChange={(event) => setRemember(event.currentTarget.checked)} />
            <span>Do this every time</span>
          </label>
        </div>
      ) : null}
    </div>
  );
}

/** Non-blocking chip for something improvised whose box is `asked` (`4.01-tasks.md` §4.67 (c), §5.1). */
export function ImprovisedAskChip(props: ChipProps) {
  const { chip } = props;
  const controls = useChipControls(chip, props.chatId);
  return (
    <div class={controls.busy ? "lre-chat-decision busy" : "lre-chat-decision"} data-kind={chip.kind} data-tone="warn" role="group" aria-label={chip.label}>
      <div class="lre-chat-decision-head">
        <Icon name={CHIP_ICON[chip.kind]} class="lre-chat-decision-icon" />
        <div class="lre-chat-decision-text">
          <strong class="lre-chat-decision-label">{chip.label}</strong>
          {chip.detail ? <span class="lre-chat-decision-detail">{chip.detail}</span> : null}
        </div>
      </div>
      {chip.actions.length > 0 ? (
        <div class="lre-chat-actions">
          {chip.actions.map((action) => (
            <ActionButton key={action.id} action={action} controls={controls} />
          ))}
        </div>
      ) : null}
      {controls.form}
      <span class="lre-chat-decision-detail">Play goes on meanwhile. It stands as improvised until you answer.</span>
    </div>
  );
}

/** A decision the player owes: a card with its question, detail and answers, marked when the next send lapses it. */
function DecisionCard(props: ChipProps) {
  const { chip } = props;
  const controls = useChipControls(chip, props.chatId);
  return (
    <div class={controls.busy ? "lre-chat-decision busy" : "lre-chat-decision"} data-kind={chip.kind} data-tone={chipTone(chip) === "neg" ? "neg" : "warn"} role="group" aria-label={chip.label}>
      {chip.expires === "next_send" ? (
        <span class="lre-chat-due">
          <Icon name="send" size={14} />
          Answer before you send
        </span>
      ) : null}
      <div class="lre-chat-decision-head">
        <Icon name={CHIP_ICON[chip.kind]} class="lre-chat-decision-icon" />
        <div class="lre-chat-decision-text">
          <strong class="lre-chat-decision-label">{chip.label}</strong>
          {chip.detail ? <span class="lre-chat-decision-detail">{chip.detail}</span> : null}
          <DetailLines lines={chip.spoilers} />
        </div>
      </div>
      {chip.actions.length > 0 ? (
        <div class="lre-chat-actions">
          {chip.actions.map((action) => (
            <ActionButton key={action.id} action={action} controls={controls} />
          ))}
        </div>
      ) : null}
      {controls.form}
    </div>
  );
}

/**
 * An offer as compact pills: one action makes the whole pill its button ("Send: the
 * suggestion"), several sit as pills after the offer's label ("Swipe as… Re-narrate · Re-run"). The
 * detail follows in quiet text, so a touch screen loses none of it.
 */
function OfferChip(props: ChipProps) {
  const { chip } = props;
  const controls = useChipControls(chip, props.chatId);
  const detailId = useId();
  const only = chip.actions.length === 1 ? chip.actions[0] : undefined;
  const detail = chip.detail ? (
    <span id={detailId} class="lre-chat-offer-detail">
      {chip.detail}
    </span>
  ) : null;
  if (only) {
    const pill = (
      <button
        type="button"
        class={only.style === "primary" ? "lre-chat-pill primary" : "lre-chat-pill"}
        aria-describedby={detail ? detailId : undefined}
        aria-expanded={only.input ? controls.asking === only.id : undefined}
        disabled={controls.busy}
        onClick={() => controls.press(only)}
      >
        <Icon name={CHIP_ICON[chip.kind]} size={16} />
        <strong>{only.label}:</strong>
        <span class="lre-chat-pill-text">{chip.label}</span>
      </button>
    );
    return (
      <div class={controls.busy ? "lre-chat-offer busy" : "lre-chat-offer"} data-kind={chip.kind}>
        {pill}
        {detail}
        {controls.form}
      </div>
    );
  }
  return (
    <div class={controls.busy ? "lre-chat-offer busy" : "lre-chat-offer"} data-kind={chip.kind} role="group" aria-label={chip.label} aria-describedby={detail ? detailId : undefined}>
      <span class="lre-chat-offer-lead">
        <Icon name={CHIP_ICON[chip.kind]} size={16} />
        {chip.label}
      </span>
      {chip.actions.map((action) => (
        <ActionButton key={action.id} action={action} controls={controls} pill />
      ))}
      {detail}
      {controls.form}
    </div>
  );
}

const KEEP_STATUS: Record<KeepLine["status"], string> = {
  dropped: "no longer valid here",
  inert: "made on another branch",
  converted: "kept",
};

/**
 * Keep report rows. An event group (a payment with its history line and item) drops and converts
 * as one unit, so its members show as one row with their count; lines outside a group merge when
 * they read the same. Converting a row's line converts its whole group.
 */
export function keepRows(lines: readonly KeepLine[]): { line: KeepLine; count: number }[] {
  const rows: { key: string; line: KeepLine; count: number }[] = [];
  for (const line of lines) {
    const key = `${line.messageId}\u0000${line.status}\u0000${line.group !== undefined ? `g:${line.group}` : `t:${line.text}`}`;
    const row = rows.find((r) => r.key === key);
    if (row) row.count += 1;
    else rows.push({ key, line, count: 1 });
  }
  return rows.map(({ line, count }) => ({ line, count }));
}

/** The Keep report (DESIGN §4.3), its own decision card: convert per entry, Keep, and one-tap Discard. */
export function KeepReportChip(props: ChipProps) {
  const app = useApp();
  const view = useView();
  const { chip } = props;
  const [busy, choose] = useChipAction(chip, props.chatId);
  const [converting, runConvert] = useBusy();
  const lines = keepRows(view?.keepReport ?? []);
  return (
    <div class="lre-chat-decision lre-chat-keep" data-kind="keep_report" data-tone="warn" role="group" aria-label={chip.label}>
      <div class="lre-chat-decision-head">
        <Icon name={CHIP_ICON.keep_report} class="lre-chat-decision-icon" />
        <div class="lre-chat-decision-text">
          <strong class="lre-chat-decision-label">{chip.label}</strong>
          {chip.detail ? <span class="lre-chat-decision-detail">{chip.detail}</span> : null}
        </div>
        <Badge tone="warn">
          {lines.length} entr{lines.length === 1 ? "y" : "ies"}
        </Badge>
      </div>
      {lines.length > 0 ? (
        <div class="lre-chat-keep-rows">
          {lines.map(({ line, count }) => {
            const convert = convertRequest(line, props.chatId);
            const key = "marker" in line.ref ? `${line.messageId}:m${line.ref.marker}` : `${line.messageId}:${line.ref.in}:${"seq" in line.ref ? line.ref.seq : 0}:${line.ref.index}`;
            return (
              <div class="lre-chat-keep-row" key={key}>
                <span class="lre-chat-keep-text">
                  {line.text}
                  <span class="lre-chat-keep-sub">
                    {line.status === "converted" ? <Icon name="check" size={14} /> : null}
                    {KEEP_STATUS[line.status]}
                    {count > 1 ? ` · ${count} linked changes` : ""}
                  </span>
                </span>
                {convert && line.status !== "converted" ? (
                  <Button
                    size="sm"
                    disabled={converting}
                    onClick={() =>
                      runConvert(async () => {
                        await app.request(convert);
                      })
                    }
                  >
                    Convert
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
      <div class="lre-chat-actions">
        {chip.actions.map((action) => (
          <Button key={action.id} size="sm" variant={action.id === "discard" ? "danger" : action.style === "primary" ? "primary" : "secondary"} disabled={busy} onClick={() => choose(action.id)}>
            {action.label}
          </Button>
        ))}
      </div>
    </div>
  );
}
