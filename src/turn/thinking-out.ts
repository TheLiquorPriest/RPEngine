// The agents' thinking on its way to the chat's thinking block (plan §10.7). The harness gives it a few characters at a time as the
// models write it; Lumiverse lays its whole thinking block out again at each piece it is sent, so a long turn's thinking, sent so,
// costs the page more with every piece. Here it is gathered and sent at most every `everyMs`, in order and whole, each stretch under
// its heading, anything else that goes to the chat (a progress line, the reply's text, its end) sending what is gathered first.
// The chat's block is given `chars` characters of a turn's thinking at most (null: all of it); past them it is given the `held` line
// once, and after it only the progress lines. The thinking itself reaches RPE's own pages whole, as it arrives, by the trace.
//
// The thinking block is also what keeps a long generation alive: Lumiverse ends one that sends it no text for ten minutes. Gathered
// thinking goes out within `everyMs` of coming, so it keeps that as it did. Past `chars` the harness still counts the thinking it
// gives as shown, so its own keep-alive line never comes while an agent thinks on: here, while thinking is held back from the chat,
// the harness's `still` line goes out after `silenceMs` with nothing sent, as the harness would send it.

import type { Clock } from "rp-harness/contracts";

/** Where the thinking goes: the chat's thinking block, as the reply's stream writes it. */
export interface ThinkingTarget {
  reasoning(text: string): void;
  progress(line: string): void;
}

export interface ThinkingOutOptions {
  clock: Required<Pick<Clock, "now" | "setTimeout" | "clearTimeout">>;
  /** The most milliseconds thinking is gathered before it is sent (`reply.thinkingEveryMs`). */
  everyMs: number;
  /** The characters of the turn's thinking the chat's block is given; null: all of it (`reply.thinkingChars`). */
  chars: number | null;
  /** The line the chat's block is given once its share is spent; undefined where the progress part has none, and then nothing is. */
  held: string | undefined;
  /** The harness's line for a silence (`still`), filled with how long the turn has gone on; undefined where it has none. */
  still(fields: { elapsed: string }): string | undefined;
  /** The harness's silence before that line (`progress.silenceSeconds`), in milliseconds. */
  silenceMs: number;
}

export class ThinkingOut {
  readonly #to: ThinkingTarget;
  readonly #o: ThinkingOutOptions;
  readonly #began: number;
  #gathered = "";
  #gathering: unknown = null;
  /** Characters of thinking the chat's block was given. */
  #given = 0;
  #spent = false;
  /** Thinking held back from the chat since the last text went to it: the harness then thinks the chat saw it. */
  #withheld = false;
  #silence: unknown = null;
  #over = false;

  constructor(to: ThinkingTarget, options: ThinkingOutOptions) {
    this.#to = to;
    this.#o = options;
    this.#began = options.clock.now();
  }

  /** A piece of an agent's thinking, with the heading of its stretch where it begins one. */
  thinking(text: string, heading: string | readonly string[] | undefined): void {
    if (this.#over || text === "") return;
    if (this.#spent) {
      // Held back, it is no text the chat sees: the silence goes on counting from the last that went.
      this.#withheld = true;
      if (this.#silence === null) this.#armSilence();
      return;
    }
    const room = this.#o.chars === null ? Infinity : this.#o.chars - this.#given - this.#gathered.length;
    // Do not orphan a heading when the preceding stretch spent the last character exactly.
    if (room > 0 && heading !== undefined) {
      for (const line of typeof heading === "string" ? [heading] : heading) if (line.trim()) this.#line(line);
    }
    if (text.length <= room) {
      this.#gathered += text;
      this.#gathering ??= this.#o.clock.setTimeout(() => this.send(), this.#o.everyMs);
      return;
    }
    this.#gathered += text.slice(0, room);
    this.send();
    this.#spent = true;
    if (this.#o.held !== undefined && this.#o.held.trim() !== "") this.#line(this.#o.held);
    this.#withheld = true;
    this.#armSilence();
  }

  /** A progress line, after the thinking gathered before it. */
  progress(line: string): void {
    if (this.#over) return;
    this.#line(line);
  }

  /** Sends what is gathered now: before anything else goes to the chat, and at the end. */
  send(): void {
    if (this.#gathering !== null) this.#o.clock.clearTimeout(this.#gathering);
    this.#gathering = null;
    if (this.#gathered === "") return;
    const text = this.#gathered;
    this.#gathered = "";
    this.#given += text.length;
    this.#to.reasoning(text);
    this.#sent();
  }

  /** The reply's stream ends: what is gathered goes, and nothing after it. */
  end(): void {
    this.send();
    this.#over = true;
    if (this.#silence !== null) this.#o.clock.clearTimeout(this.#silence);
    this.#silence = null;
  }

  #line(line: string): void {
    this.send();
    this.#to.progress(line);
    this.#sent();
  }

  #sent(): void {
    this.#withheld = false;
    if (this.#spent) this.#armSilence();
  }

  #armSilence(): void {
    if (this.#silence !== null) this.#o.clock.clearTimeout(this.#silence);
    this.#silence = this.#o.clock.setTimeout(() => {
      this.#silence = null;
      if (this.#over || !this.#withheld) return;
      const seconds = Math.floor((this.#o.clock.now() - this.#began) / 1000);
      const line = this.#o.still({ elapsed: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` });
      if (line !== undefined && line.trim() !== "") this.#line(line);
    }, this.#o.silenceMs);
  }
}
