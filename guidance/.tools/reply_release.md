---
name: reply_release
description: "Let the reader see the finished parts in order."
doing: "releasing the reply"
arguments:
  through: "Last finished part to release now. Omit for the completed remainder."
---
Author only, when expressly asked for a release decision. Use the current `artifactId` and `expectedRevision`. Check that the ready parts are contiguous in order, all required feeds and commitments have closed, the current lock holds where required and no amendment is open. Respect the player's decision and the workflow's release boundary. If specifying `through`, name the final ready part of the authorized release.

Ordinary narrated movements need no call here. The Editor checks outline compliance, attribution, artifact access and the three craft audits. With no hold, clearance commits and streams `draft.beat_released(k)` immediately while the next movement starts. Never ask for a routine Author pass or release twice.

Hand Back After This Beat preserves the accepted landing and leaves later parts unplayed. A request is no proof of release. After interruption verify the actual released boundary and current take before resuming. Settlement begins only at `run.released` and covers only released work.
