---
description: The sentences the Assistant's worlds tools answer with (worlds_list, starters_list, world_create, world_import, world_export, world_draft_read, world_draft_edit, world_check, world_changes, world_draft_commit, world_draft_discard, world_draft_restore, world_delete, world_chats, world_attach, chat_upgrade, chat_upgrade_undo the build_job tools, world_profile_apply, world_shipped_take, world_sheet_preview, world_updates, draft_things and draft_character). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
worlds_listed: {{n}} {{#one}}world{{/one}}{{^one}}worlds{{/one}}, by name; the data gives each with its id, head and revisions.
worlds_none: The user has no world yet.
starters_listed: {{n}} {{#one}}starter world{{/one}}{{^one}}starter worlds{{/one}}; world_create takes one by its id.
world_created: The world {{name}} ({{world}}) is made{{#starter}} from the starter{{/starter}}, at its first revision {{revision}}. No chat plays it until it is attached.
world_imported: The world {{name}} ({{world}}) is brought in at its first revision {{revision}}.{{#anyReview}} {{review}} warnings to review are in the data.{{/anyReview}} No chat plays it until it is attached.
file_needed: Nothing was imported: give the world file as a JSON object in file.
world_exported: The export file of {{world}}, characters {{from}} to {{to}} of {{size}}{{#more}}: read on from {{to}} as offset{{/more}}{{^more}}: that is the whole of it{{/more}}.
draft_read: The draft of {{world}} is at version {{version}}{{#stored}}, a stored draft{{/stored}}{{^stored}}, the same as the head{{/stored}}{{#behind}}; the head has moved on since it began{{/behind}}. Its checks are in the data.
ops_needed: Nothing was changed: give ops as a list of patch operations, each an object with op and path.
draft_moved: The draft of {{world}} has moved on: it is at version {{version}} now, and nothing of the write was kept. Its state is in the data; read what changed, and write again on it.
draft_edited: The draft of {{world}} took the patch of {{n}} {{#one}}operation{{/one}}{{^one}}operations{{/one}}, and is at version {{version}}. Its checks are in the data.
draft_discarded: The draft of {{world}} is discarded: the world is at its head again, at version {{version}}.
draft_restored: The revision {{revision}} of {{world}} is in the draft, at version {{version}}. Its checks are in the data.
world_checked: The {{of}} of {{world}} has {{errors}} errors, {{warnings}} warnings and {{info}} notes; the issues are in the data.
world_changes: What the draft of {{world}} changes against the head, or what the two versions you named differ by, is in the data, part by part.
commit_blocked: The draft of {{world}} was not committed. {{why}} What blocks it is in the data.
world_committed: The draft of {{world}} is committed as revision {{revision}}, its head now. A chat plays it only when it is moved on.
world_deleted: The world {{world}} is deleted, with its draft and its revisions; the worlds that are left are in the data.
chats_none_chat: No world is played in the chat {{chat}}: it plays none, or RPE holds no such chat.{{#anyUnreadable}} Not listed: {{#oneUnreadable}}1 chat that plays {{/oneUnreadable}}{{^oneUnreadable}}{{unreadable}} chats that play {{/oneUnreadable}}{{#world}}it{{/world}}{{^world}}a world{{/world}} by RPE's record, because RPE cannot read {{#oneUnreadable}}its state{{/oneUnreadable}}{{^oneUnreadable}}their state{{/oneUnreadable}}; the ids are under `unreadable`.{{/anyUnreadable}}
chats_none_world: No chat plays the world {{world}}.{{#anyUnreadable}} Not listed: {{#oneUnreadable}}1 chat that plays {{/oneUnreadable}}{{^oneUnreadable}}{{unreadable}} chats that play {{/oneUnreadable}}{{#world}}it{{/world}}{{^world}}a world{{/world}} by RPE's record, because RPE cannot read {{#oneUnreadable}}its state{{/oneUnreadable}}{{^oneUnreadable}}their state{{/oneUnreadable}}; the ids are under `unreadable`.{{/anyUnreadable}}
chats_none_all: No chat plays any of the user's worlds.{{#anyUnreadable}} Not listed: {{#oneUnreadable}}1 chat that plays {{/oneUnreadable}}{{^oneUnreadable}}{{unreadable}} chats that play {{/oneUnreadable}}{{#world}}it{{/world}}{{^world}}a world{{/world}} by RPE's record, because RPE cannot read {{#oneUnreadable}}its state{{/oneUnreadable}}{{^oneUnreadable}}their state{{/oneUnreadable}}; the ids are under `unreadable`.{{/anyUnreadable}}
chats_of_chat: The chat {{chat}} plays the world {{name}} ({{worldId}}){{#anyBehind}}, an older revision than its head{{/anyBehind}}; the data gives the revision it plays and the head.{{#anyUnreadable}} Not listed: {{#oneUnreadable}}1 chat that plays {{/oneUnreadable}}{{^oneUnreadable}}{{unreadable}} chats that play {{/oneUnreadable}}{{#world}}it{{/world}}{{^world}}a world{{/world}} by RPE's record, because RPE cannot read {{#oneUnreadable}}its state{{/oneUnreadable}}{{^oneUnreadable}}their state{{/oneUnreadable}}; the ids are under `unreadable`.{{/anyUnreadable}}
chats_of_world: {{n}} {{#one}}chat plays{{/one}}{{^one}}chats play{{/one}} the world {{name}} ({{world}}){{#anyBehind}}, {{behind}} of them on an older revision than its head{{/anyBehind}}; the data gives each.{{#anyUnreadable}} Not listed: {{#oneUnreadable}}1 chat that plays {{/oneUnreadable}}{{^oneUnreadable}}{{unreadable}} chats that play {{/oneUnreadable}}{{#world}}it{{/world}}{{^world}}a world{{/world}} by RPE's record, because RPE cannot read {{#oneUnreadable}}its state{{/oneUnreadable}}{{^oneUnreadable}}their state{{/oneUnreadable}}; the ids are under `unreadable`.{{/anyUnreadable}}
chats_of_all: {{n}} {{#one}}chat plays{{/one}}{{^one}}chats play{{/one}} {{worlds}} of the user's worlds, all of them listed once with the world each plays; the data's `worlds` says how many play each world, and {{n}} is the total of those.{{#anyBehind}} {{behind}} play an older revision than their world's head.{{/anyBehind}}{{#anyUnreadable}} Not listed: {{#oneUnreadable}}1 chat that plays {{/oneUnreadable}}{{^oneUnreadable}}{{unreadable}} chats that play {{/oneUnreadable}}{{#world}}it{{/world}}{{^world}}a world{{/world}} by RPE's record, because RPE cannot read {{#oneUnreadable}}its state{{/oneUnreadable}}{{^oneUnreadable}}their state{{/oneUnreadable}}; the ids are under `unreadable`.{{/anyUnreadable}}
world_attached: The world {{world}} is attached to the chat {{chat}} at revision {{revision}}, from its next turn{{#waiting}} (a turn runs now, so the next is the first to play it){{/waiting}}.
world_not_attached: The world {{world}} was not attached to the chat {{chat}}: where it stands is in the data.
chat_plays_none: The chat {{chat}} plays no world, so there is no revision to move it to: name one with to, or attach a world first.
chat_upgrade_preview: What moving the chat {{chat}} to revision {{to}} would bring in is in the data, change by change, each with its default. Nothing was changed.
chat_upgraded: The chat {{chat}} is moved to revision {{revision}} from its next turn{{#waiting}} (a turn runs now and keeps what it started with){{/waiting}}{{^applied}}; it took no effect{{/applied}}. The data gives the id chat_upgrade_undo takes.
chat_upgrade_not_undone: The upgrade of the chat {{chat}} was not taken back: {{words}}
chat_upgrade_undone: The upgrade of the chat {{chat}} is taken back: it goes to the revision it came from, from its next turn.
world_not_named: No world is named, and this thread's chat plays none: name one with world.
chat_not_named: No chat is named, and this thread belongs to none: name one with chat.
job_kind_unknown: There is no job {{kind}}. The jobs are import_lore, index_text, refine, describe_map, propose_routines, playtest and check_world.
job_started: The job {{job}} ({{kind}}) is started on {{world}}; it runs on, and build_jobs_list shows its progress. It writes nothing into the world until its proposals are applied.
jobs_none: {{world}} keeps no Build job.
jobs_listed: {{n}} Build {{#one}}job{{/one}}{{^one}}jobs{{/one}} of {{world}}, oldest first; the data gives each.
job_not_found: {{world}} keeps no job {{job}}; build_jobs_list lists what it keeps. A job that ended is kept with the last few, and one dismissed is gone.
job_bad_pointer: The pointer {{at}} cannot be read: {{why}}
job_nothing_at: The job holds nothing at {{at}}.
job_read: The job {{job}} ({{kind}}) is {{status}}; what you asked of it is in the data.
job_outline: What the job holds at {{at}} is {{size}} characters, more than one answer holds: the data gives its outline; read further into it with a pointer, or in pieces with offset.
job_piece: Characters {{from}} to {{to}} of {{size}}; the data gives where to read on.
job_running: The job {{job}} is still running ({{percent}}% done): apply its proposals once it ends.
job_proposes_nothing: The job {{job}} ({{kind}}) proposes nothing to apply; build_job_read gives what it found.
proposal_unknown: The job {{job}} has no proposal {{unknown}}; its proposals are in the data. Nothing was applied.
proposals_none_left: {{#problems}}Every proposal of the job {{job}} has problems; name the ones the user accepts anyway with proposals.{{/problems}}{{^problems}}The job {{job}} has no proposals left to apply.{{/problems}} Nothing was applied.
job_applied: {{n}} {{#one}}proposal{{/one}}{{^one}}proposals{{/one}} of the job {{job}} {{#one}}is{{/one}}{{^one}}are{{/one}} in the draft of {{world}}. It is not the head until it is committed. Its checks are in the data.
job_cancelled: The job {{job}} is cancelled; what it proposed by then stays with it.
job_dismissed: The job {{job}} is forgotten, with its result.
profile_needed: Nothing was changed: give profile, the ruleset profile's id.
profile_applied: The profile {{profile}} is brought into the draft of {{world}}, which now stands at version {{version}}. The data gives where the draft stands and its checks.
tables_needed: Nothing was changed: give tables, the ids of the data tables to take.
shipped_taken: The shipped version of {{n}} {{#one}}data table is{{/one}}{{^one}}data tables are{{/one}} taken into the draft of {{world}}, which now stands at version {{version}}.
ruleset_needed: Nothing was read: give ruleset, the unsaved ruleset as an object.
sheet_read: The sheet of {{world}}'s draft with that ruleset{{#at}} (at {{at}}){{/at}} is in the data; nothing was saved.
updates_read: The data tables this build ships newer than {{world}}'s{{#at}} (at {{at}}){{/at}} are in the data.
things_needs_words: Nothing was read: give words, the words to find.
things_needs_entity: Nothing was read: give entity, the id of the {{of}}.
things_of_unknown: Nothing was read: of is list, types, find, thing or person, not {{of}}.
draft_things_read: The things of {{world}}'s draft ({{of}}){{#at}} (at {{at}}){{/at}} are in the data.
character_needed: Nothing was read: give entity, the character's id.
draft_character_read: The character {{entity}} of {{world}}'s draft{{#at}} (at {{at}}){{/at}} is in the data.
read_outline: What is at {{#at}}{{at}}{{/at}}{{^at}}the top{{/at}} is {{size}} characters, more than one answer holds: the data gives its outline; read further into it with `at`, or in pieces with `offset`.
read_piece: Characters {{from}} to {{to}} of {{size}}; the data gives where to read on.
read_bad_pointer: The pointer {{at}} cannot be read: {{why}}
read_nothing_at: The answer holds nothing at {{at}}.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to reach the worlds here, so nothing was done.
