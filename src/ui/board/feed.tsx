// Live §5.4. The session and merged lists share paging and focus. Never
// intercept keys in the surrounding shell, a dialog or a detail control.
import type { ColumnProps } from "./column";
import { useFollow } from "./follow";
import { Row } from "./row";
import { words } from "./feed-words";

export function Feed(props: ColumnProps) {
  const { data, id, title, rows, active, lines, inspect } = props;
  const count = rows.length;
  const view = useFollow(props);
  const { start, end, visible, following, unread, go } = view;
  const gap = data.board.gaps[0];
  const problem = data.problem || (gap && words.gap + " · " + gap.reason);
  function key(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey ||
      (e.shiftKey && e.key !== "G") || !(e.target instanceof Element)) return;
    const button = e.target.closest<HTMLButtonElement>("button[data-board-row]");
    if (!button || button.ownerDocument.defaultView?.getSelection?.()?.toString()) return;
    const root = button.getRootNode?.();
    const scope = root instanceof Element || (typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot)
      ? root : button.ownerDocument;
    if (scope.querySelector("dialog[open]") || scope.querySelector('[aria-modal="true"]')
      || scope.querySelector(".rpe-command-panel") || button.closest("[inert]")) return;
    const at = rows.findIndex(r => r.id === button.getAttribute("data-board-row"));
    switch (e.key) {
      case "j": case "ArrowDown": go(at + 1); break;
      case "k": case "ArrowUp": go(at - 1); break;
      case "Home": case "g": go(0); break;
      case "End": case "G": go(count - 1, true); break;
      case "f": if (!active) return; view.follow(); break;
      case "o": case "Enter": button.click(); break;
      case "Escape": {
        const open = view.list.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
        if (!open) return;
        open.click();
        open.focus();
        break;
      }
      default: return;
    }
    e.preventDefault();
  }

  return <section class="rpe-feed" style={{ "--rf-lines": lines + "lh" }} data-board-list={id} aria-label={title}>
    <div class="rf-bar">
      <strong>{title}</strong>
      <span class="rf-dim">{count ? (start + 1) + "–" + end + " / " + count : null}</span>
      <span role="status">{data.loading ? words.loading : data.stale ? words.stale
        : unread ? unread + " " + words.fresh : !count && !problem ? words.empty : null}</span>
      {active && <button type="button" data-board-follow="" aria-pressed={following}
        onClick={view.follow}>{following ? words.freeze : unread ? words.back : words.follow}</button>}
      {problem && <span class="rf-error" role="alert">{problem}</span>}
      {(problem || data.stale) && <button type="button" disabled={data.loading} onClick={() => data.refresh()}>{words.refresh}</button>}
    </div>
    <div class="rf-scroll" ref={view.list} onScroll={view.scroll} onKeyDown={key}
      role="region" tabIndex={0} aria-label={title + " · " + words.view} aria-busy={data.loading}>
      <div ref={view.body} role="list">
        <div aria-hidden="true" style={{ height: view.above }}/>
        {visible.map((item, i) => <div role="listitem" key={item.id} aria-setsize={count} aria-posinset={start + i + 1}>
          <Row item={item} data={data} lines={lines} current={view.cursor === item.id} inspect={inspect}
            open={item.id === view.open} toggle={() => view.toggle(item.id)} focus={() => view.focus(item.id)}/>
        </div>)}
        <div aria-hidden="true" style={{ height: view.below }}/>
      </div>
    </div>
    <div class="rf-actions">
      <button type="button" data-board-first="" disabled={!count} onClick={() => go(0)}>{words.first}</button>
      <button type="button" data-board-earlier="" disabled={!start} onClick={() => view.page(-1)}>{words.earlier}</button>
      <button type="button" data-board-newer="" disabled={end >= count} onClick={() => view.page(1)}>{words.newer}</button>
      <button type="button" data-board-last="" disabled={!count} onClick={() => go(count - 1, true)}>{words.latest}</button>
      {data.more && <button type="button" disabled={data.loading || data.stale} onClick={() => data.next()}>{words.more}</button>}
    </div>
  </section>;
}
