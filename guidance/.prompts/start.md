---
description: The layout of the Author’s start, laid before it at each turn (turn:start). It shows the message and how it came, the last reply where the Author’s own work no longer holds it, and any references for this turn’s outline. It gives a line for each change since the last stretch and says how far the player’s understudy goes. It shows new and changed lore in full and gives a line for each other entry in play. For each thing left out it gives the size and the call that brings it. Each part appears only when there is something to show. Take a part out and it is no longer shown. It lays things out and asks for nothing.
---
# This turn

{{#turn}}
- This turn: {{turn.kind}}{{#turn.speaker}}, replying as {{turn.speaker}}{{/turn.speaker}}{{#turn.story_time}}. Story time: {{turn.story_time}}{{/turn.story_time}}.
{{/turn}}
{{#turn_facts}}
{{turn_facts}}
{{/turn_facts}}
{{#workflow_asked}}
- The player chose the workflow `{{workflow_asked}}` in the composer.
{{/workflow_asked}}
{{#press}}
- The message came from a press: {{press}}.
{{/press}}
{{#regenerate_words}}
- The player gave these words with the regenerate: {{regenerate_words}}
{{/regenerate_words}}
{{#asked}}
- The player asked for: {{.}}
{{/asked}}
{{#previous.run.stopped}}
- The last turn's work was still going when this one began. What it had recorded is kept, and what it still owes is listed below.
{{/previous.run.stopped}}
{{#prefill}}

The reply already begins with these words. The chat application puts them in front of whatever is written:

{{prefill}}
{{/prefill}}
{{#message}}

## The player's message

{{message}}
{{/message}}
{{#last_reply}}

## The last reply, as it went out

{{last_reply}}
{{/last_reply}}
{{#outline_refs}}

## References for this turn’s outline

{{outline_refs}}
{{/outline_refs}}
{{#since}}

## Since your last work
{{#since.lanes}}

How each lane ended its last close:
{{#lines}}
- {{lane}}: {{line}}
{{/lines}}
{{/since.lanes}}
{{#since.owed}}

Still owed by earlier turns:
{{#lines}}
- Turn {{turn}}, {{lane}}: {{what}}{{#behind}}. Its record is {{behind}} {{#one}}reply{{/one}}{{^one}}replies{{/one}} behind{{/behind}}.
{{/lines}}
{{/since.owed}}
{{#since.ended}}

Work that ended:
{{#lines}}
- {{what}}{{#by}} ({{by}}){{/by}}: {{state}}{{#report}}. Its last words: {{report}}{{/report}}{{#read}} ({{read}} reads it whole){{/read}}
{{/lines}}
{{/since.ended}}
{{#since.items}}

What else happened:
{{#lines}}
- {{.}}
{{/lines}}
{{/since.items}}
{{#since.situations}}

This turn is not an ordinary one:
{{#lines}}
- `{{situation}}`: the workflow `{{workflow}}` says how such a turn is taken{{#given}}, and is laid before you whole{{/given}}{{^given}}; `workflow` loads it{{/given}}.
{{/lines}}
{{/since.situations}}
{{/since}}
{{#understudy}}

## The player's character

{{#off}}
- The player's setting for their understudy is off (cast.understudy): their character is their words alone. Where play would need more of them, the beat stops there and the reply ends on that moment.
{{/off}}
{{#mind}}
- The player's setting for their understudy is mind (cast.understudy): it keeps their character's mind, memories and how they regard people, and never speaks or acts for them. Where play would need more of them, the beat stops there and the reply ends on that moment.
{{/mind}}
{{#spirit}}
- The player's setting for their understudy is spirit (cast.understudy): it keeps their character's mind, and plays them where a beat needs more of them than the message gives, in the spirit of what the player wrote. The reply does not stop for it.
{{/spirit}}
{{#free}}
- The player's setting for their understudy is free (cast.understudy): it keeps their character's mind, plays them where a beat needs more of them than the message gives, and plays them as any principal where the player leaves a span open.
{{/free}}
{{#first}}
- This is the first turn under this setting. The player has been shown what it does, and what each other value would do in its place.
{{/first}}
{{/understudy}}
{{#settings}}

## The player's settings that bear on this turn
{{#ask_at_outline}}
- The player wants to see the locked outline in Production and answer before play.
{{/ask_at_outline}}

{{#parts_at_once}}
- Parts of one reply may be written at once, up to {{parts_at_once}} (reply.partsAtOnce).
{{/parts_at_once}}
{{#release_parts}}
- A reply may be released part by part, in order (reply.releaseParts).
{{/release_parts}}
{{#engine_off}}
- The engine's side is switched off by the player's own setting (the engine lane's writes are at Never): nothing is staged, promised or delivered this turn, and nobody is asked to.
{{/engine_off}}
{{#engine_confirm}}
- The engine lane's writes are at Confirm: the player is asked once for this turn's staging, and it is shown with the turn.
{{/engine_confirm}}
{{#story_off}}
- The story's record is switched off by the player's own setting (the story lane's writes are at Never): nothing is recorded of this turn.
{{/story_off}}
{{#line_off}}
- Direct one-person `line` replies are switched off by the player's setting (cast.line).
{{/line_off}}
{{#line_allowed}}
- People on stage whose own words may go out as a `line` reply (cast.line): {{line_allowed}}.
{{/line_allowed}}
{{/settings}}
{{#whole_files}}

## Definitions kept whole from an earlier build

These agents run this turn on a definition the player keeps whole from an earlier build, as it was written then. What the lanes of this build do, they may not do:
{{#lines}}
- {{name}}{{#holds_back}}: {{holds_back}}{{/holds_back}}
{{/lines}}
{{/whole_files}}
{{#lore.unindexed}}
- Lore entries no indexing run has written lines for yet: {{lore.unindexed}}.
{{/lore.unindexed}}
{{#cast.base.older}}
- A principal's base is older than a source bound to it:
{{#cast.base.older.sources}}
  - {{who}}: {{kind}} {{id}}{{#title}} ("{{title}}"){{/title}}{{#gone}}, gone{{/gone}}{{#defines}}, which defines their {{defines}}{{/defines}}
{{/cast.base.older.sources}}
{{/cast.base.older}}
{{#cast.growth.proposed}}
- Growth that a person's own reflection proposed waits for your decision, for {{cast.growth.proposed.names}}. See the workflow `growth`.
{{/cast.growth.proposed}}
{{#history.unsummarized}}
- {{history.unsummarized}} message(s), {{history.unsummarized.range.from}} to {{history.unsummarized.range.to}}, are out of the prompt with beats recorded and lie in no scene with a summary.
{{/history.unsummarized}}
{{#lore}}

## Lore in play
{{#lore.new}}

### New or changed this turn, whole
{{#entries}}

#### [{{id}}] {{title}}{{#changed}} (changed){{/changed}}{{#tokens}}, {{tokens}} tokens{{/tokens}}

{{text}}
{{/entries}}
{{/lore.new}}
{{#lore.lines}}

### Every other entry in play, a line each

{{#entries}}
- [{{id}}] {{title}}{{#tokens}}, {{tokens}} tokens{{/tokens}}{{#index}}: {{index}}{{/index}}{{#secrets}} Secret {{id}}{{#holders}}, held by {{holders}}{{/holders}}.{{/secrets}}{{#notes}} Your note on turn {{turn}}: {{note}}{{/notes}}
{{/entries}}

`lore_read` opens an entry. The Co-writer answers what the lore says of a matter.
{{/lore.lines}}
{{/lore}}
{{#files_changed}}

## Files changed since your last work

{{files_changed}}
{{/files_changed}}
{{#files_added}}

## Files this kind of turn adds, a line each

{{#lines}}
- {{name}}{{#tokens}}, {{tokens}} tokens{{/tokens}}{{#about}}: {{about}}{{/about}} ({{read}} reads it)
{{/lines}}
{{/files_added}}
{{#rules_due}}

## From your rules

{{rules_due}}
{{/rules_due}}
{{#hooks}}

## From the player's hooks

{{hooks}}
{{/hooks}}
{{#at_hand}}

## A call away

None of these is laid before you. Each is there when the turn needs it.
{{#prompt}}
- The prompt the chat application assembled, {{tokens}} tokens: `prompt` reads it by part, and calling `prompt` with no part lists its parts with their sizes.
{{/prompt}}
{{#world}}
- The world as it stands{{#tokens}}, {{tokens}} tokens whole{{/tokens}}: the GM answers what is true, possible and due, and `world_query` opens any point of it.
{{/world}}
{{#story}}
- The story's record{{#tokens}}, {{tokens}} tokens{{/tokens}}: `story_query` reads it by part, and the Co-writer keeps its shape in the window `plot`.
{{/story}}
{{#chat}}
- The chat before what you hold, {{messages}} messages: `chat_read` reads messages in full, and `chat_search` searches all of it.
{{/chat}}
{{#cast}}
- The cast, {{people}} {{#one}}person{{/one}}{{^one}}people{{/one}}: `cast_query` reads anyone's record by part.
{{/cast}}
{{#owed}}
- What the turns still owe, item by item: `turn_read` reads a turn's ledger.
{{/owed}}
{{#carried}}
- What your session carried on an earlier build, {{tokens}} tokens: `window` brings it back by the name {{name}}.
{{/carried}}
{{/at_hand}}
{{#turn_files}}

This turn's folder: {{turn_files}}. Your working files go in its `scratch/`, written by the whole path ({{turn_files}}scratch/ and the file's name).
{{/turn_files}}
{{#reply_contract}}

## How the reply is marked

{{reply_contract}}
{{#intent_path}}

This turn's intent file: `{{intent_path}}`
{{/intent_path}}
{{/reply_contract}}
