// The Assistant's message box, as logic: what Enter does (by the setting `assistant.enter`, the device, the keys held with it and an
// input method's composition), what the box says of it, and where a draft is kept (the browser's storage, a draft for each thread and
// for a new thread of each chat and of no chat, cleared once RPE took the message; for this page alone where the browser keeps none).

/** What Enter does in the box, as the setting `assistant.enter` takes it: as the device suits, it sends, or it makes a new line. */
export type EnterMode = "device" | "send" | "newline";

export const ENTER_MODES: readonly EnterMode[] = ["device", "send", "newline"];

/** A key pressed in the box, as its event gives it. */
export interface EnterPress {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  isComposing: boolean;
  /** 229 while an input method composes, where a browser leaves `isComposing` unset (Safari's last key of a composition). */
  keyCode?: number;
}

/**
 * Whether the device is typed on by touch: its main pointer is coarse and it has no fine pointer at all. A phone, or a tablet with no
 * keyboard and no trackpad, is; a tablet with a trackpad keyboard, a touch laptop and a desktop are not (they have a fine pointer).
 */
export function touchFirst(media: ((query: string) => boolean) | null = typeof matchMedia === "function" ? (query) => matchMedia(query).matches : null): boolean {
  if (media === null) return false;
  return media("(pointer: coarse)") && !media("(any-pointer: fine)");
}

/** Whether Enter sends in `mode` on a device typed on by touch or not: as the device suits, it sends only where there is a keyboard. */
export function enterSends(mode: EnterMode, touch: boolean): boolean {
  return mode === "send" || (mode === "device" && !touch);
}

/**
 * What a key in the box does: `send`, `newline` (the box takes it as it would), or `none` (not Enter, or an input method's composition,
 * which Enter only ends). Ctrl- or Cmd-Enter always sends; Shift-Enter makes a new line where Enter sends.
 */
export function enterAction(press: EnterPress, mode: EnterMode, touch: boolean): "send" | "newline" | "none" {
  if (press.key !== "Enter") return "none";
  if (press.isComposing || press.keyCode === 229) return "none";
  if (press.ctrlKey || press.metaKey) return "send";
  if (press.shiftKey) return "newline";
  return enterSends(mode, touch) ? "send" : "newline";
}

/** What Enter does now and what else sends or breaks a line, in a sentence: the control's tooltip. */
export function enterWords(mode: EnterMode, touch: boolean): string {
  return enterSends(mode, touch) ? "Enter sends; Shift-Enter makes a new line." : `Enter makes a new line; ${touch ? "Send sends" : "Ctrl-Enter, Cmd-Enter or Send sends"}.`;
}

/** The words of each choice of the setting, as the box's own control shows them: what Enter does with it, here. */
export function enterChoiceWords(mode: EnterMode, touch: boolean): string {
  if (mode === "send") return "Enter sends";
  if (mode === "newline") return "Enter: new line";
  return enterSends("device", touch) ? "Enter sends (this device)" : "Enter: new line (this device)";
}

/** Where a draft is kept: the thread's id, or a new thread's place (its chat, or none). */
export function draftKey(open: string | null, chat: string | null, inChat: boolean): string {
  return open ?? `new:${inChat && chat !== null ? chat : "none"}`;
}

/** The browser's storage as the drafts need it. */
export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The prefix of a draft's key in the browser's storage. */
export const DRAFT_PREFIX = "rpe:assistant-draft:";

export interface Drafts {
  get(key: string): string;
  /** Keeps `text` for `key` at once for this page, and in the browser's storage after `wait` ms (a long paste is written once). */
  put(key: string, text: string): void;
  /** Lets `key`'s draft go: RPE took the message. */
  clear(key: string): void;
  /** Writes what waits now: the page is going. */
  flush(): void;
}

/**
 * The drafts over `storage` (null: kept for this page alone, as where the browser keeps nothing). What a write to storage refuses (full,
 * or blocked) leaves the draft kept for the page.
 */
export function draftsOver(storage: DraftStorage | null, wait = 250, timers: { set(fn: () => void, ms: number): unknown; clear(timer: unknown): void } = { set: (fn, ms) => setTimeout(fn, ms), clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>) }): Drafts {
  const memory = new Map<string, string>();
  const waiting = new Map<string, string>();
  let timer: unknown = null;
  const write = (key: string, text: string): void => {
    try {
      if (text === "") storage?.removeItem(DRAFT_PREFIX + key);
      else storage?.setItem(DRAFT_PREFIX + key, text);
    } catch {
      // Kept for this page.
    }
  };
  const flush = (): void => {
    if (timer !== null) timers.clear(timer);
    timer = null;
    for (const [key, text] of waiting) write(key, text);
    waiting.clear();
  };
  return {
    get(key) {
      const held = memory.get(key);
      if (held !== undefined) return held;
      try {
        return storage?.getItem(DRAFT_PREFIX + key) ?? "";
      } catch {
        return "";
      }
    },
    put(key, text) {
      memory.set(key, text);
      waiting.set(key, text);
      if (timer === null) timer = timers.set(flush, wait);
    },
    clear(key) {
      memory.delete(key);
      waiting.delete(key);
      write(key, "");
    },
    flush,
  };
}
