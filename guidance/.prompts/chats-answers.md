---
description: The sentences the Assistant's chats tool answers with (chats_list). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
chats_listed: {{n}} {{#one}}chat{{/one}}{{^one}}chats{{/one}}, the most recently played first, then those never played, by name; {{playing}} of them {{#onePlaying}}plays a world (its `world` is true){{/onePlaying}}{{^onePlaying}}play a world (their `world` is true){{/onePlaying}}. Which world each plays, and how many chats play each world, world_chats says.
chats_none: RPE knows of no chat yet: none was played on RPE, and none is held.
