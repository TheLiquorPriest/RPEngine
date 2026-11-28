---
description: The sentences the Assistant's rule tools answer with (rules_list, rule_facts, rule_firings, rule_test, rule_switch). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
rules_listed: {{n}} {{#one}}rule{{/one}}{{^one}}rules{{/one}}, each with whether it is in force and, where it is not, why.
rules_none: No rule is in the stack.
facts_listed: {{n}} {{#one}}fact{{/one}}{{^one}}facts{{/one}} a trigger can name{{#valued}}, each with its value in this chat where RPE counts it{{/valued}}{{^valued}}; no chat is named, so no value is given{{/valued}}.
firings_listed: {{n}} {{#one}}firing{{/one}}{{^one}}firings{{/one}}, newest first{{#more}}; `next` is the cursor of the older ones{{/more}}.
firings_none: No rule has fired in this chat{{#named}} by the name {{rule}}{{/named}}.
rule_fired: {{rule}} would have fired on turn {{turn}}; what matched is in the data.
rule_not_fired: {{rule}} would not have fired on turn {{turn}}.
turn_joined: Turn {{turn}} was joined to turn {{joined}}: test the rule against turn {{joined}}.
switch_level: A rule is switched at the chat's level or the global one, not the {{level}} level: name the level chat or global.
rule_switched_on: {{rule}} is switched on at the {{level}} level.
rule_switched_off: {{rule}} is switched off at the {{level}} level.
rule_still_out: {{rule}} is still not in force: {{why}}.
rule_still_in: {{rule}} is still in force: it is on at another level.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to switch a rule here, so nothing was done.
