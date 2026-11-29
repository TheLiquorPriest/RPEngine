---
description: play_timelapse as the model is told it - what the tool does, and what each of its arguments is.
doing: skipping time
arguments:
  target: "How far to skip, as /palette/timelapse/until in play_state lists them: {\"type\": \"duration\", \"minutes\": 120}, {\"type\": \"day_part\", \"dayPart\": id}, {\"type\": \"shift\"}, {\"type\": \"commitment\"}, {\"type\": \"arrival\"}, {\"type\": \"at\", \"at\": game minutes}, {\"type\": \"stage\", \"track\", \"stage\"} or {\"type\": \"interrupt\"}."
  overrides: "What interrupts it for this skip: an object of interrupt classes, each \"stop\", \"note\" or \"ignore\", the classes as /palette/timelapse/interrupts lists them."
  words: "Only words the user gave you, exactly as they gave them; left out, the line is the timelapse's own label. Never your own words."
---
Skips time as the palette's Timelapse does: it plays a turn. The page's line for it (the user's words, else the timelapse's label) is put in the chat as the user's message through Lumiverse and the Author's reply is started, which narrates the time that passes and whatever interrupts it; you never write the reply, and you never speak as the player in words of your own. It says so where the chat offers no timelapse now (/palette/timelapse is null) or says why it cannot (a paused clock, say). Playing a turn cannot be taken back: the user is asked first, saying how far and that it plays a turn; call this only on their yes.
