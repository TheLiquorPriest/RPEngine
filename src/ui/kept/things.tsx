// The World page's things browser, kept behind its spoiler gate (plan §14 l.1539; PlanChatUI-P6, -P7): today's
// Things (Here, By place, By owner, Find, a thing's page, a person's things, Select and the bulk bar, + Add, Tidy up and Keep
// in the world), over a kept App of its own for the chat (`app.ts`) whose call files read RPE's typed routes. It sends through the
// GM's editor the GM page shares (`editor.tsx`): the GM view's things parts, every change his own edit with one Undo, the notice
// saying what it did. The World page shows it only with its gate open (`things-page.tsx`), which loads the kept chunk (`chunk.ts`)
// that mounts it here.

import { Empty } from "../../frontend/components";
import { partsOf } from "../../frontend/gm/parts";
import { ThingsSection } from "../../frontend/gm/things";
import { type KeptEditorMount, type Limits, mountKept, useKeptEditor } from "./editor";

/** The browser over the kept App: the GM view's things parts, the editor every control sends through, and the notice with its Undo. */
function Browser(props: { chat: string; limits: Limits }) {
  const { editor, notice } = useKeptEditor(props.chat, props.limits, partsOf("things"));
  if (editor === null) return <Empty icon="hourglass">Reading this chat's things…</Empty>;
  return (
    <div class="lre-stack lre-gm" data-lre-kept-things={props.chat}>
      {notice}
      <ThingsSection editor={editor} chatId={props.chat} />
    </div>
  );
}

/** What the things browser is given to mount: what the Play view is. */
export type ThingsMount = KeptEditorMount;

/**
 * The things browser for `mount.chat` in `root`: a kept App of its own while it shows, taken away with all it started. It reads the
 * bounds first; if they cannot be read it says so where the browser would be.
 */
export function mountThings(root: HTMLElement, mount: ThingsMount): () => void {
  return mountKept(root, mount, "The things could not be read", (limits) => <Browser chat={mount.chat} limits={limits} />);
}
