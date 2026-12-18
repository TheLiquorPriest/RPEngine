// The app area's versioned migration metadata (plan Appendix B, "App", 4.1.1.3 W2).
// Canonical PostgreSQL tables (`provider_key`, `page_token`, `"switch"`, `meta`, `migration`)
// are created idempotently by `ensureRpePostgresSchema`; these version entries preserve
// forward-only area version numbering and downgrade refusal.

import type { Migration } from "./migrations";

export const APP_MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "keys, page tokens and switches" },
  { version: 2, name: "keys and switches carry the user" },
  { version: 3, name: "the provider key in provider_key, the web token and the extension's key in page_token" },
  { version: 4, name: "the models each provider key taken at the switch opens" },
];
