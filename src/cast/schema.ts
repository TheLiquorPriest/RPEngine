// The cast's versioned migration metadata (plan §7.1, Appendix B "Characters", 4.1.1.3 W2).
// Canonical PostgreSQL tables (`character`, `character_doc`, `character_pin`, `character_setting`,
// `cast_binding`) are created idempotently by `ensureRpePostgresSchema`.

import type { Migration } from "../app";

export const CAST_MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "the cast" },
  { version: 2, name: "the cast's writes are changes of the store" },
  { version: 3, name: "a character keeps the world's person it is" },
  { version: 4, name: "a branch keeps the bases and the pins as they stood when it was made" },
  { version: 5, name: "a character's sheet keeps its settings" },
];
