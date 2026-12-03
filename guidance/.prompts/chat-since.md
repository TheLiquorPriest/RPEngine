---
description: The chat's messages since a head of the company last worked, as its standing session is given it at each stretch (chat:since). Turn by turn, oldest first, each message as saved with its number and who wrote it, the player's marked; a hidden message is marked, and one the chat does not let agents read is listed without its text. On the turn the session last worked in, only its reply, where it went out after. On a session's first stretch, and for an agent that is no session, it is the messages since the open scene began (with no scene open, this turn's). The newest turns are whole, as far as the setting briefing.sessionSinceTokens holds; each older turn is one line, with the messages chat_read reads. It lays the messages out; it asks for nothing.
---
### {{#since}}The chat since you last worked{{/since}}{{#scene}}The chat since this scene began{{/scene}}{{#now}}The chat this turn{{/now}}
{{#none}}

No message has been written.
{{/none}}
{{#older}}
- Turn {{turn}}{{#open}}, this turn{{/open}}{{^open}}, message {{message}}{{/open}}: {{count}} {{#one}}message{{/one}}{{^one}}messages{{/one}}. chat_read from {{from}} to {{to}} reads them.
{{/older}}
{{#earlier}}

The newest turns, whole:
{{/earlier}}
{{#turns}}

#### Turn {{turn}}{{#open}}, this turn{{/open}}{{^open}}, message {{message}}{{/open}}
{{#messages}}

[{{n}}] {{name}}{{#player}} (the player){{/player}}{{#hidden}} (hidden){{/hidden}}{{#summarized}} (summarized){{/summarized}}:
{{#text}}
{{text}}
{{/text}}
{{#unread}}
Its text is not read: the chat does not let agents read hidden messages.
{{/unread}}
{{/messages}}
{{/turns}}
