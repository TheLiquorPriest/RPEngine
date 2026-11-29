---
description: file_find as a character is told it - looking through what they keep in their own place, and what each of its arguments is.
doing: looking through what they keep
arguments:
  by: How to look - list (what is in a place), glob (names that match a pattern such as **/*.md), or grep (lines that match a pattern).
  path: "Where to look: your own place, as the start of what you are given names it, or a place inside it. Left out, it looks from the top, and a list from there shows the way to your own place."
  pattern: For glob, the pattern the names must match; for grep, what the lines must match, as a regular expression unless literal is true.
  literal: For grep, the pattern is plain words.
  ignore_case: For grep, upper and lower case count as the same.
  glob: For grep, only things whose names match this pattern.
  depth: For list, how many places deep to list; one when left out.
  limit: The most results to give.
---
Looks through what you can reach: lists a place, matches names against a pattern, or finds the lines that match one. Your own place is the only one of this story's you can reach. Each result is one line. When a search stopped before it looked everywhere, a last line says why and how to narrow it.
