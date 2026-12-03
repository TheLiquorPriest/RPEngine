---
description: Who is with a member of an ensemble's group now, as the ensemble is given it at each stretch (the `present` of cast:members), under their name - each person the scene places with them, by the name the scene gives them and their casting where they are cast, with what that member can see of them as the world holds them. Someone there whom the member does not know is a stranger, given without a name or a casting. It lays out what the record holds; it asks for nothing.
---
{{#name}}
### Who is here with {{name}}
{{/name}}
{{#none}}

Nobody else is here.
{{/none}}
{{#present.items}}

{{#stranger}}Someone {{name}} does not know{{/stranger}}{{who}}{{#as}} ({{as}}){{/as}}{{#reads}} {{reads}}{{/reads}}
{{#seen.items}}
- {{label}}: {{value}}
{{/seen.items}}
{{#on}}
- On them: {{on}}
{{/on}}
{{/present.items}}
