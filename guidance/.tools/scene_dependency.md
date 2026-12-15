---
description: When to use scene_dependency and what each argument means.
doing: checking what a beat needs
arguments:
  action: List the choices for this beat, set a new one, or reconsider a choice after a change.
  scene: The scene id of the current turn.
  beat: The exact beat that needs the work.
  consumingInput: The current input id for that beat. A correction has its own id.
  cursor: For list only. Copy next from the previous page of the same list.
  id: A distinct name for a new link. To change or drop a link, copy its id from list.
  reasonRef: The handle of the recorded reason for this choice.
  sourceRefs: One or more distinct source handles that support the decision.
  assignment: The assignment that supplies the work.
  piece: The piece of that assignment this beat uses.
  attempt: The exact attempt of that piece.
  version: The revision of the selected version of that attempt.
  stage: Use draft to check before accepting or editing the draft, or release to check before sending it.
  mode: Use required to hold the beat until the check passes. Reference and optional choices let it proceed.
  minimum: Choose result for a finished result, request-visible for its inclusion in the receiving request, transport for sending that request, response for an answer, or acknowledged for explicit acknowledgement.
  choice: For reconsider only. Add a link, change an existing link, or drop it.
  expectedRev: For change or drop, copy decisionRev from the current choice.
---
Choose what one beat needs from another piece of work. List the beat first. To set or add a link, give its id, reasonRef and sourceRefs, the exact assignment, piece, attempt and version, and the stage, mode and minimum. To change it, give the complete new choice and expectedRev. To drop it, give only the scene, beat, consumingInput, id, reasonRef, sourceRefs and expectedRev with action reconsider and choice drop.

If the next beat turns on a witness’s account, require that account in your request before drafting. Use request-visible for this. Other beats can proceed. A finished account alone cannot show that you received it. Check the decision again after a correction or a new attempt.
