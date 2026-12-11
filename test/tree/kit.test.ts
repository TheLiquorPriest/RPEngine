// RPE's file port against the files part of RPH's contract kit: the kit's seed laid in RPE's real
// tree (the shipped level laid out from a shipped folder, the chat placed under its character). The
// chat's lasting workspace is one of the places an agent writes, of the notes kind, as the kit takes it.

import { runKitEnv, runKitPart } from "rp-harness/testing/kit";
import { treeFiles } from "../../src/tree/index";
import { layTree } from "./fixtures";

runKitPart(
  "RPE's file tree",
  "files",
  async (seed, place) => {
    const tree = await layTree(seed, place);
    return { files: tree.port, close: () => tree.close() };
  },
  { carried: true, watch: true },
);

runKitEnv("RPE's file tree", (cwd) =>
  treeFiles({
    files: cwd,
    user: "kit-user",
    chats: {} as never,
    turnFolder: async () => null,
    writes: {} as never,
    now: () => 0,
  }).disk.env,
);
