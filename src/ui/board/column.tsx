// Live §5.4. Layouts assign each visible list a share of the board row budget.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ControlSource } from "./command-source";
import type { BoardItem, BoardProps } from "./model";
import { Feed } from "./feed";

export interface ColumnProps {
  data: BoardProps;
  id: string;
  title: string;
  rows: readonly BoardItem[];
  active: boolean;
  limit: number;
  lines: number;
  /** useReaderBoard's grant lifetime, independent of the replaceable detail cache. */
  reader?: Pick<ControlSource, "signal" | "id">;
  selected?: string;
  pick(id: string): void;
  inspect(row: BoardItem): void;
}

export function Column(props: ColumnProps) {
  const { reader, data, selected } = props;
  const signal = reader?.signal;
  const [, redraw] = useState(0);
  useLayoutEffect(() => {
    if (!signal) return;
    const retire = () => redraw(n => n + 1);
    signal.addEventListener("abort", retire);
    return () => signal.removeEventListener("abort", retire);
  }, [signal]);
  // Without a verified lifetime, only the same Whole may reuse positions.
  // A layout can still be holding the old selection during a reader switch.
  const owner = signal ?? data.whole;
  const identity = reader?.id;
  const scope = useRef<{ owner: typeof owner; identity?: string; version: number; selected?: string; ignored?: string }>(
    { owner, identity, version: 0, selected });
  const prior = scope.current;
  if (prior.owner !== owner || prior.identity !== identity) {
    scope.current = { owner, identity, version: prior.version + 1, selected, ignored: prior.selected };
  }
  const current = scope.current;
  current.selected = selected;
  if (selected !== current.ignored) current.ignored = undefined;
  if (signal?.aborted) return null;
  return <Feed key={current.version + ":" + props.id} {...props} selected={current.ignored ? undefined : selected}/>;
}
