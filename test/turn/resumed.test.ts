// W5. Restart notices in the shipped trace view.
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseNoticeLines } from "../../src/ui/notice-words";
import { resumedWords } from "../../src/ui/pages/turns/history-notes";
const EVENT = { kind: "resumed", run: "job", agents: ["assistant-1"], after: "restart" } as const;
test("the job's page and the trace view say it in the shipped notices file's words", async () => {
  const notices = parseNoticeLines(await readFile(join(import.meta.dir, "..", "..", "guidance", ".prompts", "notices.md"), "utf8"));
  expect(resumedWords({ ...EVENT, agents: [...EVENT.agents] }, notices)).toBe("RPE started again, and this job went on from where its record kept it, with assistant-1. Nothing it had already done was done again.");
  // A file that holds no line for it leaves the event drawn as it came.
  expect(resumedWords({ ...EVENT, agents: [...EVENT.agents] }, new Map())).toBeUndefined();
});
