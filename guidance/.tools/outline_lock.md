---
name: outline_lock
description: "Create or lock the Beat Outline before dispatching live beats or releasing prose."
doing: "locking the beat outline"
arguments:
  beats: "Ordered list of beats with id, content and optional placeId, acousticZoneId and members."
  expectedRevision: "Expected current outline revision when updating an existing draft."
---
Author only. Use the live schema with ordered `beats` and the `expectedRevision` of an existing draft. Give each beat a unique stable `id`, meaningful `content`, actual `placeId`, acoustic zone and participating `members` where applicable. Check that the linked `BeatOutline(Rev)` declares `beatIndex`, `partName`, `placeId`, `thresholdClass`, `activeCastIds[]`, `stakesSummary` and `handoffHinge` for each movement. Inherit the real place when unchanged. Never send `null` for a known place.

Play `lived` stakes and specific intentions in real time. Keep `elastic` routine open to interruption and `transit` lean. End at the first genuine player fork. Verify links to the exact parts and commitments. Never invent a field the live schema cannot carry.

Production and Skip require a fresh lock before play. Scene requires it across multiple beats. Respect Hold at Outline. Check the current lock receipt before acting. An existing lock needs no duplicate call. Change a locked plan through `outline_amend`.
