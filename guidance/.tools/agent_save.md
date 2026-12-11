---
description: agent_save as the model is told it - what the tool does, and what each of its arguments is.
doing: changing one thing of an agent
arguments:
  agent: "The agent's name, as agents_list gives it."
  file: "Which file of its folder: agent, config, tools, skills, permissions or context, with a key; or a part of its words, with text: own for the user's own words, or identity, system-prompt or a part by its name to replace a shipped part."
  key: "The key to write, as agent_read gives it: effort, connection, tools.say, skills.voice, given.world:since, sizes.tellTokens, speak.@gm."
  value: "The value to write, in the shape the key takes: a word, a number, true or false. null takes the key away at that level, so that the farther value holds again."
  section: "A section of the file, for one way the agent is run: as.session, as.helper, as.job, for.table, for.take-in, playing.user, or session.<key>. Left out, the file's general keys."
  text: "For a part of its words: the text, whole. An empty text takes the user's part away at that level."
---
Changes one thing of an agent at a level, as the Agents page does: `level` global for every chat, character for every chat of this chat's character, chat for this chat alone. It writes one key into the right file of the agent's folder, making the file where there is none, or one part of its words. The file it writes holds only what that level changes, so every other key goes on following the shipped one, through every update. It never copies a definition, and a shipped file is never written.

To add to what an agent does, write the user's own words (`file` own): they are laid after the shipped words and replace nothing. Replacing a shipped part (identity, system-prompt, a part by name) makes the user's text stand in its place from then on, and that part no longer follows the shipped one: say so before you do it, and prefer adding.

Show the user the change first, the key and its value as they stand and as they would be, or the text, and save it only on their word. Every write keeps the text before as an earlier version, which the Files page brings back. A key is read at the start of each of the agent's runs; a changed part reaches a running session at its next piece of work, or at once with files_apply. Where a general key the user sets does not reach a way the agent is run, because a section sets that key, the answer names those ways.
