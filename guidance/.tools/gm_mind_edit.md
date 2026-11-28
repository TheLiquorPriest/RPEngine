---
description: gm_mind_edit as the model is told it - what the tool does, and what each of its arguments is.
doing: editing a character's mind
arguments:
  ops: "The operations, in order: mind_pin {entity, level: live, near, far or background, or null to unpin} pins a character's fidelity; mind_refresh {entity} asks for a fresh mind next turn; mind_memory {entity, part: note, commitment or plan, id, value} edits one (value: the fields to change), adds one (id null) or deletes one (value null); mind_intent {entity, text?, approach?} sets what they mean to do now and how they go about it; mind_knowledge {entity, fact, holding} sets or takes away one holding of a fact."
  tell: "True to tell the next turn's Author of the edit, false not to. Left out, the choice the user has made for this kind of edit."
---
Changes characters' minds as the GM page does, as the user's own act: the operations are all applied, or none, as one edit, with the id that takes it back. A mind is a character's: what you set here is what they are taken to think or mean to do, so say exactly what you changed. This build does not run the minds on request; a fresh mind is asked for with mind_refresh and made at the next turn.
