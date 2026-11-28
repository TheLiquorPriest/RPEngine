---
description: How the Assistant's rule tools are called - rules_list, rule_facts, rule_firings, rule_test and rule_switch. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The rulefiles family is the Rules page: the rules of a stack, the facts their triggers can name, the log of firings, a rule tried on a past turn, and a rule switched on or off. rules_list gives every rule and whether it is in force. rule_facts gives the facts a trigger can name, with their values in a chat. rule_test tries a rule on a turn already played and writes nothing. rule_firings is the log of the rules that fired. rule_switch switches one on or off at the chat's level or the global one. A rule's file, and `hooks.yml`, are the user's own files, written with the files tools, not here.

    tool_use {"name": "rules_list", "args": {}}
    tool_use {"name": "rule_test", "args": {"rule": "keep-the-ledger", "turn": "turn-1"}}
