// A typed view of RPE's, as the data a tool's answer carries: JSON leaves out a field a view does not hold, so the model reads what the
// page's route would send, key for key.

import type { JsonValue } from "rp-harness/contracts";

export function plain(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value));
}
