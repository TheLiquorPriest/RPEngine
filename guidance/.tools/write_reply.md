---
name: write_reply
description: "Draft one named movement of the reply from its played beats."
doing: "writing a reply part"
arguments:
  part: "Stable part name from the brief."
  beats: "Ordered beat references for this movement."
  brief: "Viewpoint, voice, opening seam and last permitted action."
  attach: "The permitted source material the writer needs."
---
Write only the part entrusted to you. Keep the given point of view, exact opening seam and last permitted action. Continue after any supplied prefix. Use only the sources you are allowed to see. When given a single voice to speak, give only that person's own words. Leave the listener's response to them.

For a part write, follow the live argument schema. Use the assigned `artifactId`, `part`, ordered `beats`, `expectedRevision` and finished `content`. The brief and attachments supply context. Keep commentary out of the part. Deliver it once.

Keep each spoken clause inside its own `<s by="actor_id">“…”</s>` with the actual speaker's entity ID. Leave intervening narration outside. Use `[[thought:seatId]]…[[/thought]]` only for authorized thought. Never add a name prefix. Place any witnessed artifact in a complete fenced JSON block with the correct medium and actual witnesses. Never split a tag or fence across parts.

Write only against settled sources and the current revision. Respect a hold. Return a stale assignment for reconciliation. Saving a part gives no permission to publish or rewrite a released passage.
