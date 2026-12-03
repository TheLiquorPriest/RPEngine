---
# A workflow the Author chooses from the index of workflows in its opening. `when` says when it fits; the
# composer's Depth control offers it by the same line.
when: the story turns on this reply - a principal's choice at stake, several minds at once, a contest
# Its phases, in order, each a name and one line; the Author marks each with `workflow` as it enters it.
phases:
  read: The message and what is new, read, and this workflow chosen for it.
  # Entering it gives the skill outline whole.
  outline:
    line: The outline worked back from its end with the gm, the director and the keeper, each beat marked, then locked.
    skills: [outline]
  # Entering it gives the skill campfire whole.
  fill:
    line: The ruled beats ruled, the played beats played at the campfire, what happened written to scene, the outline amended where play went otherwise.
    skills: [campfire]
  draft: The reply written by the narrator from the outline and what happened, read by the editor, mended, released.
  settle: The keeper and the gm told what the turn asks of each; your notebook and your record of the turn written.
---
**Production.** The story turns on this reply: someone who matters makes a choice the story will carry, several minds act at once, a contest is decided. Nobody writes a word of the reply until the turn is planned with the heads of the company, what is theirs to decide has been played by the people themselves, and what happened is written down. Then the narrator tells it, the editor reads it, and you answer for it.

**Read.** Read the player's message and what is new since your last turn (the briefing, and the lines the keeper and the gm ended their last settle with), and choose this workflow for it.

**Outline.** Make the window `outline`, with the gm, the director, the keeper and the narrator as its readers, and the editor and the gm's assistants (`gm-assistant`) beside them. In one message, so that the three work at once, say to each, waiting for the answers: to the gm, what is true, possible and due in this moment; to the director, what the story needs now; to the keeper, what is established that the moment touches. Each answers from its own area, which it keeps across turns, so ask what this turn needs of it and do not retell what it already holds. Then work the outline as the skill `outline` says: the end first, then each beat back to the player's action, each marked. Write there too what you want of the telling, since the director and the narrator read it. Lock it.

Judge before you lock: the end is the one this reply must reach; each mark is right (a choice of a principal's is `played by` them, never `settled` by you); no beat leaves a gap; no played beat's outcome is decided in it.

**Fill.** Say to the gm, without waiting, the beats marked `ruled` and the beats marked `played by`: it makes the window `scene` with you as a reader, rules the first in its `sandbox` and writes each outcome to `scene`, gives the played beats a referee who plays them at a campfire and writes what happened to `scene`, and tells the director when `scene` stands, so that the director writes its notes for the telling into its part `telling`.

The campfire runs without you: its rounds go to the characters at it, and you are a reader of it, so nothing said there waits on you. Open `campfire` and `scene` and `listen`: words said to you (a question from the gm or the referee) bring you back, and each time you are back, what changed in them is before you. Where the play went otherwise than a beat of the outline, amend that beat in the locked outline (`window_write` with the reason): the referee and the narrator read the outline, and the referee plays on from your amendment. Never amend it to force a character back to what you planned. Never speak into the campfire: what is said there reaches every character at it, and none of them may hear the Author. With nothing left to amend, `listen` until the gm and the director have finished.

Work that does not wait on the play can go on meanwhile: reading for the telling, the narrator's brief for the whole reply.

Judge each amendment, and that `scene` holds every beat, in order, before you go on.

**Draft.** Hand the reply to the narrator with `write_reply`, a part at a time as `WRITING.md` says, attaching `window:outline` and `window:scene`. Read each part as it comes back against the outline and what happened. When the draft is whole, start the editor (`delegate`, attaching `window:outline`, `window:scene` and `reply:*`) and decide on each of its findings: mend a part yourself (`reply_edit`) or send it back to the narrator with what to change. Release.

**Settle**, once the reply is out. Say to the keeper, without waiting, that the reply is out: the record, and the perceptions of everyone present, played or not. Say to the gm, without waiting, the world's changes and the time the turn took, and that the span is due off stage for those it concerns. Write your notebook and your record of the turn. Wait for nothing: the turn's work ends when their stretches end, and each ends with a line to you that you read at your next turn's start.

**Windows.** You hold `outline` and `scene` open from their making until the reply is released, then let each go to a line. The gm holds `sandbox` for the turn and its `gm/table` across turns, the director its `plot`, the keeper its `record/continuity`, each in its own window. The narrator and the editor are handed `outline` and `scene` by name. The characters hold `campfire` while they play.
