// What a backup leaves out, and how that is said: first and plainly, by the Storage page and by `rpe backup` alike.

/** What a backup leaves out: a link in the tree (a backup holds what is in the folder, not what a link points to), or a session's store the running app holds open, which nothing else can read while it does. */
export interface BackupSkip {
  /** Its path in the archive's names (`files/…`). */
  path: string;
  cause: "link" | "held";
  /** The session whose store it is, where it is one. */
  session?: string;
}

/** What a backup does not hold, in the order it is said: the sessions held open by the running app, then the links. Empty where it holds everything. */
export function skippedWords(skipped: readonly BackupSkip[]): string[] {
  const held = skipped.filter((s) => s.cause === "held");
  const links = skipped.filter((s) => s.cause === "link");
  const one = held.length === 1;
  return [
    ...(held.length === 0 ? [] : [`This backup does NOT hold ${one ? "the session" : `${held.length} sessions`} ${held.map((s) => s.session ?? s.path).join(", ")}: ${one ? "its store is" : "their stores are"} open in the running app, which holds ${one ? "it" : "them"} alone. Stop RPE, then make the backup, to hold ${one ? "it" : "them"} too.`]),
    ...(links.length === 0 ? [] : [`Left out, being links: ${links.map((s) => s.path).join(", ")}.`]),
  ];
}
