---
name: outline_lock
description: "Create or lock the Beat Outline before dispatching live beats or releasing prose."
doing: "locking the beat outline"
arguments:
  beats: "Ordered list of beats with id, content and optional placeId, acousticZoneId and members."
  expectedRevision: "Expected current outline revision when updating an existing draft."
---
Author only. Lock the current Beat Outline revision before live play begins or before releasing prose when the active workflow requires a locked outline.
