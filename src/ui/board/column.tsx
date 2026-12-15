// Live §5.4. Layouts assign each visible list a share of the board row budget.
import { useRef } from "preact/hooks";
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
  selected?: string;
  pick(id: string): void;
  inspect(row: BoardItem): void;
}

export function Column(props: ColumnProps) {
  // Replace even a currently open field synchronously on reader replacement.
  const reader = useRef({ owner: props.data.whole, version: 0 });
  if (reader.current.owner !== props.data.whole) reader.current = { owner: props.data.whole, version: reader.current.version + 1 };
  return <Feed key={reader.current.version + ":" + props.id} {...props}/>;
}
