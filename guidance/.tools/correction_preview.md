---
description: When to use correction_preview and what each argument means.
doing: checking what a correction could affect
arguments:
  selected: Set this to true by itself to inspect the record the user selected with this message.
  ref: For a record named by id, copy its evidence id. Leave this out with selected.
  rev: Give the exact revision with ref, even if a newer revision exists.
  cursor: When continuing a read by id, copy next from the preceding result. Keep the original ref and rev.
---
Check what depends on a recorded revision without changing the story. When the user asks about a record selected on the page, call correction_preview once with {"selected":true}. The selection belongs to this message alone. Explain what the visible links show. If the selection is unavailable, ask the user to select the record again.

For a read by id, keep the same ref and rev throughout. Each page shows one focus and its path from the source. Follow the links you need to answer the user's question. Say where the record ends or where a link is missing.

Separate direct uses, excerpts and things derived from them from independent support and possible matches. Check notes that could bring a disputed detail back. Report which writers are active or still owe work and what reached them. An offer alone does not show receipt. If coverage is uncertain or the walk was cut short, say what remains unknown. A correction still needs the user's instructions.
