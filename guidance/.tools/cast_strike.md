---
description: cast_strike as the model is told it - what the tool does, and what each of its arguments is.
doing: striking an entry of a character's record
arguments:
  who: "The character, by name or id."
  id: "The entry's id, as cast_read gives it on the character's record."
  struck: "true (the default) strikes the entry; false takes its strike back."
  why: "With a strike, why, in the user's words where they said."
---
Strikes an entry of a character's record, or takes its strike back, as the user's own change the Cast page makes: a struck entry is no longer read by the character's agent, and the Author is told of it in the next briefing. A struck perception strikes the knowledge it gave, and struck knowledge lets go each secret that no other knowledge of the character still gives; taking the strike back stands them again, and the answer says what stayed struck and why. Nothing is erased: the entry stays on the record, struck, and this call with `struck` false stands it again. A casting is set with cast_pin, not struck. It takes out of what a character remembers or knows, so ask the user first, naming the entry and the character, and call this once they have said yes.
