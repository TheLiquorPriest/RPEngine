---
description: How the skills in force are laid out for a character's own agent, in the character's terms. The list gives each skill listed for them by its name and its description, as things they know how to do and can bring to mind with skill_load. The loaded block gives the whole text of each skill that is always before them, and of each a rule puts before them. Given only while there is something to give.
---
{{#listed}}
## Things you know how to do

You can bring any of these to mind when you need it: skill_load, with its name, gives you the whole of it.

{{/listed}}
{{#skills}}
- {{name}}: {{description}}
{{/skills}}
{{#loaded}}

## What you know of {{name}}

{{body}}
{{/loaded}}
