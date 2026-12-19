// The earlier versions of the files on the Files page: each save of a file of his keeps the text it replaces, so a file that was deleted is
// listed here by the name it had, with its versions; a version is read, and a deleted file is brought back as it was at one of them. A file
// that is there has its versions beside its own text when it is open.

import { Badge, Banner, Button, Pre } from "../../../frontend/components";
import { bytesWords, counted } from "../../words";
import { wallTime as when } from "../usage/presentation";
import type { VersionedShown } from "./model";

export interface VersionedActions {
  onReadVersioned(): void;
  onOpenVersions(path: string | null): void;
  onReadVersion(at: number): void;
  onRestoreVersion(at: number): void;
  onOpen(path: string): void;
}

/** The files with earlier versions kept, a deleted file's among them, each opening its list of versions. */
export function VersionedSection(props: VersionedActions & { versioned: VersionedShown | null; busy: boolean }) {
  const { versioned } = props;
  const open = versioned?.open ?? null;
  return (
    <div class="lre-stack" data-versioned>
      {versioned === null || (versioned.files === null && versioned.problem === null) ? <p class="lre-muted rpe-line">Reading the files with earlier versions…</p> : null}
      {versioned?.problem == null ? null : (
        <Banner tone="neg" icon="alert" title="The earlier versions could not be read">
          <span>{versioned.problem}</span>
        </Banner>
      )}
      {versioned?.files == null ? null : versioned.files.length === 0 ? (
        <p class="rpe-meta">No earlier version is kept yet: each save of a file of yours keeps the text it replaces.</p>
      ) : (
        <ul class="rpe-plain lre-stack">
          {versioned.files.map((file) => (
            <li key={file.path} class="rpe-entry lre-spread" data-versioned-file={file.path} data-gone={file.gone ? "yes" : "no"}>
              <span class="lre-stack">
                <span class="lre-inline rpe-wrap">
                  <code class="lre-id">{file.path}</code>
                  {file.gone ? <Badge tone="warn">deleted</Badge> : null}
                </span>
                <span class="rpe-meta">{`${counted(file.versions, "earlier version")}, the newest kept ${when(file.last)}`}</span>
              </span>
              <span class="lre-inline rpe-wrap">
                <Button size="sm" current={open?.path === file.path} onClick={() => props.onOpenVersions(open?.path === file.path ? null : file.path)}>
                  Versions
                </Button>
                {file.gone ? null : (
                  <Button size="sm" variant="ghost" onClick={() => props.onOpen(file.path)}>
                    Open it
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {open === null ? null : (
        <div class="lre-stack rpe-open" data-versions-of={open.path}>
          <span class="rpe-caption">{`Versions of ${open.path}`}</span>
          {open.problem === null ? null : (
            <Banner tone="neg" icon="alert" title="It could not be read">
              <span>{open.problem}</span>
            </Banner>
          )}
          {open.list === null ? (
            open.problem === null ? <p class="lre-muted rpe-line">Reading them…</p> : null
          ) : (
            <ul class="rpe-plain lre-stack">
              {open.list.map((version) => (
                <li key={version.at} class="rpe-entry lre-spread" data-version={version.at}>
                  <span class="rpe-line">
                    {when(version.at)} <span class="rpe-meta">· {bytesWords(version.bytes)}</span>
                  </span>
                  <span class="lre-inline rpe-wrap">
                    <Button size="sm" variant="ghost" onClick={() => props.onReadVersion(version.at)}>
                      Read
                    </Button>
                    {open.gone ? (
                      <Button size="sm" busy={props.busy} onClick={() => props.onRestoreVersion(version.at)}>
                        Bring it back as it was
                      </Button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {open.read === null ? null : <Pre text={open.read.text} />}
        </div>
      )}
      <Button size="sm" variant="ghost" onClick={props.onReadVersioned}>
        Read the list again
      </Button>
    </div>
  );
}
