---
description: When the Author's brief for the narrator asks for a song, a poem or a rhyme, holds the call and puts the skill verse before the Author, so that the verse's words are in the brief before the narrator tells it. The narrator makes no verse of its own, and tells what the brief holds.
title: A brief that asks for verse
agents: [author]
needs: [skills/verse]
condition: "\\b(sing|sings|sang|sung|singing|song|songs|verse|verses|poem|poems|rhyme|rhymes|ballad|ballads|lullaby|chant|chants|hymn|hymns|ditty)\\b"
case: ignore
scope: arguments:write_reply
hold: true
skills: [verse]
---
Your brief asks the narrator for a song, a poem or a rhyme, and the narrator makes no verse of its own: it tells what the brief holds. Put the verse's words in the brief, made as the one who sings them would make them, by the skill below. Where a principal sings, the words are theirs: ask their own agent for them. Where the words are not heard, say so in the brief. If the brief already holds them, send it again as it is.
