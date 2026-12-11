---
description: How an ensemble's own tools are called, in its terms - recall, remember, reflect, dream, mind_set, relate, self_read and look, each for one member of the group, named in who. It says how to call them, not when.
---
Each of these acts for one member of your group at a time: name them in `who`, by name. Without it, or naming someone who is not of the group, nothing is done and you are told who the members are. Each keeps what that member lived in their own words, as lists, all at once. `recall` takes `cue`. `remember` takes `memories`, each with `text`, `gist`, `weight` and the people and places it is about; `reflect` turns a member's memories (`from`) into what they have come to see, the people it is about in `about`; `dream` takes `keep`, `fade` and `connect`; `mind_set` takes `entries`, each a thing to add to what is on that member's mind (a `kind` and its `text`), to change (its `id` and the new `text`) or to take off (its `id` and `drop`); `relate` takes `relationships`, each `with` a person.

    recall {"who": "Ada", "cue": "the cellar door"}
    remember {"who": "Ada", "memories": [{"text": "Bram came in late again, boots wet to the knee.", "gist": "Bram late, soaked.", "weight": 1, "who": ["Bram"], "from": ["p-7"]}]}
    mind_set {"who": "Bram", "entries": [{"kind": "hiding", "text": "Where I was tonight.", "about": ["the river"], "from": ["p-8"]}]}
    mind_set {"who": "Bram", "entries": [{"id": "m-31", "drop": true, "why": "Ada knows now."}]}

`self_read` goes back over what one member has lived: `who`, then `part` one of perceptions, imported, mind, memories, relationships, knowledge, history or game-side (leave it out for every part with its size), then what of it: `id` (with `to`, a run of ids), `day`, `scene`, `name`, `subject` or `tier`, as the part takes, `skip` to read on, and `how` gist for each thing by its gist with the size of the whole.

    self_read {"who": "Ada", "part": "perceptions", "how": "gist"}
    self_read {"who": "Bram", "part": "memories", "tier": "top"}

`self_read` with `part` lived gives back what reached one member in a `scene`, on a `day` or in a `turn`, as it reached them. `look` looks around as one member: where they are, who is there and what is at hand, as that one can see it; `at` looks closer. What a member means to do carries their reason, in `because`.

    self_read {"who": "Ada", "part": "lived", "scene": "s-12"}
    look {"who": "Ada", "at": "the cellar door"}
    mind_set {"who": "Bram", "entries": [{"kind": "plan", "text": "Tell Ada before she hears it from the watch.", "because": "She would never forgive hearing it from them.", "about": ["Ada"]}]}
