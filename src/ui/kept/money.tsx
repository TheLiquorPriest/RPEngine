// Cast → Money (plan §14, the GM view; DESIGN §7, §25), kept behind the Cast page's spoiler gate: one character's money and economy
// as the world's person they are keeps it (cash, accounts, what they owe, income and standing payments, net worth: their
// `FinanceView`, read by id from the GM view's money), drawn with the economy pack's GM hub and the GM's controls, each change his own
// edit with its Undo. It runs over the GM's editor the GM page shares (`editor.tsx`), reading the roster, kinds and places its forms
// pick from; its body is `frontend/gm/money.tsx`. A way out of money to an organization opens GM → Orgs, a person GM → People.

import { useGmFocus } from "../../frontend/gm/ui";
import { PartyMoney } from "../../frontend/gm/money";
import { GM_ROSTER } from "../../shared/gm-parts";
import { type KeptEditorMount, type Limits, mountKept, useKeptEditor } from "./editor";

/** What the GM view's parts the money's forms pick from: the roster (the parties, who an entry names), the kinds, the places. */
const PARTS = [GM_ROSTER, "kinds", "places"] as const;

/** What a character's money is given to mount: what the Play view is, and the world's person whose money it is. */
export interface MoneyMount extends KeptEditorMount {
  party: string;
}

function CastMoney(props: { mount: MoneyMount; limits: Limits }) {
  const { mount } = props;
  const { editor, notice } = useKeptEditor(mount.chat, props.limits, PARTS);
  const gm = (at: readonly string[]) => mount.open({ page: "gm", chat: mount.chat, at });
  // A link from the money to a person's GM page (`gmOpen`) opens them on the GM page's People.
  useGmFocus((entity) => gm(["people", entity]));
  if (editor === null) return <p class="lre-muted rpe-line">Reading their money…</p>;
  return (
    <div class="lre-stack lre-gm" data-lre-kept-money={mount.party}>
      {notice}
      <PartyMoney editor={editor} party={mount.party} elsewhere={(to) => ("org" in to ? gm(to.org === null ? ["orgs"] : ["orgs", to.org]) : mount.open({ page: "play", chat: mount.chat }))} />
    </div>
  );
}

/**
 * The money of `mount.party` in `mount.chat`, in `root`: a kept App of its own while it shows, taken away with all it started. It
 * reads the bounds first; if they cannot be read it says so where the money would be.
 */
export function mountMoney(root: HTMLElement, mount: MoneyMount): () => void {
  return mountKept(root, mount, "Their money could not be read", (limits) => <CastMoney mount={mount} limits={limits} />);
}
