---
description: gm_marker as the model is told it - what the tool does, and what each of its arguments is.
doing: changing how the chat plays
arguments:
  kind: "level (how closely a part of life is worked out, for everyone), cap (the most one band of people gets in a part of life), claims (what something the player adds that the world does not have becomes), claims-world (give the claims back to the world's), checks (when a check rolls and when a failed try may be tried again), checks-world (give the checks back to the world's)."
  domain: "level and cap: the part of life."
  band: "cap: principal, supporting or background."
  to: "level and cap: the level, 0 to 4."
  mode: "claims: real, ask or hold."
  capped: "claims: whether what is added is held to the caps."
  when: "checks: every, risky, marked or never."
  riskyAt: "checks: the share from which a try is risky, 0 to 1."
  trivialAt: "checks: the share up to which a try is trivial, 0 to 1, or null for none."
  impossibleAt: "checks: the share from which a try is impossible, 0 to 1, or null for none."
  retry: "checks: free, changed or once."
  retryAfter: "checks: minutes before a failed try may be tried again."
---
Changes how this chat plays from its latest message on, as the user's own edit, as the GM page's own values do: how closely each part of life is worked out, what an addition becomes, and when checks roll. It is a marker over nothing already recorded, with the id that takes it back, which the answer gives. A level under the floor the world's ruleset sets is refused in words. Read how the chat plays now with gm_read, part own_values.
