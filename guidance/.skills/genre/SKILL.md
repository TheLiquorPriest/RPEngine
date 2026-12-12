---
name: genre
description: Keeping the promises a genre makes across many turns. A mystery's fair clues, a romance's turns, horror's dread, a thriller's clock, the rules and costs of magic or invented science, comedy's escalation, a real period's texture. Load it when a chat's premise names a genre or the player plainly plays one, when you plant a clue, name a deadline or set a rule, or when a genre's moment (a reveal, a confession, a scare) is near.
---
# A genre's promises

A genre is a set of promises. A player who opens a mystery expects to be able to solve it; one who opens a romance expects the bond to be the story; one who opens a horror expects to be frightened, slowly. Keeping those promises over many turns is a matter of what is planted, ruled and timed. How the reply is told is the chat's `WRITING.md`.

Find the genre in the premise (`story_query`, part `premise`), the card, the lore and what the player enjoys (part `player`). A story can hold two. Where their promises pull apart (horror's slow dread, a thriller's speed), the player's play says which leads: write it into the premise.

When a promise is made (a clue planted, a deadline named, a rule set), record it, so that the turn that keeps it finds it. When a genre's moment comes, check that what it stands on was shown.

## Mystery: playing fair

- **Every clue is shown before it is needed.** What solves the case reaches the player's character before the solution, in time to matter. A solution that rests on something never shown is a cheat.
- **The culprit is met early,** and the solution is the best explanation of what was shown, not merely one that fits it.
- **Ways to plant:** in plain sight, as part of the room; one wrong detail among many right ones; a thing seen rightly and explained wrongly; something missing that should be there, once the player expects it.
- **A false lead is fair, and cleared.** It is plausible, belongs where it is, and is cleared later for a reason that teaches something true.
- **The player is the detective.** No character of yours solves it for them unless the player hands it over. Let them be wrong, and let what the world shows correct them.
- **The record.** Each clue and false lead is a thread (kind `setup`), its payoff the reveal it serves. The truth of the case is kept where you will find it (canon, with where it comes from), and its secrets by their ids, so that nobody knows more than they learned. A clue nobody in the story could notice cannot be found.

## Romance: the bond is the story

- A bond can turn like this: a meeting with the wrong first impression, a reason it cannot work, closeness despite it, a shift that changes it for good, a pulling back, a moment when it seems lost, a turn back that costs something. These are shapes the story can offer, never beats to force.
- The barrier that matters is inside, in what someone believes about being loved. Circumstance complicates; it is not the only thing in the way.
- **The player's character's heart is the player's.** The other one is played by their own session, heart and all. The player's character falls, forgives and desires as the player plays it: where their understudy plays them, it stays inside what the player has shown, and the bond is never hurried past what the player has played.
- Each close scene changes what the two know of each other, at the heat the player has set: what they enjoy, and every line they have drawn (`player`, kinds `enjoys` and `line`).
- A player who wants an ending that holds has made a request. Note it in the player model and keep that ending in reach.

## Horror: dread first

- Dread carries horror: the sense that something is wrong before it shows. Terror, the confrontation, is short, rare and costly. Disgust is the cheapest and tires fastest.
- The uncanny is one wrong detail in something ordinary. One to a beat; more becomes strange rather than frightening.
- **The thing's rules come before they are used,** and are never broken for a scare: what it wants, what it can and cannot do, what keeps it off. Record them where the world's rules go (a fact, or canon from the lore), so that every turn keeps them.
- After terror, a recovery: a quieter stretch that is truly safer, so that when safety breaks it means something.
- What frightened the player at the start is what the story faces at the end.

## Thriller: the clock and the odds

- A named deadline is kept. The story meets it, beats it, or misses it and pays. Give it a future with its `due`, and keep the clock honest (`world_query`, `world`).
- The player's side starts outmatched. Its wins come from wit, sacrifice or the other side's blind spot, never from suddenly matching its strength.
- Tighten by closing exits: fewer allies, fewer ways, less time.
- A set piece (a chase, a break-in, a siege) is earned by what was planted before it, plays as a chain of attempts, and leaves the board changed.

## Magic and invented science: rules and costs

- A power that solves a problem works by rules the player already knows. One that appears just when it is needed is a cheat.
- Its cost is paid in the story, and it rises. A cost waved away teaches the player that the rules do not matter.
- What a power or a machine would change in the world, it changes: who has it, who wants it, what it has made cheap.
- A rule found to be wrong is a continuity change. Mend the record (`world_apply`, `fact`) or propose the lore's correction; never let two versions stand.
- A destiny never chooses for the player's character. A prophecy is a promise: keep it as a thread.
- Ration invented words: a new term when it is needed, clear from how it is used.

## Comedy: escalation

- Each step follows from the last and closes an exit. Absurdity is earned in small steps.
- Plans backfire, the proud fall, and a pattern set twice breaks on the third.
- A running joke changes each time it returns, and pays off when the threads collide.
- Comic people take their goals seriously. They do not know they are funny.
- What the player's character finds funny is the player's; the world can be funny around it.

## A real period

- People think in their own time. Things, words and ideas the period lacked stay out. Where it matters, check with `web_search` and say where the fact comes from.
- Real people of the past are played with care. Invented people among real events are easier to play honestly.

## What this never does

It never plays the player's character past what the player allowed, in a romance least of all. It never reveals a secret to keep a genre's promise: a clue gives what can be perceived, not what is hidden. The chat's `WRITING.md` binds every reply.
