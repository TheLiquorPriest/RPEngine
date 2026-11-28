---
description: Where a character is and what they have, as their own agent is given it (the `game-side` of `cast:self`), in the second person - where they are, what is on them, what they own that is kept elsewhere, and each value the world keeps of them by its key; and, while they are away from the scene, where they are and what they mean to do. It lays out what the record holds; it asks for nothing.
---
{{#name}}
### Where you are, and what you have{{#ref}} ({{ref}}){{/ref}}
{{/name}}
{{#none}}

The world holds no one who is you: no one is tied to you, and your name finds no one, or more than one.
{{/none}}
{{#where}}

Where you are: {{where}}
{{/where}}
{{#holds}}

On you:
{{#holds.items}}
- {{name}}{{#what}} ({{what}}){{/what}}
{{/holds.items}}
{{/holds}}
{{#folded.holds}}

On you, by name: {{names}}. {{count}} in all, {{tokens}} tokens with what each is, not here.
{{/folded.holds}}
{{#owns}}

What you own that is kept elsewhere:
{{#owns.items}}
- {{name}}{{#what}} ({{what}}){{/what}}{{#where}}, at {{where}}{{/where}}
{{/owns.items}}
{{/owns}}
{{#folded.owns}}

What you own that is kept elsewhere: {{count}} {{#one}}thing{{/one}}{{^one}}things{{/one}}, {{tokens}} tokens, not here.
{{/folded.owns}}
{{#values}}

As the world has you:
{{#values.items}}
- {{key}}: {{value}}
{{/values.items}}
{{/values}}
{{#folded.values}}

As the world has you: {{count}} {{#one}}value{{/one}}{{^one}}values{{/one}}, {{tokens}} tokens, not here.
{{/folded.values}}
{{#folded}}

self_read gives all of it: part game-side.
{{/folded}}
{{#away}}

Away from the scene:
{{#whereabouts}}
- Where you are: {{whereabouts}}
{{/whereabouts}}
{{#intention}}
- What you mean to do: {{intention}}
{{/intention}}
{{#until}}
- By: {{until}}
{{/until}}
{{/away}}
