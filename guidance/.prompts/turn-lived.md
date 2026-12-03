---
description: The layout of who lived the turn a revision's run revises, as it is given by name (turn:lived) and in the request that asks the revision. Each session with a stretch recorded under that turn, by the key it is spoken to by, with how many stretches; and each character the turn's record touched, by name and the key of its session. It lays them out; it asks for nothing.
---
## Who lived turn {{turn}}
{{#sessions}}
- @{{key}}: {{stretches}} stretch(es) under that turn
{{/sessions}}
{{#characters}}
- {{name}}, whose record it touched: @{{key}}
{{/characters}}
{{#none}}

No session worked under that turn, and its record touched no character.
{{/none}}
