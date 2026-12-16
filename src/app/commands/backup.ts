// `rpe backup`: one archive of the database and the file tree. While RPE runs, the running app makes
// it, since only the process that holds a session's store open can copy it; with RPE stopped, the
// command reads every file itself. What it does not hold (a store another process holds alone, a
// link) is said first.

import { exclusive } from "../recovery/operation";
import { resolve } from "node:path";
import type { CliIO } from "../cli";
import { makeBackup } from "../backup";
import type { AppConfig, DataPaths } from "../config";
import { skippedWords } from "../../shared/backup-words";
import { backupByServer } from "./writer";

export async function backupCommand(paths: DataPaths, config: AppConfig, out: string | undefined, io: CliIO): Promise<number> {
  const at = out === undefined ? undefined : resolve(out);
  const made = (await backupByServer(paths, config, io, at)) ?? (await exclusive(paths.root, "backup", () => makeBackup(paths, io.now(), at)));
  for (const line of skippedWords(made.skipped)) io.out(line);
  io.out(`Backed up the database and ${made.files} files of the tree to ${made.path} (${(made.bytes / 1048576).toFixed(1)} MiB, sha256 ${made.sha256}).`);
  return 0;
}
