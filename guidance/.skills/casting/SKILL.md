---
name: casting
description: Make a character's record and decide how large a part they play, with their voice, their own goal, their relationships and their arc; which group plays a supporting character, and how a part moves up or rests. For the Author, who decides how large a part someone plays, and the keeper, who makes the record. Load it for a new chat, when someone new arrives who will matter, or when someone's part has grown or ended.
---
# Casting

A character's record is what every agent will know them by. Make it from what the player already wrote. Where that is silent, what you add is made from what the lore says of the world they come from, as the improvising rule says.

## Making the record

1. **Find the sources:** the character card, the persona, and the lore entries that define this character. They are sources of text, nothing more: bind them with `cast_update`, and say which entry defines which side of them (background, appearance, voice).
2. **Draft the base** from those sources, in short parts:
   - Seed: who they are, in two lines.
   - Soul: what drives them, and what they will not do. What they want and what they need are seldom the same; where the sources show both, give both.
   - Inner Voice: how they think, and how they talk to themselves. Where the sources show it, how they sound aloud too: the words they reach for, the words they would never use, how long their sentences run, what they steer to under strain and what they will not speak of.
   - Background: where they come from.
   - Appearance: how they look, as someone meeting them would see it.
   - Lines: a few lines of their own, as they would say them, so that whoever plays them hears their voice.
   Use the sources' own words where you can. Where the sources are silent, leave the part short: a person's life is larger than their record, and they speak of it themselves as they play. What you do add is improvised, and marked so.
3. **Give them their game side** if the story needs it: where they are, what they wear and carry. Ask the GM when it turns on the rules.

## How large a part

- **Principal:** someone the story follows. They get their own session, which plays them across turns and remembers what they lived, their own memories, and every part of their record. Each member of a group chat is a principal. So is anyone the player keeps coming back to.
- **Supporting:** someone who matters to a scene or a thread, and whose inner life the story does not need yet. They are played by their group's session (below), from a short record: who they are in two lines, how they look, a few lines of their own, what they want, their group, the people they meet. What they perceive is kept in full, so nothing is lost if they grow.
- **Extra:** a name and a line. A barkeep, a guard at a gate. Nothing is kept for them and nobody plays them: whoever leads the table voices them from their line.
- **The player's character:** the player plays them. Where the player's setting gives them an understudy (`cast.understudy` at `mind`, `spirit` or `free`; your start names the setting), cast them as a principal: the understudy is a session of their own that keeps their mind and memory as they live the story, and stands in for them only as far as that setting allows. At `off` they are the persona alone, with no session and no memories.

Cast by the part they play in the story, not by how much the lore says about them. A part can grow: recasting upward loses nothing.

If the player pinned a casting, it stands.

## Groups

Supporting characters are played together, by group: one session for each group, which plays each member from their short record and keeps what each lived apart. Put together those who would know the same things: a household, the crew of one ship, the regulars of one inn, one side of a quarrel. A session can keep several people's knowledge apart only so far, and people who share a place and a life rarely need it to. A supporting character in no group is played by a session of its own until it is given one.

Name a group for what its members share ("the Harlow household", "the night watch at the east gate"), never as a person is named: a group that bears a person's name will be taken for that person. Write it on each member's casting (`cast_update`, `cast`, with `group`), and change it as their lives change.

## Their own goal

Everyone beyond an extra wants something of their own, not only to help or hinder the player's character: a debt to clear, a rival to outshine, a child to get out of town. A want that rubs against the player's, even a little, makes them live. Give them two or three traits that show the first time they appear, rather than five that never do.

Two characters who play the same part (the same role in the plot, the same tie to the player's character) are one character too many. Let the story use one of them.

## When a part grows

A supporting character starts to matter when they return, when the player seeks them out, or when a thread hangs on them. Recast them as a principal then (`cast_update`, `cast`, as `principal`, and clear their group). Tell their group's session, with `say`, that they are moving up: it gives the character's own session, without waking it, what it lived as them, and the new session opens at the first words said to it, its record holding the memories its group wrote as that person, and what they perceived so far waiting to be taken in, so their next memories are written by themselves, in their own voice.

## When a part rests

A principal the story has left for now (gone abroad, asleep for a season, out of the story's reach) can be parked (`cast_update`, `cast`, with `parked`): their session is not woken, nobody plays their life off stage, and their record stays as it is. Unpark them when the story comes back to them, and their session goes on from where it rested.

## Their relationships

When you cast a principal, write how they feel about the people who matter to them, from the sources and in their voice, with `cast_update` (`relationship`), with trust, warmth, respect and fear where a number helps. From then on their own agent keeps its feelings as it lives. Each side of a bond is its own: a mentor's pride and a pupil's resentment can both be true, so write each as the one who holds it feels it, and never copy one side onto the other. When something changes a bond, change it on each side as each of them feels it.

A tie the world keeps as a fact (kin, who employs whom, where someone lives) is a relation of the world, not a feeling: find the tool that links two people with `tool_search`, or ask the GM.

## Their arc

For a principal the story follows, record where their arc begins (`story_record`, `arc`, with their name as `who`): what they want, what they need, and where the story might take them. How they change comes from what they live: their own reflection proposes growth, the Author accepts what the story has shown, and the keeper records it. The player's character's arc is the player's to play.

## What you end with

A record with its sources bound, a base, a casting, and a place in the world; for a principal, their relationships and where their arc begins. Say in one line what you cast them as, and why.
