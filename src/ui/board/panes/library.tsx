// §5.5. The page supplies its authorized selection and invalidation stamp.
// There is no follow, URL owner, ambient active chat or privilege here.
import { libraryWords as words } from "./library-words";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../icons";
import { ArtifactPanel } from "./artifact";
import { windowPanes } from "./fold";
import { Rows } from "./library-read";
import { type LibraryProps, pathKey, type Reader } from "./library-routes";
import { useCommand } from "./library-write";
import { ReplyPanel } from "./reply";
import { WindowPanel } from "./window";

export type { LibraryCall, LibraryProps } from "./library-routes";

type Pane = NonNullable<LibraryProps["pane"]>;
const labels: Record<Pane, string> = { artifacts: words.artifacts, window: words.window, reply: words.reply };
const panes: Pane[] = ["artifacts", "window", "reply"];

export function Library(props: LibraryProps) {
  const { access, location, run } = props;
  const [hidden, hide] = useState(() => document.visibilityState === "hidden");
  useLayoutEffect(() => {
    function visibility() { hide(document.visibilityState === "hidden"); }
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, []);
  if (hidden) return null;
  if (!access || !location) return <p class="rpe-library" role="status">{words.denied}</p>;
  const key = JSON.stringify([access, pathKey(location), location.session, location.generation, location.chat, run?.run, run?.scope?.user]);
  return <Inspector key={key} {...props} location={location} />;
}

function Inspector(props: LibraryProps & Pick<Reader, "location">) {
  const [pane, show] = useState(props.pane ?? "artifacts");
  const [pin, set] = useState(props.selection);
  const [full, expand] = useState(false);
  const [status, refuse] = useState<number>();
  const [serial, reload] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const blocked = status === 401 || status === 403;
  const reader: Reader = { ...props, stale: props.stale || blocked, refuse(code) {
    if ([401, 403, 404, 409, 410].includes(code)) refuse(code);
  } };
  const refresh = () => { reload(s => s + 1); refuse(undefined); };
  const { send, notice } = useCommand(reader, refresh);
  useLayoutEffect(() => show(props.pane ?? "artifacts"), [props.pane]);
  useLayoutEffect(() => set(props.selection), [props.selection?.name, props.selection?.revision]);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el || !full) return;
    // Same subtree and scroll container in the sidecar and the top layer.
    if (el.showModal) {
      el.close();
      el.showModal();
    }
    button.current?.focus();
    return () => {
      if (el.close) {
        el.close();
        el.open = true;
      }
      button.current?.focus();
    };
  }, [full]);
  function select(name: string, revision?: string) {
    set({ name, revision });
    show("window");
    props.onWindow?.(name, revision);
  }
  const view = windowPanes(reader);
  const name = pin?.name ?? view.names[0];
  const stamp = props.frozen ? undefined : props.invalidation;
  return <dialog ref={dialog} open class="rpe-library" aria-label={words.shared} aria-modal={full}
    data-layout={props.layout} data-full={String(full)} onKeyDown={e => {
      if (full && e.key === "Escape" && !e.isComposing && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        expand(false);
      }
    }} onCancel={e => { e.preventDefault(); expand(false); }}>
    <div class="lib-bar">
      <nav aria-label={words.views} class="lib-actions">
        {panes.map(key => <button key={key} aria-pressed={pane === key} onClick={() => {
          if (!blocked && pane !== key) refuse(undefined);
          show(key);
        }}>{labels[key]}</button>)}
        <button ref={button} aria-pressed={full} onClick={() => expand(!full)}>
          <Icon name={full ? "shrink" : "expand"} />{full ? words.restore : words.expand}
        </button>
      </nav>
    </div>
    <div class="lib-body" role="region" aria-label={labels[pane]} tabIndex={0}>
      {props.stale ? <p role="status">{words.stale}</p> :
        blocked ? <p role="alert">{words.refused}</p> : <>
          {!status && notice}
          {status ? <div role="status">
            {status === 409 ? words.changedSelection : words.missing}
            <button onClick={refresh}>{words.retry}</button>
            {pane === "window" && !props.frozen && <button onClick={() => { set(undefined); refresh(); }}>{words.latest}</button>}
          </div> : <>
            {props.frozen && <span class="rpe-meta">{words.frozen}</span>}
            {pane === "window" ? <>
              <div class="lib-actions">
                <Rows items={view.names}>{n => <button key={n} aria-pressed={n === name}
                  disabled={props.frozen} onClick={() => select(n)}>{n}</button>}</Rows>
              </div>
              {name ? <WindowPanel key={JSON.stringify([name, serial])}
                {...{ reader, name, select }} revision={pin?.revision} panes={view} /> : <p>{words.noVisibleWindows}</p>}
            </> : pane === "reply" ? <ReplyPanel reader={reader} panes={view} draft={() => select("reply")} /> :
              <ArtifactPanel key={serial} reader={{ ...reader, invalidation: stamp }} send={send} />}
          </>}
        </>}
    </div>
  </dialog>;
}
