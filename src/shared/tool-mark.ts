// What of an agent's fixed list of tools is held against the mark the user sets (`tools.fixedTokens`), as the Agents page shows it and
// the shipped definitions are held to it: one rule for both. The whole list goes with every call and is shown whole; what is held against
// the mark is the list less the tools that write the reply, which every lead holds and cannot reply without, so that the mark says what
// a definition's own choice of tools costs. The mark is advice shown beside the list: a list past it is marked and still sent whole.

/** The tools that write the reply: every lead holds them, so they are left out of what is held against the mark. */
export const REPLY_TOOLS: readonly string[] = ["write_reply", "reply_edit", "reply_release"];

/** A list against the mark: the whole as a call counts it, the reply tools it holds (left out, with their tokens), and what is held against the mark. */
export interface ToolMark {
  whole: number;
  left: { names: string[]; tokens: number };
  held: number;
}

/** The mark's reading of a list: `whole` is the list's size as a call counts it, `list` its tools with each one's tokens. */
export function toolMark(list: readonly { name: string; tokens: number }[], whole: number): ToolMark {
  const left = list.filter((tool) => REPLY_TOOLS.includes(tool.name));
  const tokens = left.reduce((sum, tool) => sum + tool.tokens, 0);
  return { whole, left: { names: left.map((tool) => tool.name), tokens }, held: whole - tokens };
}

/** How far what is held passes the mark; 0 where it does not. */
export function overMark(held: number, most: number): number {
  return Math.max(0, held - most);
}
