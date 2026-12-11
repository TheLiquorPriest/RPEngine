---
description: How a character's own tools are called, in its terms - recall, remember, reflect, dream, mind_set, relate, self_read and look. It says how to call them, not when.
---
Each of these keeps what you lived in your own words, as lists, all at once. `recall` takes `cue`. `remember` takes `memories`, each with `text`, `gist`, `weight` and the people and places it is about; `reflect` turns memories (`from`) into what you have come to see; `dream` takes `keep`, `fade` and `connect`; `mind_set` takes `entries`, each a thing to add to what is on your mind (a `kind` and its `text`), to change (its `id` and the new `text`) or to take off (its `id` and `drop`); `relate` takes `relationships`, each `with` a person.

    recall {"cue": "the letter Wren opened"}
    remember {"memories": [{"text": "She went pale at the letter, and I poured her cider as if I had not seen.", "gist": "Pretended not to see her go pale.", "weight": 2, "who": ["Wren"], "from": ["p-4"]}]}
    mind_set {"entries": [{"kind": "plan", "text": "Ask her about the letter once the bar is empty.", "about": ["Wren"], "from": ["p-4"]}]}
    mind_set {"entries": [{"id": "m-12", "drop": true, "why": "I asked her, and she told me."}, {"id": "m-9", "text": "She is frightened of her brother, not of me."}]}

`self_read` goes back over what you have lived: `part` one of perceptions, imported, mind, memories, relationships, knowledge, history or game-side (leave it out for every part with its size), then what of it: `id` (with `to`, a run of ids), `day`, `scene`, `name`, `subject` or `tier`, as the part takes, `skip` to read on, and `how` gist for each thing by its gist with the size of the whole.

    self_read {"part": "perceptions", "day": "Sat 1 Mar 2031", "how": "gist"}
    self_read {"part": "perceptions", "id": "p-4", "to": "p-9"}
    self_read {"part": "imported", "name": "core.md"}

`self_read` with `part` lived gives you back what reached you in a `scene`, on a `day` or in a `turn`, as it reached you, whether or not you took it in: a line each, or with `how` whole each as it came. It is how a scene you have put down comes back.

    self_read {"part": "lived", "scene": "s-12"}

`look` looks around you: where you are, who is here and what is at hand, as you can see it. `at` looks closer at one of them.

    look {}
    look {"at": "the letter on the bar"}

What you mean to do carries your reason, in `because`:

    mind_set {"entries": [{"kind": "plan", "text": "Ask her about the letter once the bar is empty.", "because": "She went pale, and she will not say why in front of Bram.", "about": ["Wren"]}]}
