---
description: settings_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading settings
arguments:
  key: "A setting's key, or the start of keys (`history.`, `cast.`), to read those settings."
  find: "Words to find in the settings' names, keys and what they do (`effort`, `retry`); every word must be there."
---
Reads settings as the Settings page shows them, for the level asked: with `level` global the values every chat shares, with chat or character the values as that chat's levels stand. With a key, the start of keys or words, each setting that matches is given whole: the value in force, its default, the level whose file decides it, what each level sets, what it takes, the levels it may be set at, when a change to it takes effect, what it does, and the lines the page shows beside a value past what is usual. With neither, every setting is given by key, name and value, with the sections of the page. A setting set for each connection or each agent is given once for each. A setting of an agent (`agents.<name>.effort` and the like) is a key of that agent's own files: the answer names the file and the level it comes from. A level's file that cannot be read is named, and its settings are passed over. Nothing is changed.
