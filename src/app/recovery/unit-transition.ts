// §4.6, 5.resiliency. Keep every displaced generation until the new process
// proves readiness. The journal precedes both renames and the unit change.
// The manager's independent pre-start step can unwind a dead writer.
import { forget, type Cutover } from "./cutover";
import { closeSync, fsyncSync, lstatSync, openSync, readdirSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { appCopyPlaces, BEFORE_START, checkedTree, LEGACY_START, managedStart } from "../app-copy";
import { statedHash } from "../build-statement";
import { PREVIOUS_START_HASH } from "./unit-prestart";
import { dataPaths, loadConfig } from "../config";
import { mkdirSync } from "node:fs";
import { oneFileAtATime } from "../disk";
import { withKeyAt } from "../yaml";
import { memoryRefusal } from "../service-memory";
import { deniedFile } from "./lease";
import { consentFile, recoverySnapshot, restoreRecoverySwap, type Approval } from "./enrollment";
import type { RpeService, Systemctl } from "../up";
import { mustRun } from "../up";
import { fragment, generated, owns, publish, publishOwned, type Receipt, requireFact, safePath, unchanged, verifyRuntime, type Fragment, type Loaded } from "./unit";

export interface Tree { hash: string; build: string }
export interface Transition {
  kind: "install" | "update" | "migration";
  phase: "prepared" | "testing" | "restoring" | "returning" | "confirmed";
  service: RpeService;
  bun: string;
  text: string;
  previous: Fragment | null;
  limits: Record<string, string>;
  cutover?: Cutover;
  inactive?: { generation: string; result: string; invocation: string; source: string; pre: string; marker: string };
  candidateLimits?: Record<string, string>;
  target?: string;
  publishing?: string;
  written?: Fragment;
  restored?: Fragment;
  pre: string | null;
  candidatePreHash?: string;
  source: string | null;
  nextSource: string;
  fallback: string | null;
  original: Tree | null;
  originalStamp: string | null;
  candidateStamp: string;
  candidate: Tree;
  replace: boolean;
  keep: number;
  memory?: { before: string; next: string; source?: string | null; effect?: Receipt };
  approval?: Approval;
  consent?: string | null;
  failedStarts?: number;
  damaged?: boolean;
  running: boolean;
  wait: number;
  invocation: string;
  boot?: string;
  pid?: number;
  copies: { index: number; stamp: string }[];
}

export const journal = (data: string) => join(appCopyPlaces(data).root, "transition.json");
const prior = (data: string) => join(appCopyPlaces(data).root, "previous-good");
function stamp(file: string) {
  const s = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!s) return null;
  requireFact(s.isDirectory());
  return s.dev + "/" + s.ino;
}

