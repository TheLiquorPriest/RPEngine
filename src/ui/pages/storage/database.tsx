// PostgreSQL health and one-way import receipts for Storage and Runtime (UX §3.8.6).
// Status is independent of the file inventory. Never walk the file tree on a Runtime mount.
import { useEffect, useState } from "preact/hooks";
import { Button, Section } from "../../../frontend/components";
import type { StorageStatus } from "../../../shared/api";
import { useApp } from "../../app";
import { NoSuchRoute } from "../../client";
import { useRead } from "../../reading";
import { bytesWords, counted } from "../../words";
import { Skeleton, wallTime } from "../usage/presentation";

function health(status: StorageStatus): string {
  switch (status.status) {
    case "healthy": return status.mode === "local" ? "Healthy" : "Connected";
    case "starting": return "Starting";
    case "closed": return "Disconnected";
    case "degraded": return "Needs attention";
  }
}

export function DatabaseView(props: {
  status: StorageStatus | null;
  failed: boolean;
  bytes: number | undefined;
  sizeFailed: boolean;
  onSize?: () => void;
  onRefresh(): void;
  onBackup(): void;
}) {
  const { status, failed, bytes } = props;
  return (
    <Section id="database" title="Database">
      <div class="lre-stack" data-database-status>
        {failed ? (
          <p role="alert">Database status is unavailable. Check the connection and refresh.</p>
        ) : status === null ? <Skeleton label="Checking database health" /> : (
          <>
            <strong>{`Database: ${status.mode === "local" ? "Local" : "External"} PostgreSQL (${health(status)})`}</strong>
            {status.status === "healthy" ? null : (
              <p class="rpe-meta">{status.status === "starting" ? "Refresh in a moment to check again." : "Some data may be unavailable. Refresh after the connection recovers."}</p>
            )}
            {status.imports.length === 0 && status.status === "healthy" ? <p class="rpe-meta">No previous SQLite import recorded.</p> : null}
            {status.imports.map((row, index) => {
              const counts = (["chat", "turn", "job"] as const).flatMap(name => {
                const value = row.counts[name];
                return value === undefined ? [] : [counted(value, name)];
              });
              return (
                <div key={index} class="rpe-meta" data-import>
                  {row.status === "imported"
                    ? <>Imported from previous SQLite database · {wallTime(row.importedAt)}<br />
                      {counts.length ? counts.join(" · ") + ". " : ""}One-way import. The original database is unchanged.</>
                    : <>Import from the previous database needs attention · {wallTime(row.importedAt)}</>}
                  {row.warnings.length > 0 && <span> {counted(row.warnings.length, "import warning")} to review.</span>}
                </div>
              );
            })}
          </>
        )}
        <div class="lre-inline rpe-wrap">
          {props.onSize ? <Button size="sm" variant="ghost" onClick={props.onSize}>Show database size</Button>
            : props.sizeFailed ? <span>Database size unavailable</span>
            : bytes === undefined ? <Skeleton label="Checking database size" />
            : <span>{`Database size: ${bytesWords(bytes)}`}</span>}
          <Button size="sm" onClick={props.onBackup}>Make a backup</Button>
          <Button size="sm" variant="ghost" onClick={props.onRefresh}>Refresh status</Button>
        </div>
      </div>
    </Section>
  );
}

export function DatabasePanel(props: { inventory?: { bytes: number | undefined; failed: boolean }; onBackup(): void }) {
  const { client } = useApp();
  const [measure, setMeasure] = useState(false);
  const status = useRead(() => client.call("GET /api/v1/status/storage", {}).catch((error: unknown) => {
    // Older servers can agree on a build without having this optional status route.
    if (error instanceof NoSuchRoute) return undefined;
    throw error;
  }), [client]);
  const size = useRead(measure ? () => client.call("GET /api/v1/storage", {}, { query: { limit: 1 } }) : null, [measure, client]);
  useEffect(() => client.onReset(status.again), [client, status.again]);
  if (status.value === undefined) return null;
  return (
    <DatabaseView status={status.value} failed={status.problem !== null}
      bytes={props.inventory?.bytes ?? size.value?.database} sizeFailed={props.inventory?.failed ?? (size.problem !== null)}
      {...(!props.inventory && !measure ? { onSize: () => setMeasure(true) } : {})}
      onRefresh={() => { status.again(); if (measure) size.again(); }} onBackup={props.onBackup} />
  );
}
