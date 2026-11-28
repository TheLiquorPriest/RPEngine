// RPE's file port against the files part of RPH's contract kit: the kit's seed laid in RPE's real
// tree (the shipped level laid out from a shipped folder, the chat placed under its character).
//
// The kit as pinned knows an agent's places as the notes and the turn's folders alone: it compares `writable` with exactly them
// and writes in each as a generated file. RPE adds the chat's lasting workspace, of the notes kind, to them. The port is handed
// to the kit with that one folder left out of the `writable` it answers with, so every other check of the contract runs on RPE's
// own port; `notes.test.ts` holds the workspace. Lifted when RPH's `Places` has a place of its own for it.

import type { FilesPort, Places, Refused } from "rp-harness/contract";
import { runKitPart } from "rp-harness/testing/kit";
import { WORKSPACE_FOLDER } from "../../src/tree/index";
import { layTree } from "./fixtures";

const hidden = `${WORKSPACE_FOLDER}/`;
const without = <T extends Places | Refused>(answer: T): T => ({ ...answer, writable: answer.writable.filter((w) => w !== hidden) });

runKitPart("RPE's file tree", "files", async (seed, place) => {
  const tree = await layTree(seed, place);
  const files: FilesPort = {
    ...tree.port,
    places: async (scope) => without(await tree.port.places(scope)),
    write: async (scope, path, op, by) => {
      const result = await tree.port.write(scope, path, op, by);
      return result.status === "refused" ? without(result) : result;
    },
    find: async (scope, query) => {
      const result = await tree.port.find(scope, query);
      return result.status === "refused" ? without(result) : result;
    },
  };
  return { files, close: () => tree.close() };
});
