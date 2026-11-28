---
description: gm_time as the model is told it - what the tool does, and what each of its arguments is.
doing: setting a time control
arguments:
  control: "tick (minutes a scene takes), scale (how fast the clock runs), pause (the clock stopped or running), interrupt (what a kind of interruption does), speed_through, montage or unit_cap."
  scope: "Where it holds: {\"all\": true} (every scene, the default), {\"sceneType\": id}, {\"activity\": id} or {\"interrupt\": class}."
  to: "The value: a number for tick and scale; true to pause the clock and false to run it again for pause; stop, note or ignore for interrupt; key, day or week for montage; {mode: offer or auto, thresholdMinutes} for speed_through; {agentDays, events} for unit_cap."
---
Sets one of the clock's time controls as the user's own edit, as the HUD's Pause clock and Resume clock and the time controls of the GM page do: from the chat's latest message on, with the id that takes it back, which the answer gives. A value or scope that cannot be read is refused in words, and nothing is changed.
