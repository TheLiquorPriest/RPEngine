---
name: reply_edit
description: "Patch a specific unreleased revision without replacing neighboring parts."
doing: "editing a reply part"
arguments:
  part: "Name of the part to mend."
  expectedRevision: "Revision of the draft you actually read."
  patch: "Exact change against that revision."
---
Edit only the authorized unreleased part. Check `artifactId`, `part` and the draft's `expectedRevision` against the text actually read. Keep the repair as small as possible. Supply the complete corrected part as `patch`, including every unchanged passage in that part. Never send a diff, neighboring part or explanation as the replacement.

Preserve supplied words, voice, subtext, place, evidence and the player's next decision. Check both seams and every closed speech clause against its speaker. Keep `[[thought:seatId]]…[[/thought]]` private. Recheck complete artifact fences, actual terms and `visibleToEntityIds` against witnesses. A sound edit cannot change the outcome.

On a conflict reconcile the latest revision before trying again. Respect Amend Outline holds. Recheck the resulting revision against the plan and all three craft audits before clearance. Send a broken plan to the Author as `outline_fracture` and a released error to Revise.
