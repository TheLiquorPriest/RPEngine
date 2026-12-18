// §10.3. Deliver a two-step reply whole even across a clock tick at release.

import { afterEach, describe, expect, test } from "bun:test";
import type { LiveEvent } from "../../src/shared/api";
import { REAL_CLOCK } from "../ext/rig";
import { replying } from "./bed";
import { CHAT, CONNECTION, openTurnBed, PRESET, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(options: Parameters<typeof openTurnBed>[0]): Promise<TurnBed> {
  const b = await openTurnBed(options);
  beds.push(b);
  return b;
}

/** Follows the bed's chat on RPE's live hub, each event as it is published, with `onEvent` called then. */
function follow(b: TurnBed, onEvent: (event: LiveEvent) => void = () => undefined): LiveEvent[] {
  const heard: LiveEvent[] = [];
  b.app.live.follow(CHAT, {
    take: (batch) => {
      // The hub carries only the kinds it declares, each with its declared data: the shared types say which.
      for (const event of batch.events as unknown as readonly LiveEvent[]) {
        heard.push(event);
        onEvent(event);
      }
      return true;
    },
  });
  return heard;
}

describe("a turn played through", () => {

  test("a two-step message leaves whole at its release even when the clock ticks between every reading", async () => {
    let tick = Date.now();
    const clock = { ...REAL_CLOCK, now: () => ++tick };
    const b = await bed({
      clock,
      global: "reply:\n  form: two-step\n",
      off: ["rules/intent-owed-end"],
      answers: [replying("The lamp turns.")],
    });
    const heard = follow(b);
    const output: { at: number; text: string }[] = [];
    const play = b.turns.lane.play.bind(b.turns.lane);
    b.turns.lane.play = (turn, out, signal) => {
      const send = out.content.bind(out);
      out.content = (text) => {
        output.push({ at: clock.now(), text });
        send(text);
      };
      return play(turn, out, signal);
    };
    b.host.send(CHAT, "I climb the stairs.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    const turn = await settledTurn(b, out.generationId!);
    const [run] = await b.turns.runs.ofTurn(USER, turn.id);
    const released = heard.find((e) => e.kind === "released");
    expect(output.map((part) => part.text)).toEqual(["The lamp turns."]);
    expect(released?.data.at).toBeLessThan(output[0]!.at);
    expect(run?.released).toBe(released!.data.at);
    expect(run?.firstWord, `whole message sent at ${output[0]!.at}`).toBe(run?.released);
  });
});
