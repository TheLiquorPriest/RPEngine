// CORE §3.3 primitive 2 and API ch. 4. Evaluate one focus path and redact dialogue without I/O or model calls.
import { arr, int, num, obj, oneOf, opt, type Static } from "@earendil-works/pi-schema";
import { defineSyncOp } from "../../supervisor";
import { poseSchema, portalPermeabilitySchema, type SensoryClarity } from "../types";

export const PORTAL_ACOUSTIC_PRESETS = {
  open_doorway: 0, curtain_arch: 6, closed_interior_door: 30, closed_heavy_door: 38, solid_wall: 45,
} as const;
// A projected sound cue can pass through both ingestion and a later read.
// Match the whole cue, never a prefix that could introduce unquoted speech.
const soundCue = /^(?:muffled|indistinct) (?:speech|voices?|sounds?|whispers?|footsteps)(?: (?:carry|carries) from nearby| nearby| (?:behind|through|beyond) (?:the |a )?(?:closed )?(?:door|wall|window))?[.!]?$/iu;
const visibleSpeaker = /^[\p{L}\p{M}][\p{L}\p{M} ’'-]* speaks, but the words are (?:muffled|indistinct)\.$/u;

const durationBands = new Set(["brief", "short", "extended"]);
const volumeBands = new Set(["hushed", "steady", "raised", "sharp"]);
const familiarityBands = new Set(["unknown", "familiar_guess", "recognized"]);
const cadenceTags = new Set(["urgent", "argumentative", "laughter", "sobbing", "measured"]);

function safeAcousticPayload(text: string, clarity: SensoryClarity): string | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return;
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); } catch { return; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
  const obj = parsed as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (clarity === "visual_only" && keys.length === 1 && obj.visualOnly === true) {
    return JSON.stringify({ visualOnly: true });
  }
  if ((clarity === "muffled" || clarity === "indistinct") &&
    durationBands.has(String(obj.durationBand)) &&
    volumeBands.has(String(obj.volumePitchBand)) &&
    familiarityBands.has(String(obj.voiceFamiliarity)) &&
    (obj.guessedActorId === undefined || typeof obj.guessedActorId === "string") &&
    (obj.cadenceTag === undefined || cadenceTags.has(String(obj.cadenceTag))) &&
    keys.every(k => ["durationBand", "volumePitchBand", "voiceFamiliarity", "guessedActorId", "cadenceTag"].includes(k))) {
    return JSON.stringify({
      durationBand: obj.durationBand,
      volumePitchBand: obj.volumePitchBand,
      voiceFamiliarity: obj.voiceFamiliarity,
      ...(obj.guessedActorId !== undefined && { guessedActorId: obj.guessedActorId }),
      ...(obj.cadenceTag !== undefined && { cadenceTag: obj.cadenceTag }),
    });
  }
}