function sync(dir: string) {
  const fd = openSync(dir, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function save(data: string, t: Transition, first = false) {
  const file = journal(data);
  publish(file, first ? null : fragment(file), JSON.stringify(t), 0o600);
  sync(dirname(file));
}

export function checkpoint(data: string, t: Transition, cutover: Cutover) {
  const pending = transition(data);
  requireFact(t.kind === "migration" && pending?.kind === "migration" && pending.phase === t.phase &&
    pending.candidateStamp === t.candidateStamp && pending.service.file === t.service.file);
  // A completed import can itself carry global settings. Freeze the source
  // for the separate, reversible switch only after that import.
  if (t.memory && t.memory.source === undefined && cutover.snapshot)
    t.memory.source = fragment(dataPaths(data).globalConfig)?.stamp ?? null;
  if (t.memory && cutover.snapshot?.settings?.stamp && !t.memory.effect)
    t.memory.source = cutover.snapshot.settings.stamp;
  t.cutover = cutover;
  save(data, t);
}

export function transition(data: string): Transition | null {
  const entry = fragment(journal(data));
  if (!entry) return null;
  const t: Transition = JSON.parse(entry.text);
  requireFact(t.bun.startsWith("/") && ["update", "install", "migration"].includes(t.kind) &&
    ["prepared", "testing", "restoring", "returning", "confirmed"].includes(t.phase) && Number.isSafeInteger(t.keep) && t.keep > 0 &&
    t.copies.every(copy => Number.isSafeInteger(copy.index) && copy.index > 0));
  generated(t.text, t.service, data, t.bun);
  if (t.memory) requireFact(!memoryRefusal(t.memory.before) && !memoryRefusal(t.memory.next) &&
    t.text.includes("\nMemoryMax=" + t.memory.next + "\n"));
  if (t.previous) generated(t.previous.text, t.service, data, t.bun);
  requireFact(t.pre === null || t.pre === LEGACY_START || managedStart(t.pre));
  if (t.publishing && !t.written) {
    const current = fragment(t.service.file);
    if (current?.text === t.text && current.stamp.startsWith(t.publishing + "/")) t.written = current;
  }
  return t;
}

export async function prepare(data: string, facts: Omit<Transition, "phase" | "copies" | "originalStamp" | "candidateStamp" | "pre" | "candidatePreHash" | "source" | "fallback">) {
  const p = appCopyPlaces(data);
  const copies = readdirSync(p.root).flatMap(name => {
    const item = /^known-good(?:-([1-9]\d*))?$/.exec(name);
    return item ? [{ index: Number(item[1] ?? 1), stamp: stamp(join(p.root, name))! }] : [];
  }).sort((a, b) => b.index - a.index);
  requireFact(!stamp(prior(data)) && !fragment(p.swapped) && !transition(data));
  const candidateStamp = stamp(facts.replace ? p.next : p.current);
  requireFact(candidateStamp);
  const t: Transition = { ...facts, phase: "prepared", copies, originalStamp: stamp(p.current), candidateStamp,
    source: fragment(p.source)?.text ?? null, pre: fragment(p.beforeStart)?.text ?? null, candidatePreHash: statedHash(BEFORE_START),
    fallback: fragment(p.fellBack)?.text ?? null };
  requireFact(t.pre === null || managedStart(t.pre) || t.pre === LEGACY_START);
  if (t.original) await checkedTree(p.current, t.original.hash);
  else requireFact(!stamp(p.current));
  if (t.replace) await checkedTree(p.next, t.candidate.hash);
  if (stamp(p.knownGood)) await checkedTree(p.knownGood);
  requireFact(!t.previous || t.pre);
  requireFact(!t.source || JSON.parse(t.source).file === JSON.parse(t.nextSource).file);
  unchanged(t.service.file, t.previous);
  if (t.memory && !t.cutover) t.memory.source = fragment(dataPaths(data).globalConfig)?.stamp ?? null;
  save(data, t, true);
  return t;
}

function metadata(file: string, before: string | null, after: string | null) {
  const current = fragment(file);
  if ((current?.text ?? null) === after) return;
  requireFact((current?.text ?? null) === before);
  if (after === null) unlinkSync(file);
  else publish(file, current, after, 0o600);
}

export async function swapTrees(data: string, from: string, to: string, keep: number, hash: string) {
  const p = appCopyPlaces(data);
  const t = transition(data);
  requireFact(t?.phase === "prepared" && (t.original?.build ?? "") === from && t.candidate.build === to &&
    t.candidate.hash === hash && Number.isSafeInteger(keep) && keep >= 1);
  t.keep = keep;
  save(data, t);
  // Install the recovery step before displacing a .13 tree. A power loss
  // between the renames must not leave the legacy step handling this journal.
  metadata(p.beforeStart, t.pre, BEFORE_START);
  sync(p.root);
  if (t.replace) {
    await checkedTree(p.next, hash);
    if (t.original) await checkedTree(p.current, t.original.hash);
    requireFact(stamp(p.current) === t.originalStamp && stamp(p.next) === t.candidateStamp);
    if (t.original && stamp(p.knownGood)) {
      requireFact(stamp(p.knownGood) === t.copies.find(copy => copy.index === 1)?.stamp && !stamp(prior(data)));
      renameSync(p.knownGood, prior(data));
    }
    if (t.original) renameSync(p.current, p.knownGood);
    renameSync(p.next, p.current);
  }
  metadata(p.source, t.source, t.nextSource);
  metadata(p.fellBack, t.fallback, null);
  metadata(p.swapped, null, JSON.stringify({ from, to, starts: 0, at: Date.now() }));
  sync(p.root);
}

export async function applyUnit(data: string, ctl: Systemctl, t: Transition) {
  const p = appCopyPlaces(data);
  requireFact(fragment(p.beforeStart)?.text === BEFORE_START);
  const file = t.service.file;
  safePath(dirname(file), process.getuid?.() ?? -1, true);
  unchanged(file, t.previous);
  if (t.previous?.text !== t.text) {
    t.written = publish(file, t.previous, t.text, t.previous?.mode, identity => {
      t.publishing = identity;
      save(data, t);
    });
    sync(dirname(file));
    save(data, t);
    await mustRun(ctl, ["daemon-reload"]);
  }
  if (!t.previous) {
    const get = await verifyRuntime(ctl, t.service, t.text, data, t.bun, false);
    requireFact(get("ActiveState") === "inactive" && !get("DropInPaths") && ["", "0"].includes(get("Job")));
    unchanged(file, t.written!);
    await mustRun(ctl, ["enable", t.service.unit]);
  }
  return verifyRuntime(ctl, t.service, t.text, data, t.bun);
}

export async function testing(data: string, candidateLimits: Record<string, string>, target: string, loaded?: Loaded) {
  const t = transition(data);
  requireFact(t?.phase === "prepared");
  requireFact(stamp(appCopyPlaces(data).current) === t.candidateStamp);
  await checkedTree(appCopyPlaces(data).current, t.candidate.hash);
  unchanged(t.service.file, t.written ?? t.previous);
  requireFact(fragment(appCopyPlaces(data).source)?.text === t.nextSource);
  if (t.cutover && loaded && loaded("ActiveState") === "inactive" && loaded("SubState") === "dead" && loaded("MainPID") === "0") {
    const p = appCopyPlaces(data);
    const generation = loaded("InactiveEnterTimestampMonotonic");
    requireFact(/^\d+$/.test(generation));
    t.inactive = { generation, result: loaded("Result"), invocation: loaded("InvocationID"), source: fragment(p.source)!.stamp,
      pre: fragment(p.beforeStart)!.stamp, marker: fragment(p.swapped)!.stamp };
  }
  t.candidateLimits = candidateLimits;
  t.target = target;
  t.phase = "testing";
  save(data, t);
  return t;
}

// Testing was published but the switch never delegated a start. Require
// the same untouched instance and counter, including on a second inspection.
export async function neverLaunched(data: string, t: Transition, get: Loaded) {
  const p = appCopyPlaces(data);
  const was = t.inactive;
  const cut = t.cutover;
  requireFact(was && cut && !cut.launch && !cut.candidate && !cut.qualified &&
    get("ActiveState") === "inactive" && get("SubState") === "dead" && get("MainPID") === "0" &&
    ["", "0"].includes(get("Job")) && get("InvocationID") === was.invocation &&
    get("InactiveEnterTimestampMonotonic") === was.generation && get("UnitFileState") === "enabled" && get("Result") === was.result);
  await checkedTree(p.current, t.candidate.hash);
  const file = fragment(p.swapped);
  const marker = JSON.parse(file?.text ?? "null");
  requireFact(stamp(p.current) === t.candidateStamp && fragment(p.source)?.stamp === was.source &&
    fragment(p.beforeStart)?.stamp === was.pre && file?.stamp === was.marker &&
    marker?.starts === 0 && marker.to === t.candidate.build && marker.from === (t.original?.build ?? ""));
  unchanged(t.service.file, t.written ?? t.previous);
}

// The only global setting the installer publishes is the requested memory
// cap. Preserve all unrelated lines and refuse to undo a subsequent edit.
export async function settleMemory(data: string, t: Transition, commit: boolean) {
  const cap = t.memory;
  if (!cap || !commit && !cap.effect) return;
  const paths = dataPaths(data);
  const file = paths.globalConfig;
  await oneFileAtATime(file, async () => {
    const prior = fragment(file);
    const current = (await loadConfig(paths, process.env)).service.memory;
    if (!commit && !owns(prior, cap.effect)) {
      // Either the rename never happened or a later writer owns the file.
      requireFact(current === cap.before);
      return;
    }
    if (commit && cap.effect) {
      requireFact(owns(prior, cap.effect) && current === cap.next);
      return;
    }
    if (commit) requireFact((prior?.stamp ?? null) === cap.source);
    requireFact(current === (commit ? cap.before : cap.next));
    const wanted = commit ? cap.next : cap.before;
    const text = withKeyAt(prior?.text ?? "", ["service", "memory"], wanted, file);
    mkdirSync(paths.files, { recursive: true });
    if (commit) publishOwned(file, prior, text, effect => {
      cap.effect = effect;
      if (t.cutover?.snapshot?.converted) t.cutover.snapshot.cap = effect;
      save(data, t);
    });
    else publish(file, prior, text, 0o600);
    requireFact((await loadConfig(paths, process.env)).service.memory === wanted);
  });
}

export async function restore(data: string, ctl: Systemctl, t: Transition) {
  const p = appCopyPlaces(data);
  requireFact(t.phase !== "confirmed");
  t.phase = "restoring";
  save(data, t);
  const file = t.service.file;
  const restoreUnit = () => {
    const current = fragment(file);
    if (current?.text === t.previous?.text) {
      unchanged(file, t.restored ?? t.previous);
      return;
    }
    requireFact(current?.text === t.text && t.written);
    unchanged(file, t.written);
    if (t.previous) {
      t.restored = publish(file, current, t.previous.text, t.previous.mode);
      save(data, t);
    } else {
      // A fresh install has no earlier unit. Remove only after the caller
      // has verified it stopped and disabled or never loaded.
      unlinkSync(file);
    }
    sync(dirname(file));
  };
  if (t.replace) {
    if (stamp(p.current) && !stamp(p.next)) {
      // Even a damaged candidate can be moved back to staging, but
      // never move another directory substituted in its place.
      requireFact(stamp(p.current) === t.candidateStamp);
      renameSync(p.current, p.next);
    }
    if (t.original && !stamp(p.current)) {
      requireFact(stamp(p.knownGood) === t.originalStamp);
      await checkedTree(p.knownGood, t.original.hash);
      renameSync(p.knownGood, p.current);
    }
    if (stamp(prior(data))) {
      requireFact(!stamp(p.knownGood) && stamp(prior(data)) === t.copies.find(copy => copy.index === 1)?.stamp);
      renameSync(prior(data), p.knownGood);
    }
  }
  requireFact(stamp(p.current) === t.originalStamp);
  if (t.original) await checkedTree(p.current, t.original.hash);
  metadata(p.source, t.nextSource, t.source);
  metadata(p.fellBack, null, t.fallback);
  const marker = fragment(p.swapped);
  if (marker) {
    const record = JSON.parse(marker.text);
    requireFact(record.to === t.candidate.build && record.from === (t.original?.build ?? ""));
    unlinkSync(p.swapped);
  }
  restoreUnit();
  const script = fragment(p.beforeStart)?.text ?? null;
  if (script !== t.pre) {
    requireFact(candidateStart(t, script));
    metadata(p.beforeStart, script, t.pre);
  }
  sync(p.root);
  if (t.written) await mustRun(ctl, ["daemon-reload"]);
  if (t.previous) await verifyRuntime(ctl, t.service, t.previous.text, data, t.bun);
  unchanged(file, t.restored ?? t.previous);
  await settleMemory(data, t, false);
  if (t.original && t.previous && t.approval) await restoreRecoverySwap(data, t.original.hash, t.previous.text, t.approval);
}

export async function verifyRestored(data: string, t: Transition) {
  const p = appCopyPlaces(data);
  requireFact(t.phase === "returning" && t.original && t.previous && stamp(p.current) === t.originalStamp &&
    !fragment(p.swapped) && (fragment(p.source)?.text ?? null) === t.source && fragment(p.beforeStart)?.text === t.pre);
  unchanged(t.service.file, t.restored ?? t.previous);
  await checkedTree(p.current, t.original.hash);
  await settleMemory(data, t, false);
  if (t.approval) await restoreRecoverySwap(data, t.original.hash, t.previous.text, t.approval,
    t.damaged || t.failedStarts ? t.candidate.build : undefined);
}

export function returning(data: string, t: Transition) {
  requireFact(t.phase === "restoring" && t.running && t.previous);
  t.phase = "returning";
  save(data, t);
}

export function finish(data: string) {
  forget(data, transition(data)?.cutover);
  unlinkSync(journal(data));
  sync(appCopyPlaces(data).root);
}

export function installationStamps(data: string) {
  const paths = dataPaths(data);
  const p = appCopyPlaces(data);
  return { config: fragment(paths.config)!.stamp, settings: fragment(paths.globalConfig)?.stamp ?? null,
    source: fragment(p.source)!.stamp, pre: fragment(p.beforeStart)!.stamp };
}

// Only the previous updater wrote a journal without a candidate script hash.
function candidateStart(t: Transition, script: string | null | undefined) {
  const hash = t.candidatePreHash === undefined ? PREVIOUS_START_HASH : t.candidatePreHash;
  return script && managedStart(script) && statedHash(script) === hash;
}

export async function verifyCandidate(data: string, t: Transition) {
  const p = appCopyPlaces(data);
  requireFact(t.phase === "testing" || t.phase === "confirmed");
  requireFact(stamp(p.current) === t.candidateStamp);
  await checkedTree(p.current, t.candidate.hash);
  if (t.replace && t.original) {
    requireFact(stamp(p.knownGood) === t.originalStamp);
    await checkedTree(p.knownGood, t.original.hash);
  }
  unchanged(t.service.file, t.written ?? t.previous);
  requireFact(fragment(p.source)?.text === t.nextSource && candidateStart(t, fragment(p.beforeStart)?.text));
  if (t.cutover) {
    requireFact(!t.approval || !fragment(deniedFile(data)));
    requireFact((fragment(consentFile(data))?.stamp ?? null) === t.consent);
    const marker = fragment(p.swapped);
    requireFact(t.cutover.launch?.marker && (marker ? marker.stamp === t.cutover.launch.marker : t.cutover.admission?.open));
  }
  if (t.approval || t.cutover) {
    requireFact(t.target);
    const state = await recoverySnapshot(data, t.service, t.text, t.candidate, t.target);
    requireFact(t.cutover ? state?.generation === t.approval?.generation : !state || state.generation === t.approval?.generation);
  }
}

export async function commitReturn(data: string, t: Transition, verify?: () => Promise<void>, admission?: () => Promise<void>) {
  const p = appCopyPlaces(data);
  await verifyCandidate(data, t);
  if (t.phase !== "confirmed") {
    await settleMemory(data, t, true);
    const committed = t.cutover ? installationStamps(data) : undefined;
    await verify?.();
    if (t.memory) requireFact(owns(fragment(dataPaths(data).globalConfig), t.memory.effect));
    unchanged(t.service.file, t.written ?? t.previous);
    if (t.cutover) {
      const cut = t.cutover;
      requireFact(cut.launch && cut.candidate && JSON.stringify(transition(data)) === JSON.stringify(t));
      requireFact(JSON.stringify(committed) === JSON.stringify(installationStamps(data)));
      const next = { ...cut, committed, admission: { owner: cut.launch.owner, lease: cut.launch.lease, open: false } };
      save(data, { ...t, phase: "confirmed", cutover: next });
      Object.assign(cut, next);
    } else save(data, { ...t, phase: "confirmed" });
    t.phase = "confirmed";
  }
  if (t.cutover) {
    requireFact(admission);
    await admission();
    await verifyCandidate(data, t);
    requireFact(t.cutover.admission && JSON.stringify(transition(data)) === JSON.stringify(t));
    if (!t.cutover.admission.open) {
      t.cutover.admission.open = true;
      checkpoint(data, t, t.cutover);
    }
  }
  if (t.replace && t.original) {
    // Descending and idempotent. A later attempt sees each moved inode at
    // its destination and never shifts a newer generation a second time.
    for (const { index, stamp: expected } of t.copies) {
      const from = index === 1 ? prior(data) : p.knownGood + "-" + index;
      const to = p.knownGood + "-" + (index + 1);
      if (stamp(from) !== expected) {
        requireFact(index >= t.keep || stamp(to) === expected);
        continue;
      }
      if (index >= t.keep) rmSync(from, { recursive: true });
      else {
        requireFact(!stamp(to));
        renameSync(from, to);
      }
    }
  }
  rmSync(p.swapped, { force: true });
  finish(data);
}
