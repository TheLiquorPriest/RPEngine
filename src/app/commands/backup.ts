// `rpe backup`: one archive of the database and the file tree. What it does not hold (a session's store
// the running app holds open, a link) is said first.

import type { CliIO } from "../cli";
import { makeBackup } from "../backup";
import { skippedWords } from "../../shared/backup-words";
import type { DataPaths } from "../config";

export async function backupCommand(paths: DataPaths, out: string | undefined, io: CliIO): Promise<number> {
  const made = await makeBackup(paths, io.now(), out);
  for (const line of skippedWords(made.skipped)) io.out(line);
  io.out(`Backed up the database and ${made.files} files of the tree to ${made.path} (${(made.bytes / 1048576).toFixed(1)} MiB, sha256 ${made.sha256}).`);
  return 0;
}
