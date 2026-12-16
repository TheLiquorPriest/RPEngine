import type { BuildsStatus } from "../../../shared/api";
import { compareVersions, decodeHeader, type NamedBuild, sameIdentity } from "../../../shared/build-identity";
import { isRecord } from "../../../shared/json";
import { buildWords as words } from "./build-words";

declare const __RPE_PAGES__: string;

type Header = ReturnType<typeof decodeHeader>;
export type Selection = Extract<Header, { state: "verified" }> & { key: string };
type Slot = Selection | Exclude<Header, { state: "verified" }>;

export function pageHeader(build?: string): Header {
  if (typeof __RPE_PAGES__ === "undefined") return { state: "unknown", id: build ?? null };
  const id = build ?? process.env.LRE_BUILD_ID ?? "dev";
  try {
    return decodeHeader(JSON.parse(__RPE_PAGES__), id);
  } catch {
    return { state: "unverified", id };
  }
}

function slot(value: unknown, id: string | null): Slot {
  if (id === null || value === undefined) return { state: "unknown", id };
  if (isRecord(value)) {
    if (value.state === "unknown" && value.id === id) return { state: "unknown", id };
    const header = decodeHeader(value, id);
    if (header.state === "verified" && typeof value.key === "string" && /^[a-f0-9]{64}$/.test(value.key)) {
      return { ...header, key: value.key };
    }
  }
  return { state: "unverified", id };
}

export function serverHeader(builds: BuildsStatus) {
  return slot(builds.identities?.running, builds.running);
}

export function slots(builds: BuildsStatus) {
  const ids = builds.identities;
  const running = serverHeader(builds);
  const disk = slot(ids?.disk, builds.disk);
  const extension = slot(ids?.extension, builds.extension);
  const ready = builds.broken === null && builds.update?.build === builds.disk &&
    builds.update.stages.some(s => s.stage === "restart" && s.state === "going");
  const candidate = slot(ids?.waiting, ready ? builds.disk : null);
  const waiting = candidate.state === "verified" && !sameIdentity(candidate, disk)
    ? slot(null, candidate.id) : candidate;
  return { running, disk, extension, waiting };
}

export function pagesDiffer(pages: Header, server: Header): boolean {
  return sameIdentity(pages, server) === false || (pages.id !== null && server.id !== null && pages.id !== server.id);
}

function Product(props: { name: string; value: NamedBuild }) {
  const v = props.value;
  return (
    <div>
      <div class="rpe-meta">{props.name} · {v.version} · {v.type}</div>
      <strong>{words.release} {v.release} · {words.build} {v.build}</strong>
      <div>{words.series} {v.series}</div>
      <div class="rpe-meta">{words.commit} <code>{v.commit}</code></div>
    </div>
  );
}

export function Identity(props: { title: string; header: Header; matches?: string }) {
  const { header } = props;
  if (header.id === null) return null;
  return (
    <div class="rpe-identity" data-identity={header.state}>
      <div class="rpe-meta">{props.title} · <code>{header.id}</code></div>
      {header.state !== "verified" ? words[header.state] : props.matches ?? (
        <>
          <Product name={words.engine} value={header.identity} />
          <div class="rpe-pair">
            <Product name={words.harness} value={header.identity.harness} />
            <a href={`https://github.com/TheLiquorPriest/RPHarness/blob/${header.identity.harness.tag}/CHANGELOG.md`} target="_blank" rel="noopener noreferrer">
              {words.history} · {header.identity.harness.tag}
            </a>
          </div>
        </>
      )}
    </div>
  );
}

export function Waiting(props: { waiting: Slot; running: Slot }) {
  const { waiting, running } = props;
  if (waiting.id === null) return null;
  const order = waiting.state === "verified" && running.state === "verified" ? compareVersions(waiting.identity, running.identity) : null;
  return (
    <div class="lre-stack" data-waiting>
      <Identity title={words.waiting} header={waiting} />
      {order === 1 ? null : <p class="rpe-line" role="status">
        {order === -1 ? words.rollback : order === 0 ? (sameIdentity(waiting, running) ? words.same : words.different) : words.unknownOrder}
      </p>}
    </div>
  );
}
