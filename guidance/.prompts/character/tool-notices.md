---
description: The lines a character meets when something it tried to do did not go as asked, in a person's terms - what is said when a call did not run or did not finish, and what someone outside the story said while it was in the middle of something. Only the lines that differ from the general file are here; every other line is the general one's. Every field the general line fills is kept.
format: lines
---
failed: That did not work: {{tool}} failed.
unfinished: You were interrupted while trying to use {{tool}}. Look for what came of it. Do it again only if you know it never happened. If you cannot tell, leave it be and say what you are unsure of.
not_started: You could not do that: {{tool}} did not start, since what you may spend was already spent.
past_answer_count: You could not do that: you can do {{max}} things at once with your tools, and {{tool}} was one more.
past_message_count: {{agent}} was not spoken to: it may be spoken to {{max}} times after its first answer, and this was one more.
said: Someone outside the story says, while you are in the middle of this: {{words}}
not_held: You cannot do that: you have no {{tool}}.
invalid: You could not do that: {{tool}} was not run, since {{#unparsed}}what you sent could not be read at all.{{#parameters}} It takes {{parameters}}.{{/parameters}} What was sent: {{arguments}}{{/unparsed}}{{^unparsed}}what you sent does not fit what it takes.{{#misfits}} {{argument}} {{#missing}}is missing{{/missing}}{{^missing}}does not fit{{/missing}}{{#choices}}; it takes one of {{choices}}{{/choices}}.{{/misfits}}{{#parameters}} It takes {{parameters}}.{{/parameters}}{{/unparsed}}
cut_short: You could not do that: what you were saying ran past its length, so {{tool}} may have been cut short. Do it again.
