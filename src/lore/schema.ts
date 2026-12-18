// The lore area's versioned migration metadata (plan §9, Appendix B, 4.1.1.3 W2).
// Canonical PostgreSQL tables (`lore_entry_number`, `lore_world_number`, `lore_old_id`,
// `lore_index`, `lore_index_own`, `lore_binding`, `lore_proposal`, `lore_write_log`,
// `lore_projection`) are created idempotently by `ensureRpePostgresSchema`.

import type { Migration } from "../app/migrations";

export const LORE_MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "book entry numbers" },
  { version: 2, name: "the lore index" },
  { version: 3, name: "lore overlays" },
  { version: 4, name: "lore proposals and writes" },
  { version: 5, name: "projection books" },
  { version: 6, name: "overlays by writer and place" },
  { version: 7, name: "world entry numbers" },
  { version: 8, name: "world entries keep their own numbers in index and overlays" },
  { version: 9, name: "index lines by entry revision and own edits beside them" },
  { version: 10, name: "extra fields on index lines" },
  { version: 11, name: "proposals carry draft book, title, keys, passage, world and stamp" },
  { version: 12, name: "writes kept in lore_write_log with world and stamp" },
  { version: 13, name: "lore bindings" },
  { version: 14, name: "carried lore ids from legacy index" },
  { version: 15, name: "lore overlays live in store changes" },
];
