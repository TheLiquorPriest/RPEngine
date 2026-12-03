---
description: memory_free as the model is told it - what the tool does, and what each of its arguments is.
doing: freeing RPE's memory
---
Frees what RPE's memory can give back now, as "Free what can be freed now" on the Runtime page does: one full collection of the engine's heap, with the memory outside it freed too. No turn, job, chat or file is touched by it. Call it on the user's word alone: when they ask for it, or once you have told them why you would and they have said yes. It answers with the process's figures in bytes before and after (what it holds, the engine's heap, what the heap's objects own outside it, and what the allocator holds) and how long the collection took: where they fall far, the engine was slow to collect what nothing held; where they do not, something holds the memory, and service_status gives what RPE keeps that grows with play.
