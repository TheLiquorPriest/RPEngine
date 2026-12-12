---
description: settings_set as the model is told it - what the tool does, and what each of its arguments is.
doing: changing a setting
arguments:
  key: "The setting's key, as settings_read gives it (a setting set for one connection or one agent names it in its key)."
  value: "The value to write, in the shape the setting takes (settings_read says what it takes): text, a number, yes or no, a list or a table. null takes the key away at that level. Leave it out when you set `none`."
  none: "true writes `~`, no value, for a setting whose `orNone` is true."
---
Writes one setting at a level, as the user does on the Settings page: only that key's own lines change in that level's config file, and the user's comments and the rest of the file stay. A setting of an agent (`agents.<name>.effort`, `.connection`, `.model`, `.skills` and the like) is a key of that agent's own files, and is written there, at the level, as agent_save writes it. `level` global is for every chat, character for every chat of this chat's character, chat for this chat alone; the shipped level is never written. A value the setting does not take, a level it is not read from, and a key no setting has are refused in RPE's words, and nothing is written. The answer gives the value before and after, the level whose file now decides the value in force (a nearer level may still hold another), and when the change takes effect. A setting is put back by writing its old value again, or by taking the key away at that level with `null`. Change a setting only on the user's word, and read its value first.
