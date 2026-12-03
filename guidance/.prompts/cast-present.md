---
description: Who is with a character now, as their own session is given it at each stretch (the `present` of `cast:self`), in the second person - each person the scene places with them, by the name the scene gives them and their casting where they are cast, with what the character can see of them as the world holds them - the state they seem to be in when it is not alive and well (as far as the character knows it), each of their fields the world lets the character see, and the things on them the character can see. Someone there whom the character does not know is a stranger - given without a name or a casting, by their description where anyone who sees them sees it, the state they seem to be in, and what can be seen on them. Someone the world hides from the character is not listed, and nothing of anyone's mind or record is given here, whatever this layout says. When none of the views they are given has anything in it, the none part says so. It lays out what the scene and the world hold; it asks for nothing.
---
{{#name}}
### Who is here with you
{{/name}}
{{#none}}

Nobody else is here.
{{/none}}
{{#present.items}}

{{#stranger}}Someone you do not know{{/stranger}}{{who}}{{#as}} ({{as}}){{/as}}{{#reads}} {{reads}}{{/reads}}
{{#seen.items}}
- {{label}}: {{value}}
{{/seen.items}}
{{#on}}
- On them: {{on}}
{{/on}}
{{/present.items}}
