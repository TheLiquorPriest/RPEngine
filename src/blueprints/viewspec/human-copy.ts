// UX-SPEC §§1.2, 4.2 and 12.1–12.2 and 14.6. Audit visible copy, never internal argument names.
const banned = [
  "Supporting Ensemble Group", "ensemble_member", "Choose the model in Antigravity", "Open Antigravity on this machine",
  "clockRateRatio", "livedElapsedMs", "castLineTrusted", "portrayalMode", "offscreen_character_beat",
  "startAtClockMs", "endAtClockMs", "salienceRank",
  "in the smallest currency unit", "in parts per ten thousand", "minorUnits", "<s by=", "[phone]", "[imsg]", "[dcmsg]",
  "migration/v4.json", "Choose an action available to this viewer",
  "World Info", "ProtectedUnknownLock", "Carried in Seat Window (KV Hit)", "Dry-Run",
  "Provisional Entity Triage", "POV Folio", "Due at world time (ms)", "QuickJS", "ViewSpec JSON",
  "Record now", "Settle now", "Read again", "Read them again", "weighs ", "reckoned", "Now, at the chat's head",
  "Spawn someone", "No chat", "Check the tags", "Use tags", "Use two steps", "Audio: not said, so it is sent",
  "rpe_review Consent Inbox", "ACP Harness", "agy acp", "the six facts", "Let go",
];
const plumbing = [
  /\b(?:bps|cents)\b/i,
  /\b(?:Conservation|Loom|Ingestion|z[0-3]|D\d+)\b/i, /\b[A-Z][a-z]+[A-Z][a-z]+[A-Z]\w*\b/,
  /[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i,
  /\btalk-[\da-f]{6,}/i, /(?:#\d{4,}|\b(?:mem|m|p|(?:st-)?character-c)-\d+\b)/i,
  /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/i, /\brph\.session\s*\(/i,
  /\b(?:sticky|cooldown|ENOENT|ACTORS: lead|ROOMS: No rooms yet)\b/i,
  /\bBOOKS\b/, /^\s*(?:Evidence|seat)\s*$/i,
];
export function auditHumanCopy(text: string): string[] {
  const normalized = text.replaceAll("’", "'").replace(/\s+/g, " ");
  const lower = normalized.toLowerCase();
  return [
    ...banned.filter(word => lower.includes(word.toLowerCase())),
    ...plumbing.flatMap(pattern => normalized.match(pattern)?.slice(0, 1) ?? []),
  ];
}
