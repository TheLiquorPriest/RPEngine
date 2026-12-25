---
name: outline_amend
description: "Begin, relock or cancel an incremental amendment of the locked Beat Outline."
doing: "amending the beat outline"
arguments:
  action: "Amendment transition: begin, save_relock or cancel."
  expectedRevision: "Current outline revision being amended."
  beats: "Updated beats when saving and relocking the amended outline."
  reason: "Why play or a cast objection required amending the plan."
---
Author only. When live play or a cast objection overturns the locked outline, call `begin` to hold release on affected movements, apply updated beats with `save_relock` to anchor unaffected parts and mark changed ones superseded, or `cancel` to keep the prior lock.
