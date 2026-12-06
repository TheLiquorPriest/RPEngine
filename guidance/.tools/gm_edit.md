---
description: gm_edit as the model is told it - what the tool does, and what each of its arguments is.
doing: editing the chat as the GM
arguments:
  ops: "The operations, in order, each an object that names its `op`: set {entity, field, value}; add {entity, field, delta}; link {rel, from, to, fields?, until?}; unlink {rel, from, to}; move {entity, to: place}; put {entity, into: entity or null}; adjust {account, cents} (money in or out, against a correction); stage {track, to}; entity {entity, tier?, agent?, levels?}; classify {entity, class, tags}; life {entity, to?, tell?}; spawn {kind, name, id?, tier?, place?, agent?}; despawn {entity}; restore {entity}; effect {effect, args}; feed {section, to}; item, place and org operations as the GM page makes them. The ids come from gm_read."
  tell: "True to tell the next turn's Author of the edit, false not to. Left out, the choice the user has made for this kind of edit."
---
Makes the GM page's edits in this chat as the user's own act: the operations are all applied, or none, as one edit, with the id that takes it back, which the answer gives. A locked field may be written; what the world's rules advise against is applied past, and said. It changes the chat's world as it stands now; the next turn is told of it. Money is in minor units (2500 is 25.00). Edits of characters' routines are gm_routine_change. A character's mind, memories and knowledge are no part of the GM page: they are its record, on the Cast page. Read the ids with gm_read first, and say exactly what was changed and how it is taken back.
