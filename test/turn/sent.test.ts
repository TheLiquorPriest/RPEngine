// What the lead is given of the prompt Lumiverse sent and of its briefing (plan §4.2 "A prompt with pictures", §10.2, Y6): a picture,
// by its data or its web address and in any message, goes to a model known to take pictures; what is left out, and a part of the briefing that could not
// be made, is told in the briefing by a line of the notices part and kept on the run, never left out in silence. The one means that
// leaves things out is the Author's and a narrator's alike. Played through the stand-in Lumiverse on the scripted model, the prompt
// handed to the turn as the door hands it with a picture added. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { PromptMessage } from "rp-harness/contracts";
import { promptOf } from "../../src/turn/request";
import { type TurnBed } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const PICTURE = "data:image/png;base64,iVBORw0KGgo=";
const picture = (url = PICTURE) => ({ type: "image_url", image_url: { url } });

test("the one means, for the Author's prompt and a narrator's: every picture, by its data or its web address and in any message, goes only to a model that takes pictures; parts that are neither text nor a picture are left out, by message", () => {
  const prompt = [
    { role: "system" as const, content: [{ type: "text", text: "The preset." }, picture()] },
    { role: "user" as const, content: [{ type: "text", text: "Look." }, picture(), picture()] },
    { role: "assistant" as const, content: [{ type: "text", text: "I see." }, picture()] },
    { role: "user" as const, content: [{ type: "text", text: "And this." }, picture("https://pictures.example.invalid/gull.png"), { type: "input_audio", input_audio: { data: "AAAA", format: "wav" } }] },
  ];
  const texts = (messages: PromptMessage[]) => messages.map((m) => (typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "url" in p ? `[${p.url}]` : `[${p.mimeType}]`)).join("")));

  const taking = promptOf(prompt, true);
  expect(texts(taking.messages)).toEqual(["The preset.[image/png]", "Look.[image/png][image/png]", "I see.[image/png]", "And this.[https://pictures.example.invalid/gull.png]"]);
  expect(taking.left).toEqual([{ what: "parts", messages: [3], count: 1 }]);

  const textOnly = promptOf(prompt, false);
  expect(texts(textOnly.messages)).toEqual(["The preset.", "Look.", "I see.", "And this."]);
  expect(textOnly.left).toEqual([
    { what: "pictures", messages: [0, 1, 2, 3], count: 5 },
    { what: "parts", messages: [3], count: 1 },
  ]);
  // Roles, order and text stand as Lumiverse sent them.
  expect(textOnly.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
});
