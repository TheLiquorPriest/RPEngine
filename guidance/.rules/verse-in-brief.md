---
description: When the Author's brief for the narrator asks for a song, a poem or a rhyme, holds the call and puts the skill verse before the Author, so that the verse's words come from the one who sings them, and are at hand before the narrator tells it.
title: A brief that asks for verse
agents: [author]
needs: [skills/verse]
condition: "\\b(sing|sings|sang|sung|singing|song|songs|verse|verses|poem|poems|rhyme|rhymes|ballad|ballads|lullaby|chant|chants|hymn|hymns|ditty)\\b"
case: ignore
scope: arguments:write_reply
hold: true
skills: [verse]
---
Your brief asks the narrator for a song, a poem or a rhyme. A verse is its singer's. Where someone sang at a table, their words stand there, and the narrator sets them down. Where no table holds them, ask the one who sings, in their own session, or put the words in the brief, made as that person would make them, by the skill below. Where the words are not heard, say so in the brief. If the verse's words are already at hand, send the brief again as it is.