// Separate quoted speech from visible actions. An unmarked speech payload
// has no safe words. A mixed receipt may already contain nonverbal cues.
export function redactMuffledSpeech(text: string, clarity: SensoryClarity, mixed = false) {
  if (clarity === "clear") return text;
  if (clarity === "inaudible") return "";
  const token = safeAcousticPayload(text, clarity);
  if (token !== undefined) return token;
  const marker = "…";
  const redacted = text.replace(/"[^"]*(?:"|$)|“[^”]*(?:”|$)|«[^»]*(?:»|$)|「[^」]*(?:」|$)|(?<![\p{L}\p{N}])['‘][\s\S]*?(?:['’](?![\p{L}\p{N}])|$)/gu,marker);
  if (mixed) return redacted;
  if (clarity!=="muffled" && clarity!=="indistinct") return redacted !== text ? redacted : marker;
  const lines=redacted.trim().split("\n").map(line=>{
    const cue=line.replace(/^…\s*|[:,]?\s*…$/gu,"").trim();
    return soundCue.test(cue) || visibleSpeaker.test(cue) ? line : marker;
  });
  return lines.every(line=>line===marker) ? marker : lines.join("\n");
}

const point = obj({ x: num(), y: num() });
const vocal = { whisper: 30, low_voice: 48, normal_speech: 62, raised_voice: 76, shout: 92 } as const;
const inputSchema = obj({
  source: poseSchema, listener: poseSchema,
  voice: oneOf(["whisper", "low_voice", "normal_speech", "raised_voice", "shout"]),
  portals: arr(portalPermeabilitySchema, { maxItems: 2 }), zoneHops: opt(int({ minimum: 0, maximum: 2 })),
  visibilityMeters: opt(num({ minimum: 0 })), ambientNoiseDb: opt(num({ minimum: 0 })), coneDegrees: opt(num({ minimum: 0, maximum: 360 })),
  walls: opt(arr(obj({ from: point, to: point }))),
});
export type SensoryInput = Static<typeof inputSchema>;
type XY = Static<typeof point>;
function side(a: XY, b: XY, p: XY) {
  return Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
}
function occluded(a: XY, b: XY, walls: SensoryInput["walls"]) {
  return walls?.some(({ from, to }) =>
    side(a, b, from) * side(a, b, to) < 0 && side(from, to, a) * side(from, to, b) < 0);
}
function solve(input: SensoryInput) {
  const { source: s, listener: l, portals } = input;
  const a = s.posM, b = l.posM;
  const distanceM = a && b ? Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) : undefined;
  const zone = input.zoneHops ?? (s.anchorZone === l.anchorZone ? 0 : 1);
  const distanceLoss = distanceM == null ? [0, 10, 18][zone] : 20 * Math.log10(Math.max(1, distanceM));
  const loss = portals.reduce((sum, p) => sum + p.acoustic.attenuationDb, 0);
  const attenuationDb = Math.max(0, loss - (l.posture === "ear_to_door" ? 14 : 0));
  const connected = s.realityId === l.realityId && (s.placeId === l.placeId || portals.length > 0);
  const level = vocal[input.voice] - attenuationDb - (input.ambientNoiseDb ?? 0);
  const effectiveDb = connected ? level - distanceLoss : null;
  const spread = input.coneDegrees ?? (l.facingDeg == null ? 360 : 180);
  const bearing = a && b ? Math.atan2(a.y - b.y, a.x - b.x) * 180 / Math.PI : undefined;
  const angle = bearing == null ? 0 : Math.abs(((bearing - (l.facingDeg ?? 0)) % 360 + 540) % 360 - 180);
  const lineOfSight = connected && (input.visibilityMeters == null || (distanceM ?? 0) <= input.visibilityMeters) && l.posture !== "asleep" && angle <= spread / 2 &&
    !(a && b && occluded(a, b, input.walls)) && portals.every(({ visual: v }) =>
      (v.state === "clear" || v.state === "tinted") && (v.ambientLux ?? 1) > 0 &&
      (v.lineOfSightMaxM == null || (distanceM ?? 0) <= v.lineOfSightMaxM));
  const clarity: SensoryClarity = effectiveDb != null && effectiveDb >= 38 ? "clear"
    : effectiveDb != null && effectiveDb >= 24 ? "muffled" : lineOfSight ? "visual_only" : "inaudible";
  const radius = (threshold: number) => connected && level >= threshold ? 10 ** ((level - threshold) / 20) : 0;
  return { clarity, effectiveDb, distanceM, attenuationDb, lineOfSight,
    sightlineCone: { origin: l, facingDeg: l.facingDeg, spreadDeg: spread, bearingDeg: bearing, visible: lineOfSight },
    acousticOverlay: { origin: s, clearRadiusM: radius(38), muffledRadiusM: radius(24) } };
}

export const solveSensoryEnvelope = defineSyncOp({
  name: "solveSensoryEnvelope", plane: "control-main", maxSyncCpuMs: 2, inputSchema,
  fn: (_, input) => solve(input),
});
export const solveActorSensoryEnvelope = defineSyncOp({
  name: "solveActorSensoryEnvelope", plane: "worker-actor", maxSyncCpuMs: 5, inputSchema,
  moduleUrl: import.meta.url, fn: (_, input) => solve(input),
});
