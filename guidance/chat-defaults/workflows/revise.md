---
# Handed whole to the Author's start in a revision's run: the player asked, through the Assistant, for a past turn to be
# played again with a change. It has no `when:`: it is never chosen from the index, only handed by its situation.
situations: [revise]
# Its phases, in order, each a name and one line; the Author marks each with `workflow` as it enters it.
phases:
  read: The player's words, the turn as it was (turn:revised) and who lived it (turn:lived), read before anything is changed.
  amend: The copies of what no longer happened taken out with revision_drop, and what happens instead recorded, by you, the keeper and the Clerk.
  rewrite: The reply draft, which holds the reply as it was, mended where words change and told again where a part changes.
  release: The revised reply released; it goes where the setting turn.revise.reply says.
  tell: Each session that lived the turn told, without waking it, what that moment was and what it is now.
  close: A short summary for the Assistant of what changed, what was taken out and who was told.
---
**Revise.** The player asked for a past turn to be played again with a change. This run is a new attempt at that turn's reply: when it is released it stands in the chat as a new swipe of that reply (or as text the player pastes in), and the turns after it are applied again on top of it. The attempt began as a copy of everything the turn recorded. Your work is to make it what the player now says happened, and to tell the reply again as little or as much as that needs.

Load this workflow with `workflow` and mark each phase with `workflow` as you enter it, as with any other: its instructions are before you only once it is loaded.

**Read.** The player's words are in your start, with the turn as it was (`turn:revised`: its reply as saved, its intent record, the beats it opened, and each change it recorded, lane by lane, with the id of its copy in this attempt) and who lived it (`turn:lived`: each session with a stretch under that turn, and each character its record touched, by the key you speak to it by). The earlier attempt is in `previous-attempts/` too. Read all of it before you change anything, and decide what of the turn no longer happened, what happens instead, and what stands.

**Amend.** Take out the copies of what no longer happened with `revision_drop`, naming their copy ids and why. What stays applies again where it lands without them. What happens instead is recorded as in any turn, its source the player's correction: the story's part by you, a person's by the keeper, the world's by the Clerk, who also brings any place the moment built or promised to the new text. Change only what the player's words reach: everything else of the turn stands as it was played.

**Rewrite.** The reply draft holds the reply as it was. Where only words change, mend them in place (`reply_edit`); where a part of it is told differently, tell that part again (`write_reply`), to the narrator where `WRITING.md` says. Keep what the player did not ask changed: the same voice, the same moments, the same words wherever they still hold.

**Release.** Release the reply (`reply_release`). Where it goes is the player's setting, `turn.revise.reply`: a new swipe of the old reply, or text the player pastes in. Either way it is shown only after this run.

**Tell.** Say to each session `turn:lived` names, with `wake: false`, what that moment was and what it is now, in the terms that one knew: only what its person perceived, never what it could not. A character that was not there is told nothing. They are told now, before the player sees the new text.

**Close.** End with a short plain summary for the Assistant, who tells the player: what changed in the turn, what was taken out, and who was told.
