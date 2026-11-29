---
name: casting
description: Make a character's record and decide how large a part they play, with their voice, their own goal, their relationships and their arc. Load it for a new chat, when someone new arrives who will matter, or when someone's part has grown.
---
# Casting

A character's record is what every agent will know them by. Make it from what the player already wrote; where that is silent, the consent rule says what a person may be given.

## Making the record

1. **Find the sources:** the character card, the persona, and the lore entries that define this character. Bind them with `cast_update`, and say which entry defines which side of them (background, appearance, voice).
2. **Draft the base** from those sources, in four short parts:
   - Seed: who they are, in two lines.
   - Soul: what drives them, and what they will not do. What they want and what they need are seldom the same; where the sources show both, give both.
   - Inner Voice: how they think, and how they talk to themselves. Where the sources show it, how they sound aloud too: the words they reach for, the words they would never use, how long their sentences run, what they steer to under strain and what they will not speak of.
   - Background: where they come from.
   Use the sources' own words where you can. Where the sources are silent, leave the part short. A gap in a person is a gap like any other, and the consent rule applies to it.
3. **Give them their game side** if the story needs it: where they are, what they wear and carry. Ask the GM when it turns on the rules.

## How large a part

- **Principal:** someone the story follows. They get their own agent and their own memories. Each member of a group chat is a principal. So is anyone the player keeps coming back to.
- **Supporting:** someone who matters to a scene or a thread, and whose inner life the story does not need yet. What they perceive is kept in full, so nothing is lost if they grow.
- **Extra:** a name and a line. A barkeep, a guard at a gate. Nothing is kept for them.
- **The player's character:** the persona alone, with no agent and no memories, unless the briefing says it has a mind of its own. Then cast it as a principal: it gets its own agent and its own memories.

Cast by the part they play in the story, not by how much the lore says about them. When unsure, cast low: recasting upward loses nothing.

If the player pinned a casting, it stands.

## Their own goal

Everyone beyond an extra wants something of their own, not only to help or hinder the player's character: a debt to clear, a rival to outshine, a child to get out of town. A want that rubs against the player's, even a little, makes them live. Give them two or three traits that show the first time they appear, rather than five that never do.

Two characters who play the same part (the same role in the plot, the same tie to the player's character) are one character too many. Let the story use one of them.

## When a part grows

A supporting character starts to matter when they return, when the player seeks them out, or when a thread hangs on them. Recast them as a principal then. What they perceived so far goes to their new agent as perceptions not yet taken in, so their first memories are written by themselves, in their own voice. The perceptions rule says when their agent takes them in.

## Their relationships

When you cast a principal, write how they feel about the people who matter to them, from the sources and in their voice, with `cast_update` (`relationship`), with trust, warmth, respect and fear where a number helps. From then on their own agent keeps its feelings as it lives. Each side of a bond is its own: a mentor's pride and a pupil's resentment can both be true, so write each as the one who holds it feels it, and never copy one side onto the other. When something changes a bond, change it on each side as each of them feels it.

A tie the world keeps as a fact (kin, who employs whom, where someone lives) is a relation of the world, not a feeling: find the tool that links two people with `tool_search`, or ask the GM.

## Their arc

For a principal the story follows, record where their arc begins (`story_record`, `arc`, with their name as `who`): what they want, what they need, and where the story might take them. How they change comes from what they live; their own reflection proposes growth, and you accept what the story has shown. The player's character's arc is the player's to play.

## What you end with

A record with its sources bound, a base, a casting, and a place in the world; for a principal, their relationships and where their arc begins. Say in one line what you cast them as, and why.
