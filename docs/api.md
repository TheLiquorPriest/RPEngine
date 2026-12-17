# RPE's API

Every route RPE's server holds, as its route table declares it, every kind its live socket carries, and the live socket's own messages. `bun run api` (`scripts/api/`) writes this page and `src/shared/api/index.ts`, the types the pages, the command line and the MCP server call RPE with, from the table the server runs. A route changes in its own declaration, and both are written again from it; a test fails while either is behind the table. Do not edit this page by hand.

Who may call a route: **public**, anyone who reaches RPE; **page**, a page of the Lumiverse user this RPE belongs to, with a page token or the web UI's token; **provider**, Lumiverse on RPE's connection, with the provider key; **extension**, the light extension, with its registration key.

Every request's body is held to its route's limit, whatever its method: one over it is refused with 413. A GET takes no body on any route, nor does a DELETE on a route that answers in JSON, so either is refused with 400 when it carries one. A route in the form that answers in JSON is held to its declaration before its code runs: a name or a value in its query that it does not declare, or a body it does not take, is refused with 400, and the answer's `error` says why. A route that answers in its own way (the provider endpoint, the extension's routes, the live socket, the web UI's files) is handed the request within its body limit, reads its query and its body itself, and says in its own words what it does not take. A route that takes a turn's id (in its path, its query or its body) says so in its listing, and answers a turn that was joined to another (a continue's held turn) as a fact: status 409 and `{ "joined": { "turn", "joined" } }`, naming the turn it joined, which is the one to ask for; a page follows it, and it is never a failure of the server. A route marked as a tunnel carries the previous build's messages as that build wrote them, until the pages that send them have routes of their own. A refusal is `{ "error": "<why>" }` on every route but the provider endpoint's, which answers as OpenAI does.

A route under `/api/v1/chats/:chat` takes that chat on first only where it keeps or changes something of it: RPE's record of the chat and its folders are made then, by what Lumiverse says of it, and a chat Lumiverse does not have is refused with 404. A route that only reads the chat, or one that names a turn, a request, a session or another record only a chat RPE holds has, answers a chat RPE does not hold as an untouched one reads (no world, no turn, empty lists), and makes nothing. Each says which under **The chat**.

A route that pages takes `limit` and `cursor` in its query and answers `{ items, next }`: `next` is where the next page starts, given back as `cursor`, and null at the end. A cursor names the place after the last item a page gave, by that item's place in the list's own order, never by a count of items, so a walk over a list that changes between its pages neither repeats nor skips an item that stayed. A route refuses with 400 a cursor it did not give for that list: another route's, another list's, one changed, or one given before RPE last started.

## Contents

- [The provider endpoint](#the-provider-endpoint)
- [Chats](#chats)
- [Turns](#turns)
- [State](#state)
- [Cast](#cast)
- [Story](#story)
- [Places](#places)
- [Quests](#quests)
- [Lore](#lore)
- [Files](#files)
- [Sessions](#sessions)
- [Jobs](#jobs)
- [Agents](#agents)
- [The Assistant's threads](#the-assistants-threads)
- [Rules](#rules)
- [Connections](#connections)
- [Settings](#settings)
- [Worlds](#worlds)
- [Migration](#migration)
- [Service](#service)
- [The live socket](#the-live-socket)
- [The web UI](#the-web-ui)
- [The live socket's kinds](#the-live-sockets-kinds)
- [The live socket's messages](#the-live-sockets-messages)
- [Types](#types)

## The provider endpoint

### `POST /v1/chat/completions`

The provider endpoint: Lumiverse's chat completions, answered as the Lumiverse provider API's own (OpenAI's chat completions, streamed or whole); a reply tagged for a turn of RPE is played through the turn lane, any other is passed on.

| | |
|---|---|
| Access | provider: Lumiverse on RPE's connection (the provider key) |
| Body limit | the server's `server.maxProviderBodyBytes` (32 MiB as shipped) |
| Params | none |
| Answers | an OpenAI chat completion, streamed or whole, as OpenAI answers |

### `GET /v1/models`

The models the provider endpoint offers to the request's key: those of the connections in Lumiverse that hold it.

| | |
|---|---|
| Access | provider: Lumiverse on RPE's connection (the provider key) |
| Body limit | takes no body |
| Params | none |
| Answers | an OpenAI model list |

## Chats

### `GET /api/v1/chats`

The chats RPE played, the most recently played first, then the chats its store holds that it has not played (one a migration carried, one a world was attached to, one where something of it was kept before its first turn: a change, a setting, a job), by name. A chat a page only read is not among them.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`ChatsReply`](#chatsreply) |

### `GET /api/v1/chats/:chat/messages`

A chat's messages as Lumiverse holds them, by a list of ids or by a stretch of its places (`index_in_chat`, a gap where a message was deleted); only the signed-in user's own chats.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `ids` (may be left out): `string`, The messages' ids, separated by commas<br>`from` (may be left out): `number`, The first place (`index_in_chat`) of a stretch<br>`to` (may be left out): `number`, The place a stretch ends before: the messages from `from` up to but not including it |
| Body | none |
| Reply | [`ChatMessagesReply`](#chatmessagesreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/requests`

What waits in a chat for the next message, asked for beside his words: each request with its kind, what was asked and when.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`RequestsReply`](#requestsreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/requests`

Holds a composer control's ask (depth or swipe) for the next message, in place of one of its kind that waited; one longer than turn.maxRequestChars is not kept, and the answer says so.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`RequestAsk`](#requestask) |
| Reply | [`RequestHeldReply`](#requestheldreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `DELETE /api/v1/chats/:chat/requests/:request`

Withdraws a request that waits; one kept with a turn already stays, and the answer names the turn.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `request` |
| Query | none |
| Body | none |
| Reply | [`RequestWithdrawnReply`](#requestwithdrawnreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/requests/:request/again`

Holds a panel's press a turn was told and did not carry out again for the next message, in place of a press that waited; the press told is dropped.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `request` |
| Query | none |
| Body | none |
| Reply | [`RequestHeldReply`](#requestheldreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/requests/:request/drop`

Drops a panel's press a turn was told and did not carry out: it is shown no more, nor owed by a run of a turn told it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `request` |
| Query | none |
| Body | none |
| Reply | [`RequestDroppedReply`](#requestdroppedreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/window`

What the chat's history window is now, for its marker: whether it is on, the first history message it keeps on the chat's current path (with the step and the hold as the chat's settings set them), the message just above it, how many messages lie above, and how many of those the story does not cover yet; only the signed-in user's own chats.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`ChatWindowReply`](#chatwindowreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

## Turns

### `POST /api/v1/chats/:chat/approvals/:approval/answer`

His word on a question a lane set to Confirm is waiting on: go ahead, or not with a reason the agent is given. Says whether it reached a question that was waiting.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `approval` |
| Query | none |
| Body | [`ApprovalAnswerBody`](#approvalanswerbody) |
| Reply | [`ApprovalAnswerReply`](#approvalanswerreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/evidence`

correction_preview

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | `{ message: string; items: ({ type: "input" | "lineage" | "attempt" | "take" | "draft" | "edit" | "rationale" | "release" | "saved" | "action" | "intent" | "observation" | "interpretation" | "commitment" | "proposal" | "simulation" | "collection" | "predicate" | "visibility" | "note" | "summary" | "unknown"; id: string; rev: string })[] }` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/evidence/:id/impact`

correction_preview

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `id` |
| Query | `rev`: `string`<br>`limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | `{ items: ({ source: { ref: { kind: string; id: string; rev: string; part?: string }; type: "input" | "lineage" | "attempt" | "take" | "draft" | "edit" | "rationale" | "release" | "saved" | "action" | "intent" | "observation" | "interpretation" | "commitment" | "proposal" | "simulation" | "collection" | "predicate" | "visibility" | "note" | "summary" | "unknown"; unavailable: boolean }; focus: { ref: { kind: string; id: string; rev: string; part?: string }; type: "input" | "lineage" | "attempt" | "take" | "draft" | "edit" | "rationale" | "release" | "saved" | "action" | "intent" | "observation" | "interpretation" | "commitment" | "proposal" | "simulation" | "collection" | "predicate" | "visibility" | "note" | "summary" | "unknown"; unavailable: boolean }; path: string[]; edges: ({ id: string; direction: "from" | "to"; related: { ref: { kind: string; id: string; rev: string; part?: string }; type: "input" | "lineage" | "attempt" | "take" | "draft" | "edit" | "rationale" | "release" | "saved" | "action" | "intent" | "observation" | "interpretation" | "commitment" | "proposal" | "simulation" | "collection" | "predicate" | "visibility" | "note" | "summary" | "unknown"; unavailable: boolean }; reason?: { kind: string; id: string; rev: string; part?: string }; relation: "use" | "excerpt" | "support" | "contradiction" | "replacement" | "derivation" | "possible_match"; strength: "direct" | "independent" | "candidate" | "unknown"; category: "dependent" | "independent" | "candidate" | "unknown" | "context" })[]; active: ({ id: string; delivery?: { form: "whole" | "range" | "outline" | "pointer" | "missing" | "superseded" | "unknown"; status: "offered" | "admitted" | "request-visible" | "transport" | "response" | "acknowledged" | "unknown" } })[]; owed: ({ id: string; delivery?: { form: "whole" | "range" | "outline" | "pointer" | "missing" | "superseded" | "unknown"; status: "offered" | "admitted" | "request-visible" | "transport" | "response" | "acknowledged" | "unknown" } })[]; coverageUnknown: boolean; truncated: boolean; uncertain: boolean })[]; next: string | null }`, a page at a time |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/halted`

The chat's turns that stopped before they finished and whose work can be gone on with, the newest first, each as RPH keeps it: why it stopped, the error's own words, the work that stands, its lead, and the points it can go back to. One RPH no longer keeps is let go as it is read.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`HaltedReply`](#haltedreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/live/sessions`

The chat's standing sessions as Live shows them: each as its records say it stands, the words that wait for its next stretch, and, where a stretch of it works in a run going on, that run and whether it works, waits, listens or is held.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`LiveSessions`](#livesessions) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/live/sessions/:key/let-go`

Lets his hold of one standing session go: its agent goes on where it waited.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `key` |
| Query | `op` (may be left out): `string`<br>`generation` (may be left out): `string`<br>`rev` (may be left out): `string`<br>`epoch` (may be left out): `string`<br>`run` (may be left out): `string`<br>`turn` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`sessionIncarnation` (may be left out): `string`<br>`confirmTurn` (may be left out): `string` |
| Body | none |
| Reply | [`SessionControlled`](#sessioncontrolled) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/live/sessions/:key/pause`

Holds one standing session: its agent waits before its next request, and a stretch begun meanwhile before its first.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `key` |
| Query | `op` (may be left out): `string`<br>`generation` (may be left out): `string`<br>`rev` (may be left out): `string`<br>`epoch` (may be left out): `string`<br>`run` (may be left out): `string`<br>`turn` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`sessionIncarnation` (may be left out): `string`<br>`confirmTurn` (may be left out): `string` |
| Body | none |
| Reply | [`SessionControlled`](#sessioncontrolled) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/live/sessions/:key/stop`

Stops the stretch of one standing session under way, and what it started; its inbox and its work so far stay.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `key` |
| Query | `op` (may be left out): `string`<br>`generation` (may be left out): `string`<br>`rev` (may be left out): `string`<br>`epoch` (may be left out): `string`<br>`run` (may be left out): `string`<br>`turn` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`sessionIncarnation` (may be left out): `string`<br>`confirmTurn` (may be left out): `string` |
| Body | none |
| Reply | [`SessionControlled`](#sessioncontrolled) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/live/tell`

His words to a standing session (@ and its key) or into a shared window (its name), as an agent's say puts words: to a session into its inbox, waking it unless wake is false, before it at its next request where urgent and it is at work; into a window as a line of its conversation. Answers what became of them once they are stored.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`LiveTell`](#livetell) |
| Reply | [`LiveTold`](#livetold) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/newest`

The newest turn on the chat's path in one read, as the turn's own route gives it: a turn going on now, else the newest of the chat's own on its path, however far back it was swiped.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `run` (may be left out): `string`, One of the turn's runs, by RPH's own id for it (its records' `run`), that `from` counts in; the turn's first when left out. Every record of each run that began after it is given whole<br>`from` (may be left out): `number`, The named run's records are given from the one with this number; 1 when left out<br>`trace` (may be left out): `"all" | "line" | "none"`, Which trace records to include: "all" (default) returns the full trace; "line" returns only run/agent lifecycle records needed for the chat activity line without model traffic; "none" omits trace records |
| Body | none |
| Reply | [`TurnReply`](#turnreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/next-message`

The chat's current next-message gate when a message arrived while an earlier turn's owed work was still being recorded, or null when none is waiting.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`NextMessageReply`](#nextmessagereply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/next-message/answer`

Delivers the player's answer (wait or go on, optionally saving turn.onNextMessage) to a waiting next-message chip.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`NextMessageAnswerAsk`](#nextmessageanswerask) |
| Reply | [`NextMessageAnswerReply`](#nextmessageanswerreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/prompt`

The prompt map of the chat's preset as found in a turn's prompt: each slice's marker, kind, line, behaviour, text, where and how it was found and what the breakdown said; the text no slice claims; the turn's notices and front; Lumiverse's clipping; and the old engines' blocks still in the preset.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), The turn whose prompt is read; the chat's newest whose prompt RPE still keeps when left out |
| Body | none |
| Reply | [`PromptShown`](#promptshown) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/prompt/edit`

Makes one of his edits to the prompt map as found in a turn's prompt (rename a marker, merge slices, split one, correct a line, change a kind), kept as his for every chat on the preset, and answers the map as found again; a refusal is said in the prompt map's words.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), The turn whose prompt is read; the chat's newest whose prompt RPE still keeps when left out |
| Body | [`PromptEditAsk`](#prompteditask) |
| Reply | [`PromptShown`](#promptshown) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/prompt/history`

Each turn's prompt notices and front, newest first, with its number on the chat's path and Lumiverse's clipping, for the turns whose prompt RPE still keeps. The settings `turns.page` and `turns.maxPage` give a page's length.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | `{ items: PromptTurnShown[]; next: string | null }`, a page at a time |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/replies`

The line under each reply asked for, by the swipe Lumiverse shows: its turn, the world's date and time at the turn's end and his character's place, each lane's changes (a count and the lines a person reads), the turn's marks, and why the turn's record of the reply was not finished where it was not, with whether Settle now settles it; a reply made without RPE says so, a carried one names the engine that played it, and a continue's held turn joined to another is answered in the joined form with the line of the turn it joined.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `ids`: `string`, The messages' ids, comma-separated: the rows the page has mounted |
| Body | none |
| Reply | [`RepliesReply`](#repliesreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/revisions`

The chat's revisions of past turns, the newest first, each with what he asked, where it stands and what came of it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`RevisionsReply`](#revisionsreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/revisions/:revision`

One revision of a past turn: what he asked, where it stands, the text its run wrote and what came of it. A revision the chat has none of is refused in the turn-errors part's words.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `revision` |
| Query | none |
| Body | none |
| Reply | [`RevisionShown`](#revisionshown) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/settle`

Record now: begins whatever the chat's newest turn still owes (or on legacy whole-file definitions, runs a settle run on the newest turn that writes nothing into the chat); answers the turn and the run begun, or a refusal in the turn-errors part's words.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`SettleReply`](#settlereply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/turns`

A chat's turns, newest first, each with what its runs spent together, the jobs its runs started with what each spent, what the kept rows of its calls weigh, and each of its runs by itself (its kind, where it stands, its error, its moments and its own spend); `before` is a turn's id, and older ones follow it. The settings `turns.page` and `turns.maxPage` give a page's length.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `limit` (may be left out): `number`, How many turns to give: the setting `turns.page` when left out, and at most `turns.maxPage`<br>`before` (may be left out): [`TurnId`](#turnid), A turn's id: the turns older than it are given |
| Body | none |
| Reply | [`TurnsReply`](#turnsreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/turns/:turn`

One turn, read on from where a page has read to: its intent record, what went to the chat, the lore of its prompt, its runs' records from the record numbered `from` of the run named, each of its runs, and all it holds besides (its prompt by slice, what he asked for, the Author's record, the tools it found, its changes by lane, open todo items, what it was told, and the old engine's record of a carried turn).

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn` |
| Query | `run` (may be left out): `string`, One of the turn's runs, by RPH's own id for it (its records' `run`), that `from` counts in; the turn's first when left out. Every record of each run that began after it is given whole<br>`from` (may be left out): `number`, The named run's records are given from the one with this number; 1 when left out<br>`trace` (may be left out): `"all" | "line" | "none"`, Which trace records to include: "all" (default) returns the full trace; "line" returns only run/agent lifecycle records needed for the chat activity line without model traffic; "none" omits trace records |
| Body | none |
| Reply | [`TurnReply`](#turnreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/turns/:turn/card`

A turn's one review card: whether the turn was dropped with nothing saved, so that none of its changes stands; its changes by lane (the story's and the engine's, every area's), each applied or not with its reports and who decided it, its undo and the changes that undid it; the questions asked on it, those waiting for his word first; and the cards the earlier engine kept for a turn carried in.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn` |
| Query | none |
| Body | none |
| Reply | [`ReviewCardReply`](#reviewcardreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/turns/:turn/changes/:change/undo`

Undoes one change of a turn as his own (source player): records the changes that reverse it, citing it, at the chat's head; nothing recorded is taken away. Says what was recorded and what is left, as report codes (a part a later change wrote since, a change with no reversal) and in the play answers' words.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn`, `change` |
| Query | none |
| Body | none |
| Reply | [`UndoReply`](#undoreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/turns/:turn/faults/:fault/strike`

Strikes one engine fault line recorded via `friction` from a turn's ledger on the user's word.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn`, `fault` |
| Query | none |
| Body | none |
| Reply | [`StrikeFaultReply`](#strikefaultreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/turns/:turn/files`

The whole of a turn's folder, every level down, each entry with its size; none for a turn that has no folder.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn` |
| Query | none |
| Body | none |
| Reply | [`FolderReply`](#folderreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/turns/:turn/files/*`

One file of a turn's folder, by its path below the folder, as text; no path leaves the folder.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn`, `*` (the rest of the path) |
| Query | none |
| Body | none |
| Reply | [`FileReply`](#filereply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/turns/:turn/go-on`

Goes on with a turn that stopped before it finished (Resume): Lumiverse is asked for the chat's reply again, as a continue of the message that holds what went out where it still shows it, else a regenerate of it, or a reply after the player's message where it is gone; the request it sends goes on with the turn's work, on another connection, model or effort, from an earlier point, with more of its limits, or with steer words for the Author, as the body says. Answers the generation begun, or why nothing began.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `turn` |
| Query | none |
| Body | [`GoOnAsk`](#goonask) |
| Reply | [`GoOnReply`](#goonreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/turns/:turn/halted`

One turn of the chat that stopped before it finished, as the chat's list gives it; an empty list where it cannot be gone on with.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn` |
| Query | none |
| Body | none |
| Reply | [`HaltedReply`](#haltedreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/turns/:turn/improvised/:id`

Accepts, mends, or strikes an improvised item recorded during a turn (or from its chat chip): accept clears the improvised mark, mend updates its fields and clears the mark, and strike removes or drops the improvised record from state.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `turn`, `id` |
| Query | none |
| Body | [`ImprovisedActionAsk`](#improvisedactionask) |
| Reply | [`ImprovisedActionReply`](#improvisedactionreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/turns/:turn/ledger`

One turn's structured ledger alone, with no trace embedded: message, outline from `turn.outlineWindow`, pieces tagged with the turn, deduplicated usage, inter-session speech, reply parts, beat hours and spots, owed items resolved against the chat's path, promises read from the store, and engine fault lines.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn` |
| Query | none |
| Body | none |
| Reply | [`TurnLedgerReply`](#turnledgerreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/turns/:turn/let-go`

Lets a turn that stopped before it finished go (Discard this attempt): an attempt that saved nothing is dropped with its changes that were not yet applied, and its empty reply taken away where lumiverse.reply.removeEmpty is on; one whose reply went out in part keeps that reply and its changes. Says whether the turn was kept to go on with.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn` |
| Query | none |
| Body | none |
| Reply | [`LetGoReply`](#letgoreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/turns/:turn/live`

Whether a turn runs now and whether his pause holds it, read at once, for a page opened while it runs.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn` |
| Query | none |
| Body | none |
| Reply | [`TurnLiveState`](#turnlivestate) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/turns/:turn/objections/:id`

Answers a person's objection when `cast.objections` is `ask`: keeps it as theirs (`keep`) or asks the Co-writer to have that part written again (`revise`).

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `turn`, `id` |
| Query | none |
| Body | [`ObjectionActionAsk`](#objectionactionask) |
| Reply | [`ObjectionActionReply`](#objectionactionreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/turns/:turn/pause`

Holds a turn's run before its next model call (the call in flight finishes; Stop still stops it).

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn` |
| Query | `op` (may be left out): `string`<br>`generation` (may be left out): `string`<br>`rev` (may be left out): `string`<br>`epoch` (may be left out): `string`<br>`run` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`sessionIncarnation` (may be left out): `string`<br>`confirmTurn` (may be left out): `string` |
| Body | none |
| Reply | [`TurnControlled`](#turncontrolled) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/turns/:turn/pictures/*`

Reads bytes of a picture kept during a turn of the chat.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn`, `*` (the rest of the path) |
| Answers | the picture's bytes with verified image content-type and nosniff; 400 for an unsafe path, 404 when not kept for this turn or missing |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/turns/:turn/pieces/:piece/trace`

One piece's trace records alone, read on demand by the piece id shown on the turn's ledger.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn`, `piece` |
| Query | `tail` (may be left out): `number`, When set, return at most the last `tail` trace records of this piece, with `total` and `truncated` indicating whether earlier records were omitted |
| Body | none |
| Reply | [`PieceTraceReply`](#piecetracereply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/turns/:turn/requests`

What a turn was told beside his words and keeps, and what was played as its message.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn` |
| Query | none |
| Body | none |
| Reply | [`RequestsReply`](#requestsreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/turns/:turn/requests/*`

One model call's request, by its file below the turn's folder (a run's `requests`), rebuilt exactly as it was sent; where it cannot be, it says so and shows nothing.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn`, `*` (the rest of the path) |
| Query | none |
| Body | none |
| Reply | [`RequestReply`](#requestreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/turns/:turn/resume`

Lets a turn's run go on where his pause held it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn` |
| Query | `op` (may be left out): `string`<br>`generation` (may be left out): `string`<br>`rev` (may be left out): `string`<br>`epoch` (may be left out): `string`<br>`run` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`sessionIncarnation` (may be left out): `string`<br>`confirmTurn` (may be left out): `string` |
| Body | none |
| Reply | [`TurnControlled`](#turncontrolled) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/turns/:turn/say`

Says something to the Author while the turn runs: the lead hears it at its next model call as his words, and the trace shows it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `turn` |
| Query | none |
| Body | [`TurnSay`](#turnsay) |
| Reply | [`TurnControlled`](#turncontrolled) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/turns/:turn/stop`

Stops a turn going on now (or, with only=owed, only its post-reply owed work); says whether anything was stopped.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn` |
| Query | `op` (may be left out): `string`<br>`generation` (may be left out): `string`<br>`rev` (may be left out): `string`<br>`epoch` (may be left out): `string`<br>`run` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`sessionIncarnation` (may be left out): `string`<br>`confirmTurn` (may be left out): `string`<br>`only` (may be left out): `"owed"`, When "owed", stops only post-reply owed pieces tagged with this turn<br>`atNextRequest` (may be left out): `boolean`, When true, stops each piece before its next model request, keeping the call in flight |
| Body | none |
| Reply | [`StopReply`](#stopreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/turns/:turn/use`

Where a turn's tokens went: the agents of its runs, each with what it was handed, its model calls in order (what each was for, its tokens and what they weigh, its request by part, what it asked of the provider's cache) and what it did to its own window (read from the trace the turn's folder keeps), and the jobs its runs started, each with its own use; with the weights the weighted figures were worked out by. The rows stay when the turn is swiped away.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn` |
| Query | none |
| Body | none |
| Reply | [`TurnUseReply`](#turnusereply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/understudy/seen`

Marks the chat's first-turn understudy notice chip as seen.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`UnderstudySeenReply`](#understudyseenreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/whole-files`

Whether a chat's turn is currently waiting on the user's choice about whole-file definitions from an earlier build.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`WholeFilesWaitingReply`](#wholefileswaitingreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/whole-files/answer`

Answers the first-message whole-file definition question for a chat: bring clean files up to date, or play as they are.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`WholeFilesAnswerAsk`](#wholefilesanswerask) |
| Reply | [`WholeFilesAnswerReply`](#wholefilesanswerreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/live/runs`

The runs currently live (with carry/held waiting states), active waits (including post-restart `taken-up`, approval, and tool waits), and `watchLive` / `watchTaskGraph` summaries.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string` |
| Body | none |
| Reply | [`LiveRunsReply`](#liverunsreply) |

### `GET /api/v1/usage`

What a span of his model calls spent, in tokens and as the weighted figure, in all and by definition, by operation, by part, by chat and by day: the calls of his newest turns (`turns`), their jobs' among them, or the calls that began in a stretch of time (`from`, `to`), of one chat or of every chat and of none; with the weights in force, and how long the rows are kept where that is not for good.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, Only this chat's: its turns, for a span of turns; its calls, for a span of time. Left out: every chat's, and the calls of jobs of no chat<br>`turns` (may be left out): `number`, A span of turns: the calls of this many of the newest turns he played, each turn's runs' and its jobs' alike, among the turns received at or after `from` and before `to` where those are given<br>`from` (may be left out): `number`, In milliseconds since 1970: for a span of time, only the calls that began at or after it; for a span of turns, only the turns received at or after it<br>`to` (may be left out): `number`, In milliseconds since 1970: for a span of time, only the calls that began before it; for a span of turns, only the turns received before it<br>`offset` (may be left out): `number`, For the sums by day: the minutes east of UTC the days are counted in, as the page's own clock stands; 0, UTC, when left out |
| Body | none |
| Reply | [`UsageReply`](#usagereply) |

### `POST /api/v1/usage/read-in`

On his press, reads in what was played before each model call was kept as a row, and a row lost since: every turn folder of his whose runs keep fewer rows than the calls their use tells (none, where no run told it), and the own trace of every job that ended so, each read from the trace it keeps, and each call found added with its totals. A trace kept before RPH told a request by part gives no parts, and the answer says how many calls were added without them. A row kept as its call ran is never written over, and a turn or a job going on now is left to its own records.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`UsageReadInReply`](#usagereadinreply) |
| Long | over TCP it answers at once, status 202, with `{ answer: <id> }`, and its reply is read from `GET /api/v1/answers/:id` once ready |

## State

### `POST /api/v1/chats/:chat/edits/:edit/undo`

The Undo of an edit of his, by the edit's own id (the `undo` its answer gave): all of it, the world's defaults given with it included, or none and the answer says why; at once, whatever runs.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `edit` |
| Query | none |
| Body | none |
| Reply | [`TapReply`](#tapreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/gm/parts/:part`

One part of the GM view of the chat at its head (everything, secrets included): one of the view's parts, the roster, or the outline of them all; with `id`, of the entities, money or organizations that one (by id or name), with `ids` those, with `kind` those of the kind. With `since` the key of an answer held: `same` while the head is still there.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `part` |
| Query | `id` (may be left out): `string`, One entity, party or organization, by its id or name<br>`ids` (may be left out): `string`, Several, by their ids, joined by commas<br>`kind` (may be left out): `string`, Only those of this kind or one extending it<br>`since` (may be left out): `string`, The key of the answer held<br>`bytes` (may be left out): `string`, `true`: the outline tells each part's bytes<br>`reality` (may be left out): `string`, A reality the chat holds, by its id: the world as it is there, which the page only looks at. Left out, the scene's |
| Body | none |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/gm/people/:entity/things`

A person's things as the GM reads them, with the pickers.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `entity` |
| Query | `reality` (may be left out): `string`, A reality the chat holds, by its id: the world as it is there, which the page only looks at. Left out, the scene's |
| Body | none |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/gm/things`

GM → Things' list of the chat at its head: each thing with who has it and where, where the player character is, and why each thing someone has is theirs.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `reality` (may be left out): `string`, A reality the chat holds, by its id: the world as it is there, which the page only looks at. Left out, the scene's |
| Body | none |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/gm/things/:entity`

A thing's page as the GM reads it: the page, the pickers, and what the GM's adds (its rest, why it is had, its history in this chat over the path's events, its findings).

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `entity` |
| Query | `reality` (may be left out): `string`, A reality the chat holds, by its id: the world as it is there, which the page only looks at. Left out, the scene's |
| Body | none |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/made`

What the chat made in play (things, places, the grids laid or changed) that the world's draft sent does not have, or has already.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | `{ draft: JsonValue }` |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/made/keep`

Keep in the world: the draft patch that copies the picked places, then things, into the world's draft sent, each under its own id, with what would be kept, what skipped and why. The page sends the patch to Build's draft route. Refused, with nothing answered, for a page that showed another reality than the one the scene is in: what is kept is the scene's.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | `{ draft: JsonValue; things: string[]; places: string[]; reality?: string }` |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/own-values`

What a chat plays by on its own now: how closely each part of life is worked out, what something you add that the world doesn't have becomes, and when checks roll; a chat that plays no world answers that it has none.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`OwnValues`](#ownvalues) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/own-values`

One change to what a chat plays by on its own, recorded at once as his own edit from now on, over nothing already recorded, and taken back by the Undo its answer names; a change refused (a chat that plays no world, a level under its world's floor, one that cannot be read) is answered as not applied, in words, with nothing changed.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`OwnAsk`](#ownask) |
| Reply | [`OwnAnswer`](#ownanswer) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/people/:entity/day`

A person's usual day at the chat's head: as far as the player character may know them (`view=player`; one he does not know reads as no one), or the GM's, with why each block is there (`view=gm`, at `day` where given).

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `entity` |
| Query | `view`: `"player" | "gm"`<br>`day` (may be left out): `string`, The day's index, for the GM's view; today's where left out<br>`reality` (may be left out): `string`, A reality the chat holds, by its id: the world as it is there, which the page only looks at. Left out, the scene's |
| Body | none |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/people/:entity/things`

A person's things: what they carry, wear and keep, and where each is; none for an id that is no person.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `entity` |
| Query | none |
| Body | none |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/plays`

A tap that plays now (a chip, Send now, Timelapse or a tap with words): its line put in the chat as his message and a reply started, through Lumiverse's own routes as him, with nothing written into message or chat metadata; the turn that answers it is told what was pressed.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`PlayAsk`](#playask) |
| Reply | [`PlayedReply`](#playedreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/realities`

The realities a chat holds at its head, or as it stood at one of its turns, the scene's first: what the World, GM and Map pages offer to look into. One alone for a chat that never opened another; none for a chat that plays no world.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), A turn's id: the realities as they stood at that turn; left out, at the chat's head |
| Body | none |
| Reply | `{ realities: RealityShown[] }` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/requests/panel`

A panel's tap for his next message (the palette, Walk here, any tap with no words): held as a request in place of the panel's tap that waited, and the same tap again takes it back; the turn that answers his next message is told what was pressed and on what.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`PanelTapAsk`](#paneltapask) |
| Reply | [`PanelHeldReply`](#panelheldreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/routines/changed`

Whose routines or schedules this chat changed, by him or by the story.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `reality` (may be left out): `string`, A reality the chat holds, by its id: the world as it is there, which the page only looks at. Left out, the scene's |
| Body | none |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/rule-set`

Puts a ready-made tabletop rule set on the chat's world as the world's next revision, which this chat alone moves to from its next turn, switches the rules on for this chat and says who has no sheet yet; with preview, only says what it would add and keep. What the world has of its own is kept. A refusal is answered in words with nothing changed. The Undo is the Upgrade's.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`RulesAsk`](#rulesask) |
| Reply | [`RulesAnswer`](#rulesanswer) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/state`

A chat's state view, at its head or as it stood at one of its turns, in the shape the previous build's pages take; in the scene's reality, or looking into another the chat holds.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), A turn's id: the state as it stood at that turn; left out, at the chat's head<br>`reality` (may be left out): `string`, A reality the chat holds, by its id: the world as it is there, which a page only looks at. Left out, the scene's |
| Body | none |
| Reply | [`StateView`](#stateview) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/state/between`

What changed along the chat's path between two turns, for the World page's Between: every change after the earlier of them, through the later (with no `to`, through the chat's head, his edits since the newest turn and the jobs ended since among them), the turns' own and what was placed before each, grouped by the level of the world each is about, with whether it applies at the later and the parts it wrote. It holds everything, secrets included.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `from`: [`TurnId`](#turnid), One turn on the chat's path<br>`to` (may be left out): [`TurnId`](#turnid), The other turn on the chat's path; the chat's head when left out |
| Body | none |
| Reply | [`WorldBetweenReply`](#worldbetweenreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/state/due`

What a turn's time brought due, each thing with what the turn recorded for it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), A turn's id; left out, the chat's newest turn |
| Body | none |
| Reply | [`DueReply`](#duereply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/state/export`

A chat's head as one document, for the command line's sandbox to open a scratch copy of the chat from: the world as played, the engine's state as plain JSON, the revision in force, the engine that folded it, the run's seed and the clock. Read from the store alone, nothing is written. It holds everything the engine knows of the chat, secrets included, so it answers the owner's page alone.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`ChatExportReply`](#chatexportreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/state/history`

The history of one value by turn: every change along the chat's path, at its head or up to a turn, that wrote the part asked for of the level asked for (a field, a relation, a balance as `posted`, a quest's stage as `stage` of `track:<id>`, a fact's key, a world value, an area item's part), newest first, a page at a time; each with its turn, lane, who made it, its marks and reports, and for a fact the later exact record that settled it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `at`: `string`, The level, by its tree ref (`entity:<id>`, `place:<id>`, `world`, `track:<id>`, an area's own ref)<br>`part`: `string`, The part of it: a field's or relation's name, `posted`, `stage`, a fact's key, a world value's key, an area item's part<br>`turn` (may be left out): [`TurnId`](#turnid), Read the path up to this turn; the chat's head when left out<br>`limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | [`ValueHistoryReply`](#valuehistoryreply), a page at a time |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/state/journal`

The Journal's notes of the chat's newest turns, oldest first, read when the Journal opens and again as the state it shows changes (the state view carries none of them): for each reply on the chat's path, what its turn recorded that the player may read, and what it recorded that took no effect, with why. Each turn's notes are worked out once from the state at its end and stored with it while that state stands, so a read after RPE starts works out only those of turns it has none stored for.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | `{ notes: JournalNote[] }` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/state/not-applied`

What no longer applies at the chat's head on the swipes now showing: each change that stopped applying, with its turn and the codes of why, and the earlier reply whose swipe the later turns were not made on.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`NotAppliedReply`](#notappliedreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/state/orgs/:org`

One organization's page at the chat's head as the player's character may see it, read when Orgs opens it (the state view carries only a summary of each page): built from the state the view is, and kept with it while that state stands. The page is null where the character knows of no such organization.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `org` |
| Query | none |
| Body | none |
| Reply | `{ page: OrgView | null }` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/state/overview`

The world state of a chat as data, for the World page's Overview: every section the chat's layout places (the horizon, what is above it and around it, the outline, what fell due, what is due ahead, open business, what changed and what is unsettled), each line with its kind and the values its layout words it with, compiled as the Author's briefing is, with each place's own lines and the holds the tidy-up finds. At a turn, as that turn's briefing was given it; with none named, at the chat's head, his edits since the newest turn and the jobs ended since in it, as the next turn will start from it. Everything but the horizon is cut to the tokens asked for. It holds everything, secrets included.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), A turn's id: the world state as that turn's briefing had it; left out, at the chat's head<br>`tokens` (may be left out): `number`, Tokens everything but the horizon may take; `pages.worldOverviewTokens` when left out (the chat's `worldState.tokens` is what the Author is given) |
| Body | none |
| Reply | [`WorldOverviewReply`](#worldoverviewreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/state/systems`

A level's typed systems, at the chat's head or as it stood at a turn: each game system that keeps something there as that system keeps it (accounts with their postings and balance, a thing's four facts, a group's positions and ranks, the day, the sky, a vehicle's driver, a sheet), named as the source; what the player could not see is marked secret.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `at`: `string`, The level, by its tree ref (`world`, `place:<id>`, `entity:<id>`) or a bare id<br>`turn` (may be left out): [`TurnId`](#turnid), A turn's id: the systems as they stood at that turn; left out, at the chat's head |
| Body | none |
| Reply | [`SystemsReply`](#systemsreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/state/things/:thing/use`

Who may use a thing of the player's character beyond a grant, ground by ground, among the people it knows, read when its Owner & use opens (the state view carries none of it): built from the state the view is, and kept with it while that state stands. None on a thing not theirs.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `thing` |
| Query | none |
| Body | none |
| Reply | `{ use: AccessChip[] }` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/taps`

A tap that manages, or a correction from any page, recorded at once as his own edit; what the world's rules turn down is applied with its report; a refusal is answered in words with nothing changed. A tap of one of the world's actions that does not manage is held for his next message, taken back, or played now, as the panel's own routes do it, and the answer says which.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`TapAsk`](#tapask) |
| Reply | [`TapReply`](#tapreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/things`

The chat's things at its head: each thing in play with who has it, where it stands and why it is theirs, as the things browser lists them.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/things/:entity`

A thing's page: what it is, where it stands, who has it and why, what it holds, its rest and its history; none for an id that is no thing.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `entity` |
| Query | none |
| Body | none |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/things/find`

The ids of the chat's things that the words name.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `words`: `string` |
| Body | none |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/things/types`

The catalog the player's + Add offers: the types of things and the vehicle classes the chat's world has, and the pickers that go with them.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/tidy`

Tidy up: what does not add up among the chat's things at its head, every kind, each with its fix or fixes, less those he left as they are, at most `things.maxTidyFindings`; with the switch on or off; in the scene's reality, or one the page looks into. Nothing is changed.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `reality` (may be left out): `string`, A reality the chat holds, by its id: the world as it is there, which the page only looks at. Left out, the scene's |
| Body | none |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/tidy/left`

Leave it, or bring it back: the finding's key put in the chat's `things.tidyLeft` (newest last, the oldest gone past `things.maxTidyLeft`), or taken out; then Tidy up's run as it stands.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | `{ key: string; left: boolean }` |
| Reply | `JsonValue` |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/time`

One of the HUD's time controls (Pause clock, Resume clock, and the others the clock's controls carry), at its scope and with its value, recorded at once as his own edit; a refusal is answered in words with nothing changed.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | `{ control: string; scope: JsonValue; to: JsonValue; reality?: string }` |
| Reply | [`TapReply`](#tapreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/travel`

The quickest way's minutes to each place the player's character knows and can go to from where it is now, for the map's list of places.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | `{ ways: { to: string; minutes: number }[] }` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/travel/:place`

Every way the player's character could go from where it is now to one place, for that place's sheet: the walk and each vehicle's trip, worked out for that place alone.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `place` |
| Query | none |
| Body | none |
| Reply | `{ options: TravelWay[] }` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/walk`

What a step to a square of the grid the player's character stands on would take: its minutes, or the reason there is no way there.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `x`: `number`<br>`y`: `number` |
| Body | none |
| Reply | `{ minutes: number; disabled?: string }` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/world`

The world's tree for a chat: the level asked for, then each level below it to the depth asked for, at the chat's head or as it stood at a turn; in the scene's reality, or one the page looks into.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `at` (may be left out): `string`, The level to start at, by its ref; `world` when left out<br>`depth` (may be left out): `number`, How many levels below it to give; 1 when left out<br>`values` (may be left out): `"none" | "own" | "all"`, Which values each level carries: none, its own, or all; `own` when left out<br>`turn` (may be left out): [`TurnId`](#turnid), A turn's id: the world as it stood at that turn; left out, at the chat's head<br>`reality` (may be left out): `string`, A reality the chat holds, by its id: the world as it is there, which the page only looks at. Left out, the scene's |
| Body | none |
| Reply | [`WorldReply`](#worldreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/world/build-further`

Lists places that could be built further for the World page's 'Could be built further' section, along with the chat's `worldState.buildFurther` setting.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`BuildFurtherListReply`](#buildfurtherlistreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/world/build-further`

Starts a Clerk `for: "build-further"` job for one place (tied to no turn), or holds it until an active turn playing in that place releases its reply.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | `{ place: string }` |
| Reply | [`StartBuildFurtherReply`](#startbuildfurtherreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/world/build-further/leave`

Marks a place dismissed ('Leave it') so it leaves the World page's 'Could be built further' list.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | `{ place: string }` |
| Reply | [`LeaveBuildFurtherReply`](#leavebuildfurtherreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/world/check-books`

Starts the Clerk job for the World page's Check the books (`for: "books"`, as his own job tied to no turn): goes over each party's postings against what the story told and proposes each correction without posting anything.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | `{ who?: string[]; all?: boolean }` |
| Reply | [`CheckBooksReply`](#checkbooksreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/world/kinds/:kind`

A page of one sort of the chat's world, for the World page's Browse: its people, places, things, groups, records (whatever is none of those) or quests, from the tree at the chat's head or at a turn, in the scene's reality or one the page looks into, in the tree's order, each with where it sits, the place above it, its tier and whether it is gone (and to which reality, for one away). Filtered to what is within a level (`at`), held straight by someone or something (`held`), at the scene's place (`here`), of a tier (`tier`), and by whether it is gone. It holds everything, secrets included.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `kind` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), A turn's id: the world as it stood at that turn; left out, at the chat's head<br>`at` (may be left out): `string`, Only what is within this level, at any depth (by its ref or id); for quests, those that name it among their people, places or things<br>`held` (may be left out): `string`, Only what this one holds straight, the level just above it (by its ref or id)<br>`here` (may be left out): `boolean`, `true`: only what is within the scene's place; nothing where no place is the scene's<br>`tier` (may be left out): `string`, Only those of this tier, by its id<br>`gone` (may be left out): `"no" | "only" | "also"`, Whether what is gone is listed: `no` (when left out), `only`, or `also`<br>`reality` (may be left out): `string`, A reality the chat holds, by its id: the world as it is there, which the page only looks at. Left out, the scene's<br>`limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | [`WorldKindsReply`](#worldkindsreply), a page at a time |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/world/promises`

Lists the chat's outstanding Promises, oldest first, for the World page's 'Promised, and not yet built' section.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`WorldPromisesReply`](#worldpromisesreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/world/promises/deliver`

Starts Clerk `for: "deliver"` job(s) (tied to no turn, user's own) for one named Promise or all outstanding Promises oldest first, as the World page's Deliver now press does.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | `{ name?: string; all?: boolean }` |
| Reply | [`DeliverPromisesReply`](#deliverpromisesreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/world/search`

Find things in the chat's world by words, for the World page's Browse: the same search `world_search` runs (people, things, places and groups by their names, other names, kind, description, facts and the agents' lines on them, from the chat's state index; quests by their names, objectives and stages), best first, at the chat's head or at a turn. It holds everything, secrets included.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `words`: `string`, The words to find<br>`kind` (may be left out): `"person" | "thing" | "place" | "group" | "quest"`, Only things of this sort; every sort when left out<br>`limit` (may be left out): `number`, The most hits to give; the chat's `engine.searchHits` when left out<br>`turn` (may be left out): [`TurnId`](#turnid), A turn's id: the world as it stood at that turn; left out, at the chat's head |
| Body | none |
| Reply | [`WorldSearchReply`](#worldsearchreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

## Cast

### `GET /api/v1/chats/:chat/cast`

Every character a chat knows, with what each holds on the path read: at the chat's newest turn, or as it stood at one of its turns.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), A turn's id: the cast as it stood at that turn; left out, at the chat's newest |
| Body | none |
| Reply | [`CastReply`](#castreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/cast/:character`

Everything on one character's record, by kind: at the chat's newest turn, or as it stood at one of its turns. The base as it stands with the accepted growth laid over it, each bound source read live and marked against the base, a principal's whereabouts and intention while it is away, and its game side; each list bounded by cast.queryItems, read further back with `part` and `skip`.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `character` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), A turn's id: the cast as it stood at that turn; left out, at the chat's newest<br>`part` (may be left out): [`CharacterListName`](#characterlistname), Read this list further back: with no part named, every list<br>`skip` (may be left out): `number`, How many of a list's newest entries to pass over; 0 when left out |
| Body | none |
| Reply | [`CharacterReply`](#characterreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/cast/:character/base`

Redraws documents of a character's base as the owner's own change: each document given that differs from the one in force is written as the next version of its part, drawn against the sources as they stand in Lumiverse now. Told to the Author in the next briefing.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `character` |
| Query | none |
| Body | [`BaseAsk`](#baseask) |
| Reply | [`CastEditedReply`](#casteditedreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/cast/:character/casting`

Sets how large a part a character plays, as the owner's own change: pinned, it stands over the Author's castings; not pinned, it is his casting alone and the Author may change it; or takes the pin away. Told to the Author in the next briefing.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `character` |
| Query | none |
| Body | [`CastingAsk`](#castingask) |
| Reply | [`CastEditedReply`](#casteditedreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/cast/:character/notes`

Writes a note on a character, changes one, strikes one or takes its strike back, as the owner's own change placed after the newest reply. Told to the Author in the next briefing.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `character` |
| Query | none |
| Body | [`NoteAsk`](#noteask) |
| Reply | [`NoteWritten`](#notewritten) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/cast/:character/perceptions`

Writes a perception for a character, corrects one or strikes one, as the player's own change placed after the newest reply: it lands while a run goes on and in a branch with no turn of its own, and the Author is told of it at the next turn. `knows` as an empty list says the character now knows nothing from it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `character` |
| Query | none |
| Body | [`PerceptionAsk`](#perceptionask) |
| Reply | [`PerceptionWrittenReply`](#perceptionwrittenreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/cast/:character/person`

Says which of the world's people a character is, by the person's id or name (null takes the reference away), as the owner's own change; the character's game side and its holdings are found by it. Told to the Author in the next briefing.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `character` |
| Query | none |
| Body | [`PersonAsk`](#personask) |
| Reply | [`CastEditedReply`](#casteditedreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/cast/:character/reword`

Revises only the words of one current mind entry or memory at the revision the owner read.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `character` |
| Query | none |
| Body | [`CastRewordAsk`](#castrewordask) |
| Reply | [`CastRewordReply`](#castrewordreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/cast/:character/session`

A character's session as its sheet shows it: the standing session that plays it (its own, or its group's ensemble), where it stands, its window, what waits for it, its last stretch, its settings and the profiles it may run on.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `character` |
| Query | none |
| Body | none |
| Reply | [`CastSession`](#castsession) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `PUT /api/v1/chats/:chat/cast/:character/session/profile`

Sets the profile a character's session runs on in this chat (`standing.<key>.profile` at the chat's level), or with null none of its own here, so that it runs on the chat's; written as the Settings page writes a setting, outside turns. Answers the session as it then stands.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `character` |
| Query | none |
| Body | [`CastSessionProfileAsk`](#castsessionprofileask) |
| Reply | [`CastSession`](#castsession) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/cast/:character/settings`

The settings of a character's sheet as the chat sees them, kept outside turns: whether its own words may go out as the reply (`line`), and how it is played off-screen (`offscreen`, null: as its casting's dial says).

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `character` |
| Query | none |
| Body | none |
| Reply | [`SheetSettings`](#sheetsettings) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `PUT /api/v1/chats/:chat/cast/:character/settings`

Sets settings of a character's sheet in the chat, or takes them back with null, as the owner's own change outside turns: a swipe changes none of them, and a chat branched from this one after keeps them. Told to the Author in the next briefing.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `character` |
| Query | none |
| Body | [`SheetSettingsAsk`](#sheetsettingsask) |
| Reply | [`SheetSettingsEdited`](#sheetsettingsedited) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/cast/:character/sources`

Binds a source to a character (a card, a persona, a lore entry or a memory entity Lumiverse holds), says again which side of it a bound source defines, or takes the binding away, as the owner's own change. Told to the Author in the next briefing.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `character` |
| Query | none |
| Body | [`SourceAsk`](#sourceask) |
| Reply | [`CastEditedReply`](#casteditedreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/cast/:character/strike`

Strikes an entry of a character's record, or takes its strike back, as the player's own change on the chat's newest turn; says what it did, in the cast's words.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `character` |
| Query | none |
| Body | [`CastStrikeAsk`](#caststrikeask) |
| Reply | [`CastStrikeReply`](#caststrikereply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/perceptions`

The perception record of a turn, or of the stretch of turns ending at it: who was on stage, how the stage was read (the open scene, where the owner's character stands, or not recorded), and for each the perceptions of that turn they have, or none; a turn a migration carried says so, owes none, and gives each one's old mind files carried with them.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), A turn's id: the cast as it stood at that turn; left out, at the chat's newest<br>`count` (may be left out): `number`, How many turns of the path, ending at the turn read; left out, that turn alone |
| Body | none |
| Reply | [`PerceptionRecordReply`](#perceptionrecordreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

## Story

### `GET /api/v1/chats/:chat/history/hidden`

How RPE's hide of the chat's old messages in Lumiverse stands: how many it holds as hidden and the first and last of them along the path, how many he showed again himself, the chat's `history.hide` setting, whether a hide or an unhide goes on, and the last failure while no later one ended well.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`HistoryHidden`](#historyhidden) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/history/unhide`

Unhide all: every message RPE hid in Lumiverse and still holds as its own shown again, in the paced batches `history.hide.batch` and `history.hide.pauseMs` give, its rows gone; one he showed again himself stays released. A message he hid himself after RPE hid it cannot be told apart, and is shown too. 503 where RPE is not set up for a Lumiverse; 502 where Lumiverse refused or did not answer, what it had shown by then gone from the record.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`HistoryUnhidden`](#historyunhidden) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/story`

A chat's story record, at its newest turn or as it stood at one of its turns: the timeline, the story model's parts, the Author's horizon and the futures; each list bounded by the story's own setting, read further back with `part` and `skip`.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), A turn's id: the record as it stood at that turn; left out, at the chat's newest<br>`part` (may be left out): [`StoryListName`](#storylistname), Read this list further back: with no part named, every list<br>`skip` (may be left out): `number`, How many of a list's newest items to pass over; 0 when left out |
| Body | none |
| Reply | [`StoryReply`](#storyreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/story/correct`

Corrects any field of any item of the story record (a beat's text, a thread's state, a summary, the premise, a reading of the player), read as `story_record` reads the same fields of its part, as the player's own change placed after the chat's newest reply on its own line: swiping that reply keeps it, a turn that is running goes on from the state it started with, and a fresh branch takes it on its own line. Says what of it could not be read and the item as it stands.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`StoryCorrectAsk`](#storycorrectask) |
| Reply | [`StoryCorrectReply`](#storycorrectreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/story/coverage`

What the record covers of the whole chat: every stretch of messages with the same marks, in and out of the prompt's window, each hidden message, the window's edge, and how many messages above that edge the record does not cover.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`StoryCoverage`](#storycoverage) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/story/so-far`

The story so far as the next briefing gives it to the Author, worked out at the chat's head: its text, its size against its budget, and each stretch it had no room for.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`StorySoFarReply`](#storysofarreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/story/strike`

Strikes an item of the story record, or takes its strike back, as the player's own change on the chat's newest turn; says whether anything was recorded and the item as it stands.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`StoryStrikeAsk`](#storystrikeask) |
| Reply | [`StoryStrikeReply`](#storystrikereply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/story/timeline`

The chat's chapters, scenes and beats as one list in the chat's order, oldest first, a page at a time: each with the chapter and the scene it lies in, and a beat with the messages it stands for, by number and id.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | [`StoryTimeline`](#storytimeline), a page at a time |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

## Places

### `GET /api/v1/chats/:chat/maps`

The grids of a chat: each place that has one, the grid's id and the map that draws it, whether it is the world's own, laid in play or the world's own changed in play, its size and how wide a square is; in the scene's reality, or one looked into.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `reality` (may be left out): `string`, A reality the chat holds, by its id: the grid as it is there, which the page only looks at. Left out, the scene's |
| Body | none |
| Reply | [`MapsReply`](#mapsreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/maps`

Lays a grid for a place, by the same code as the `map_lay` tool: rows of symbols, or a walled room of a width and a height; over one square of a coarser map with `over` and `square`. His own change, applied at once, with an Undo, told to the Author at the next turn unless he says not to.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | `{ place: string; rows?: string[]; width?: number; height?: number; doors?: number[][]; legend?: { [key: string]: JsonValue }; feet?: number; title?: string; over?: string; square?: number[]; tell?: boolean; reality?: string }` |
| Reply | [`MapWrote`](#mapwrote) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/maps/:place`

One grid in full, both layers as data: what is drawn with the squares the chat changed laid over, everyone and everything on it, the doors as they stand, what the chat changed, the scale and the time step; at the chat's head, or at a turn; in the scene's reality, or one looked into.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `place` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), Read the grid as the chat stood at this turn; at its head when left out<br>`reality` (may be left out): `string`, A reality the chat holds, by its id: the grid as it is there, which the page only looks at. Left out, the scene's |
| Body | none |
| Reply | [`MapGridReply`](#mapgridreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/maps/:place/keep`

Keeps the chat's map of a place in the world: its map as the chat plays it, with the squares drawn on it, copied into the world's draft, the working copy Build edits, with the places, paths and settings named; the chat keeps its own changes until the world takes them in.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `place` |
| Query | none |
| Body | `{ places?: string[]; paths?: string[]; settings?: boolean }` |
| Reply | [`MapKept`](#mapkept) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/maps/:place/moves`

Drags someone or something to a square of the grid of a place: his own change, applied at once on the chat's line, with an Undo, told to the Author at the next turn unless he says not to. Dropped on the area of another room of the place, it is in that room (at the room's entrance when the room has a grid of its own); one that lies on or in something is taken off it and stands on the square.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `place` |
| Query | none |
| Body | `{ who: string; square: number[]; tell?: boolean; reality?: string }` |
| Reply | [`MapWrote`](#mapwrote) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/maps/:place/squares`

Edits squares of the grid of a place, by the same code as the `map_edit` tool: strokes of one symbol over squares, a rectangle or a line, and what a symbol stands for. His own change, applied at once, with an Undo, told to the Author at the next turn unless he says not to.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `place` |
| Query | none |
| Body | `{ strokes: { symbol: string; squares?: number[][]; rect?: number[][]; line?: number[][] }[]; legend?: { [key: string]: JsonValue }; tell?: boolean; reality?: string }` |
| Reply | [`MapWrote`](#mapwrote) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/places`

The chat's places as it plays them, the world's own and those made in play, a page at a time, at the chat's newest turn or as it stood at one of its turns: each with the place it is in, what kind of place it is and whether it draws a grid of its own.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), A turn's id: the places as they stood at that turn; left out, at the chat's newest<br>`limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | [`Places`](#places), a page at a time |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/places/:place`

One place of the chat in full, by its id or its name, at the chat's newest turn or as it stood at one of its turns, in its nine parts: its sources read live and its base, what the story changed there, its features, who and what is here, its ways, its access and state, its history and who knows of it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `place` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), A turn's id: the place as it stood at that turn; left out, at the chat's newest |
| Body | none |
| Reply | [`PlaceRecord`](#placerecord) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `PUT /api/v1/chats/:chat/places/:place/base`

Writes the owner's own words as a place's base, a change of his own with source player, placed after the chat's newest reply on its own line: swiping that reply keeps it and a turn that is running goes on from the state it started with. It is drawn against the entries bound to the place as they stand, so the base is no longer marked older than its sources; he undoes it from the review card.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `place` |
| Query | none |
| Body | `{ text: string }` |
| Reply | [`PlaceBaseWritten`](#placebasewritten) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

## Quests

### `GET /api/v1/chats/:chat/journal`

The player's journal: each quest he may see, at the chat's newest turn or as it stood at one of its turns, with the stages he may see, each with what the Author called on it and why. A quest the Author set to show him nothing is absent, with no count.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `turn` (may be left out): [`TurnId`](#turnid), A turn's id: the journal as it stood at that turn; left out, at the chat's newest |
| Body | none |
| Reply | [`Journal`](#journal) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/quests`

The chat's quests, the world's and those opened in play, in brief, a page at a time: each with what it is, its stages and what was called on them, who and where, its stakes, how it was shown to the player and whether it is open.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | [`QuestRecords`](#questrecords), a page at a time |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/quests/:quest`

One quest of the chat in full, by its id or its name: its record, and every write made to it in the order made.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `quest` |
| Query | none |
| Body | none |
| Reply | [`QuestRecord`](#questrecord) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

## Lore

### `GET /api/v1/build/lore/books`

His World Info books a pin may name an entry of, the engine's own left out: those the chat has first, then by name, each with whether a character brought it and when it was made, which tells books of one name apart.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose books come first |
| Body | none |
| Reply | `{ books: JsonValue }` |

### `GET /api/v1/build/lore/books/:book/entries`

One of his books' entries, for the pin picker and the lore editor: in the book's order, each with its LRE fields, its secret marks and the revision a write must name.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `book` |
| Query | none |
| Body | none |
| Reply | `{ entries: BookEntries }` |

### `POST /api/v1/build/lore/books/:book/entries/:entry/fields`

Sets one entry's own LRE fields (its visibility, links and aliases; null takes them off) on his press, checked against the revision the page read: the rest of its extension data and an earlier build's secrecy fields stay as they are, and nothing else of the entry is written. A write on an entry that changed since is refused as a conflict. Kept with the entry before and after, so it can be put back.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `book`, `entry` |
| Query | none |
| Body | `{ fields: JsonValue; revision: number }` |
| Reply | `{ entries: BookEntries }` |

### `POST /api/v1/build/lore/books/:book/entries/:entry/mark`

Make secret and Make public on one entry, on his press, checked against the revision the page read: the change is written as secret marks into the entry's text and nothing else of it. A write on an entry that changed since is refused as a conflict. Kept with the entry before and after, so it can be put back.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `book`, `entry` |
| Query | none |
| Body | `{ change: JsonValue; revision: number }` |
| Reply | `{ entries: BookEntries }` |

### `GET /api/v1/build/lore/index`

The lore index of the books a world reads, as its draft names them: the text an index entry holds, each book with how many entries it lists, and the entry written of it, if one is, with whether the index has changed since.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `world`: `string`, The world |
| Body | none |
| Reply | `{ index: JsonValue }` |

### `POST /api/v1/build/lore/index`

Writes the world's lore index as an entry, on his press: the entry written before, where it is still at the revision Build left it at (one changed in Lumiverse since is refused as a conflict), else a new entry of the book named.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | `{ world: string; book?: string }` |
| Reply | `{ index: JsonValue }` |

### `GET /api/v1/build/lore/pins`

Every pin of a world's draft (with `world`) or of the revision a chat plays (with `chat`), read now: by character, by place and by step, each with its entry's or book's title, where it comes from and whether it reads.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `world` (may be left out): `string`, A world: its draft's pins<br>`chat` (may be left out): `string`, A chat: the pins of the revision it plays |
| Body | none |
| Reply | `{ pins: JsonValue }` |

### `GET /api/v1/build/secrecy/books`

His books (the engine's own left out) and where each one's move from LRE's old secrecy fields to secret marks stands: never moved or put back, moved and waiting for his check, confirmed, or put back in part.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | `{ books: JsonValue }` |

### `GET /api/v1/build/secrecy/books/:book`

One book read now, with what moving it to secret marks would do, entry by entry, or what its move did; writes nothing.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `book` |
| Query | none |
| Body | none |
| Reply | `{ book: JsonValue }` |

### `POST /api/v1/build/secrecy/books/:book/apply`

Apply: the undo copy of every entry the move lists is kept first, then each secret and each twin of one is written as its mark, with the old fields left on; each write is checked against the revision read. Refused as a conflict once the book or its move changed since the page read it, and while a move is under way.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `book` |
| Query | none |
| Body | `{ version: string }` |
| Reply | `{ book: JsonValue }` |

### `POST /api/v1/build/secrecy/books/:book/confirm`

Confirm: once the book reads right, LRE's old secrecy fields come off every moved entry; the undo copy stays.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `book` |
| Query | none |
| Body | `{ version: string }` |
| Reply | `{ book: JsonValue }` |

### `POST /api/v1/build/secrecy/books/:book/restore`

Restore secrecy as it was: every entry in the undo copy goes back as it stood before the move, byte for byte, after what he changed since is kept in the copy.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `book` |
| Query | none |
| Body | `{ version: string }` |
| Reply | `{ book: JsonValue }` |

### `GET /api/v1/chats/:chat/lore/books`

Every book of the user's by its id and name, for the Settings page's choice of the books the lore reads (`lore.books`): whether the chat has it attached, whether a character brought it, and when Lumiverse made it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`LoreBooks`](#lorebooks) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/lore/index`

The lore index of a chat, a page at a time in the order of the lore map's catalog: each entry of its books and its world with its id, keys, size, how it activates and revision, and the lines the index holds of it (the user's own, else the latest run's, an earlier revision's marked stale) with whether they are current.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | `{ items: LoreIndexRow[]; next: string | null }`, a page at a time |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `PUT /api/v1/chats/:chat/lore/index/:entry`

Your own lines for one entry of a chat's lore: its kind (any one line of text, not empty), its line (not empty), what it defines (each to a record by its id, a name given resolving to the one record of that name, else kept as written and shown unlinked) and its related entries (each an entry of the chat's lore, else refused). What you set stands over an indexing run's and outlives a run that redoes the entry; null takes yours off, and the run's shows again. Answers the entry as it now stands.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `entry` |
| Query | none |
| Body | `{ kind?: string | null; line?: string | null; defines?: { what: string; aspect: string }[] | null; related?: string[] | null }` |
| Reply | [`LoreIndexRow`](#loreindexrow) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/lore/index/jobs`

Starts a lore indexing job for a chat: the indexer's definition as a job of the owner's own, tied to no turn, handed the entries no run has indexed as they stand now a batch at a time. Refused, with the fact, where jobs are off or a limit of the day is reached.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`LoreIndexJob`](#loreindexjob) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/lore/index/status`

Where a chat's lore indexing stands: its entries and how many no run has indexed as they stand now, and the connection and model the indexer's definition runs on (its own, else his default).

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`LoreIndexStatus`](#loreindexstatus) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/lore/overlays`

The overlays on a chat's path, in the path's order: each with its entry and the entry's title, the note, the turn that wrote it (its place on the path, from 1, and its id) and who wrote it. A turn that was swiped away or deleted has none on the path.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`LoreOverlays`](#loreoverlays) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/lore/projection`

Whether the chat has the projection book on (the setting `lore.projection`, off unless he turns it on) and the book RPE made for it, which only that chat has attached.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`LoreProjectionState`](#loreprojectionstate) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/lore/projection/refresh`

Applies the chat's `lore.projection` setting now: on, the chat's own book of what the story changed and made is made or rewritten from the path as it stands; off, a book made while it was on is taken away. His own books are never touched.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`LoreProjectionRefreshed`](#loreprojectionrefreshed) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/lore/save`

Saves the chat's latest reply, or an excerpt of its messages (found whatever its spacing and case; text it does not hold word for word is saved at its latest reply), as a draft lore entry of the world the chat plays, with the message it came from. The title is its first words; nothing is committed; the same title twice gets a fresh id. A chat that plays no world is refused.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | `{ text?: string }` |
| Reply | `{ world: string; id: string }` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/turns/:turn/lore`

The lore Lumiverse activated for a turn's prompt, in the tag's order: each entry's lore map id, its id and book in Lumiverse, its title and how it activated where the tag says; none for a turn RPE holds no tag for, or one of another chat.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn` |
| Query | none |
| Body | none |
| Reply | [`TurnLoreReply`](#turnlorereply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/lore/proposals`

The proposals his agents drafted for his lore, newest first, a page at a time (every chat's when none is named, only those in a state when one is): each with the draft, the turn it came from and where it stands.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, Only the proposals drafted in this chat<br>`status` (may be left out): `"open" | "approved" | "rejected" | "refused"`, Only the proposals in this state<br>`limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | `{ items: LoreProposal[]; next: string | null }`, a page at a time |

### `POST /api/v1/lore/proposals/:id/approve`

Approves an open proposal, with his edits if he sends any: one write, to his Lumiverse book over HTTP as him, or to his world as its next revision, checked against the entry's revision when the draft was made. An edit changes only the passage it names. Refused (409) where the entry changed meanwhile, is gone, or a draft of his own of the world stands uncommitted; the proposal then says why.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `id` |
| Query | none |
| Body | `{ text?: string; title?: string; keys?: string[]; book?: string }` |
| Reply | [`LoreApproved`](#loreapproved) |

### `POST /api/v1/lore/proposals/:id/reject`

Rejects an open proposal: nothing is written. Answers the proposal as it now stands.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Query | none |
| Body | none |
| Reply | [`LoreRejected`](#lorerejected) |

### `GET /api/v1/lore/writes`

Every write RPE made to his lore, newest first, a page at a time: each with the entry before and after, so he can put it back.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | `{ items: LoreWrite[]; next: string | null }`, a page at a time |

### `POST /api/v1/lore/writes/:id/put-back`

Puts an entry back as it was before one of RPE's writes (an entry RPE made is taken away; one of his world goes back as the world's next revision), under the same check as a write: refused (409) where the entry changed since.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Query | none |
| Body | none |
| Reply | [`LorePutBack`](#loreputback) |

## Files

### `GET /api/v1/files`

Every file of the chat's view of the tree; with no chat, of the shipped level and the user's own.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose view of the tree is read; left out, the shipped level and the user's own |
| Body | none |
| Reply | [`TreeListingReply`](#treelistingreply) |

### `POST /api/v1/files-apply`

"Apply now": makes each lead's opening block of the chat's open session afresh from the files as they stand, there and then, and the next run of each takes it; says which session, or that none is open and the next one opens with the files as they stand. Nothing else carries it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`ApplyNowAsk`](#applynowask) |
| Reply | [`ApplyNowReply`](#applynowreply) |

### `POST /api/v1/files-copy`

Copies a file or folder to a path nothing stands at (the copy of a folder leaves its links out); a shipped file or folder is only read, and its copy is the user's own file; a file copied into a folder of guidance is a file of that kind, which the answer says. Never into the shipped level or a place RPE makes again.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`FileMoveAsk`](#filemoveask) |
| Reply | [`FileMovedReply`](#filemovedreply) |

### `GET /api/v1/files-diff/*`

A file's difference from the shipped file of its name, and what the updates that changed the shipped file since it was written changed of it, together and one by one.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `*` (the rest of the path) |
| Query | `chat` (may be left out): `string`, The chat whose view of the tree is read; left out, the shipped level and the user's own |
| Body | none |
| Reply | [`TreeDiffReply`](#treediffreply) |

### `POST /api/v1/files-folder`

Makes a folder of the user's, and the folders above it, at a path of a chat's view (a never-played chat is placed first); never a shipped one, or one RPE makes again.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`FolderAsk`](#folderask) |
| Reply | `{ path: string }` |

### `GET /api/v1/files-in-force/*`

The file a chat's agents are given by the name of the file at a path (a shipped file's, say), whether or not that file is there: the nearest level's file of that name, not switched off; read as one file of the tree is read. With no chat, of the shipped and global levels.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `*` (the rest of the path) |
| Query | `chat` (may be left out): `string`, The chat whose view of the tree is read; left out, the shipped level and the user's own<br>`line` (may be left out): `number`, The first line to read, from 1<br>`lines` (may be left out): `number`, How many lines to read; the `files.readLines` setting's when left out<br>`offset` (may be left out): `number`, Read bytes instead of lines: the first byte, with `length`<br>`length` (may be left out): `number`, How many bytes to read from `offset` |
| Body | none |
| Reply | [`TreeFileReply`](#treefilereply) |

### `GET /api/v1/files-list`

The chat's view of the tree read like a filesystem: one folder's files and folders a page at a time (the chat's own top, with the other levels' folders, when none is named), or a search by name and by text across every level, each file with whether RPH takes it and why not; with no chat, the shipped and global levels.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose view of the tree is read; left out, the shipped level and the user's own<br>`folder` (may be left out): `string`, The folder to list, by its path in the view; the chat's own top when left out<br>`search` (may be left out): `string`, Search every level for files whose path or text holds this, instead of listing a folder<br>`limit` (may be left out): `number`, How many entries a page holds; the `files.list.page` setting's when left out, and at most `files.list.maxPage`<br>`after` (may be left out): `string`, Where the page starts after: the `next` of the page before |
| Body | none |
| Reply | [`TreeListedReply`](#treelistedreply) |

### `POST /api/v1/files-move`

Renames or moves a file or folder of the user's to a path nothing stands at; a file moved into a folder of guidance is a file of that kind, which the answer says. Never a shipped file or one RPE makes again.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`FileMoveAsk`](#filemoveask) |
| Reply | [`FileMovedReply`](#filemovedreply) |

### `PUT /api/v1/files-off/*`

Switches a file's name off or on again in the `stack.off` list of a level's config, which is what "Delete" on a shipped file does; for a hooks file, one hook of it by its name; says the file as the listing now shows it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `*` (the rest of the path) |
| Query | none |
| Body | [`FileSwitchAsk`](#fileswitchask) |
| Reply | [`FileWrittenReply`](#filewrittenreply) |

### `PUT /api/v1/files-pin/*`

Pins a file for an agent, or takes the pin away, in the `stack.pins` list of a level's config (the global level's, or a chat's): the agent is handed the file whole at the start of each of its runs. A path the view does not hold is refused; says the file as the listing now shows it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `*` (the rest of the path) |
| Query | none |
| Body | [`FilePinAsk`](#filepinask) |
| Reply | [`FileWrittenReply`](#filewrittenreply) |

### `GET /api/v1/files-pins`

Every pin the levels' configs hold for a chat (with no chat, the global level's), with whether its file is in the view and whether a definition names its agent: a pin of a file that is gone or of an agent no definition names is listed as such, never dropped.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose view of the tree is read; left out, the shipped level and the user's own |
| Body | none |
| Reply | [`FilePins`](#filepins) |

### `POST /api/v1/files-preview`

A prompt part or a tool's description rendered as RPH renders it for a chat, as saved or as he drafts it, its fields filled from its last use there, with any problem in it; nothing is written.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | `{ path: string; chat?: string; text?: string }` |
| Reply | [`PartPreviewReply`](#partpreviewreply) |

### `POST /api/v1/files-prune`

Prunes a chat's old turn folders as the chat's retention setting says, never while a turn of it is going on; says what it took away.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`PruneAsk`](#pruneask) |
| Reply | `{ pruned: PrunedShown }` |

### `GET /api/v1/files-raw/*`

One file of the tree whole, as it is on disk, for a download: its bytes with its name. `chat` (a query) names the chat whose view the path is of; with none, the shipped level and the user's own.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `*` (the rest of the path) |
| Answers | the file's bytes, `application/octet-stream`, with its name in `content-disposition: attachment`; 404 for no such file |

### `POST /api/v1/files-split`

Splits a user's whole-file agent definition from an earlier build into its own folder at its level (carrying only in-force differences from shipped text, or splitting an own agent whole), removing the `.md` copy and keeping it as an earlier version regardless of `files.versionsKept`; with `preview: true`, previews without writing.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`FileSplitAsk`](#filesplitask) |
| Reply | [`FileSplitReply`](#filesplitreply) |

### `GET /api/v1/files-splits`

Lists every whole-file agent definition from an earlier build at a user's level (global, character, chat), with what "Split into its own files" would carry and leave, and any header lines overridden by a profile or connection's effort in some chat.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose levels are read beside the user's own; left out, every chat<br>`path` (may be left out): `string`, One whole-file definition alone, by its path in the chat's view<br>`level` (may be left out): `"global" | "character" | "chat"`, The level the whole-file definition stands at |
| Body | none |
| Reply | [`FileSplitsReply`](#filesplitsreply) |

### `GET /api/v1/files-stack`

The exact stack an agent gets in a chat, part by part, each with the file it comes from and its text, and the briefing's parts with the situations that add them; then what the agent is handed whole at the start of each run, in the order it is handed (what its definition lists in `given:`, then each file pinned for it), each with why it is there. With no chat, the stack the shipped and global levels give.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat the agent runs in; left out, the shipped and global levels alone<br>`agent`: `string`, The agent's definition<br>`as` (may be left out): `"session" | "helper" | "fork" | "job" | "job-helper" | "reader" | "talk"`, The way the agent is run<br>`for` (may be left out): `string`, The purpose the agent is run for<br>`playingUser` (may be left out): `boolean`, Whether the agent plays the user's own character<br>`session` (may be left out): `string`, The session key |
| Body | none |
| Reply | [`StackReply`](#stackreply) |

### `GET /api/v1/files-updates`

The user's own files that stand behind the shipped files of their names: each a copy made from a shipped text that updates have changed since or taken away, so what they brought is not in it and does not reach his agents. For each: where it is, when the update came, how much it changed, whether its changes would merge into the copy cleanly or leave places to settle, whether the copy is the shipped text unchanged, and whether he settled it already. A copy of a shipped file the shippers' moves lists move to a new name is listed with the new place at its own level and what carrying it there comes to (whether a file of his stands there already, the names of his config it carries, the merge at the new name); one of a file they split, with where its parts went; and what of the lists is offered nothing, with why. Of the user's own level and the levels of the chat named, or of every chat's with none; only each level's top and its folders of guidance are read. With `path`, one file alone, with the update's changes line by line and the merged text. Nothing is written.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose levels are read beside the user's own: its own and its character's. Left out, the levels of every chat<br>`path` (may be left out): `string`, One file alone, by its path in the chat's view: answered with what the updates changed line by line and what a merge would come to<br>`level` (may be left out): `"global" | "character" | "chat"`, With `path`: the level the user's own file of that name is at, where the path names another level's file of the name (the shipped one's) |
| Body | none |
| Reply | [`FileUpdatesReply`](#fileupdatesreply) |

### `POST /api/v1/files-updates/apply`

Does with an update that waits for one of the user's own files what he chose: `merge` writes his file with the update's changes brought into it (the text before is kept as an earlier version), and where the merge leaves places to settle writes nothing and answers the merged text with them marked; `shipped` takes his file away so the shipped one is in force, his text kept as an earlier version; `keep` leaves his file as it is and settles the update for it, until a later one changes the shipped file; `text` writes a text he settled by hand; `carry`, for a copy of a shipped file the shippers' moves lists move to a new name, writes the merge (or with `text` the text he settled) at the new name at his own level, carries his config's names of the old item, and takes the copy away where it stood, its text kept as an earlier version; where the merge leaves places to settle it writes nothing and answers the merged text, and a file of his at the new place is never written over. A copy he never changed, and a merge that comes out the shipped file itself, are taken away as `shipped` does. A file that changed since `expect` was read is answered 409 with its `hash` now, and nothing is done.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`FileUpdateApplyAsk`](#fileupdateapplyask) |
| Reply | [`FileUpdateApplied`](#fileupdateapplied) |

### `POST /api/v1/files-updates/apply-all`

"Bring all up to date": applies every clean waiting file update, moved-settings carry, and clean whole-file split (or previews them without writing when `preview: true`), and lists the rest with why each was left.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`FileUpdatesApplyAllAsk`](#fileupdatesapplyallask) |
| Reply | [`FileUpdatesApplyAllReply`](#fileupdatesapplyallreply) |

### `GET /api/v1/files-versions`

The files of the chat's view that have earlier versions kept, each with how many there are, when the newest was kept and whether the file is gone: a file deleted without its versions has them listed here by its name. With no chat, the global level's.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose view of the tree is read; left out, the shipped level and the user's own |
| Body | none |
| Reply | [`VersionedFilesReply`](#versionedfilesreply) |

### `GET /api/v1/files-versions/*`

The earlier versions kept of one of the user's own files (each save keeps the text before it, up to the `files.versionsKept` setting), the newest first, each with when it was kept, its size and its hash; with `at`, that version whole. A deleted file is asked for by the name it had, and answered `gone`.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `*` (the rest of the path) |
| Query | `chat` (may be left out): `string`, The chat whose view of the tree is read; left out, the shipped level and the user's own<br>`at` (may be left out): `number`, The time of the version to read whole, as the list gives it (`at`) |
| Body | none |
| Reply | [`FileVersionsReply`](#fileversionsreply) |

### `GET /api/v1/files/*`

One file of the tree, as text: a short file whole, a long one the lines (`line`, `lines`) or the bytes (`offset`, `length`) asked for, `files.readLines` lines when it asks for none; with the file's size, its count of lines, the hash of the whole file (a write's `expect`) and whether it goes on.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `*` (the rest of the path) |
| Query | `chat` (may be left out): `string`, The chat whose view of the tree is read; left out, the shipped level and the user's own<br>`line` (may be left out): `number`, The first line to read, from 1<br>`lines` (may be left out): `number`, How many lines to read; the `files.readLines` setting's when left out<br>`offset` (may be left out): `number`, Read bytes instead of lines: the first byte, with `length`<br>`length` (may be left out): `number`, How many bytes to read from `offset` |
| Body | none |
| Reply | [`TreeFileReply`](#treefilereply) |

### `PUT /api/v1/files/*`

Writes a file's whole text as the user at a level (for a file of another level, the user's own file of its name there); says the file as the listing now shows it. With `expect`, the hash a read of the file gave, it writes only if the file is still as that read found it: a file that has changed since, or is gone, is answered 409 with its `hash` now (null where it is gone) and nothing is written.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `*` (the rest of the path) |
| Query | none |
| Body | [`FileWriteAsk`](#filewriteask) |
| Reply | [`FileWrittenReply`](#filewrittenreply) |

### `DELETE /api/v1/files/*`

Removes a file of the user's; for one in place of a default, that is resetting to the default. The text it held is kept as its last earlier version, and its earlier versions stay, listed by its name (`/api/v1/files-versions`), unless `dropVersions` says they go with it. "Delete" on a shipped file writes its name in the `stack.off` list of the level named (the chat's when a chat is named, else the global level's), so the shipped file stays and is not in force. A folder of the user's goes when it is empty; one that holds anything is refused in words that say what it holds, until `contents` asks for it to go with all it holds.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `*` (the rest of the path) |
| Query | `chat` (may be left out): `string`, The chat whose view of the tree is read; left out, the shipped level and the user's own<br>`level` (may be left out): `"global" | "chat"`, For a shipped file, the level whose `stack.off` list takes its name; the chat's when a chat is named, else the global level's<br>`contents` (may be left out): `boolean`, For a folder that holds files or folders: true deletes it with all it holds; left out, it is refused and the answer says what it holds<br>`dropVersions` (may be left out): `boolean`, True: the earlier versions kept of the file (of every file in the folder) go with it; left out, they are kept |
| Body | none |
| Reply | `{ removed: string; switchedOff?: LayerLevel }` |

### `GET /api/v1/storage`

What the tree takes, a page of chats at a time from the sizes RPE keeps (a chat not measured yet is measured meanwhile and shows its sizes at the next read): each chat's folder by area and its rows of the database, the user's own level, the shipped level, and RPE's database file with what no chat's rows take of it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `limit` (may be left out): `number`, How many chats a page holds; the `storage.page` setting's when left out, and at most `files.list.maxPage`<br>`after` (may be left out): `string`, The chat after which the page starts: the `next` of the page before |
| Body | none |
| Reply | [`StorageReply`](#storagereply) |

### `POST /api/v1/storage-prune`

Prunes on request, asked first: without `plan` it answers which places would go (of a chat, or by a setting of every chat with no turn going on: old turn folders, closed sessions' folders with their databases (a scene's shared windows stay), workspace files untouched for their days, jobs of no chat's sessions, empty folders RPE drew, decided suggestions and note versions past what is kept; Tidy now, every one of those by its setting; one scene's or the chat's own shared window named by its folder, with the windows inside it; a deleted chat's other files, its standing sessions and windows among them; the backup or copy of the database named), how many files and bytes, and a plan standing for exactly that; with the plan it takes exactly that, or nothing if the tree has changed since. Never a turn going on, his own files, the notes, what the migration carried, a session open or at work, the session the chat's newest scene is in, a standing session of a living chat, or a window while the chat's work goes on (a turn, a stretch of a standing session, a job).

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`StoragePruneAsk`](#storagepruneask) |
| Reply | [`StoragePruneReply`](#storageprunereply) |

### `GET /api/v1/storage/chat`

What a chat keeps beyond its turns, read from its folder and from RPH: each standing session (its folder, its size and its database's, its key, whom it plays, whether it is at work, its stretches, its newest stretch on the chat's line and the words waiting for it), each shared window of its scenes and its own (its name, life, folder, the session keeping a scene's and whether that is closed, its size, when it was last written, the windows inside it), and its turns' windows by count and size. Nothing is changed.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat`: `string`, The chat whose keeping is listed |
| Body | none |
| Reply | [`ChatKeepingReply`](#chatkeepingreply) |

### `POST /api/v1/storage/compact`

Compacts a chat's database (`VACUUM`) through RPH, reclaiming free room unless work is under way.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`CompactAsk`](#compactask) |
| Reply | [`CompactReply`](#compactreply) |

### `GET /api/v1/storage/kinds`

Each kind RPE keeps (notes, the lasting workspace, versions of notes, suggestions, turn folders kept whole and pruned, sessions' databases, session files of earlier builds, sessions' other files, standing sessions, shared windows of scenes and chats, sessions of jobs of no chat, empty folders, the user's files, what the migration carried, the shipped level, the database, the migration's backups, copies of the database, archives) with how many, how big, the oldest, how long it is kept and by which setting, what its press prunes by that setting, when the user last pruned, and the tidy's last run by itself with what it took.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`StorageKindsReply`](#storagekindsreply) |

### `GET /api/v1/storage/notes`

A chat's largest notes, and those agents rewrote most.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat`: `string`, The chat whose notes are listed<br>`limit` (may be left out): `number`, How many of each; the Storage page's setting when left out, and at most its largest |
| Body | none |
| Reply | [`NotesReply`](#notesreply) |

### `GET /api/v1/suggestions`

A chat's suggestions from the agents (every chat's when none is named), newest first, each with what it would change and the level accepting it writes at.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose view of the tree is read; left out, the shipped level and the user's own<br>`state` (may be left out): [`SuggestionStatus`](#suggestionstatus), Only the suggestions in this state |
| Body | none |
| Reply | [`SuggestionsReply`](#suggestionsreply) |

### `POST /api/v1/suggestions/:id/accept`

Accepts a suggestion as it is or edited, writing it as the user at the level named, or where the suggestion says it writes; says the suggestion as it now stands and the file.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `id` |
| Query | none |
| Body | [`SuggestionAcceptAsk`](#suggestionacceptask) |
| Reply | [`SuggestionAcceptedReply`](#suggestionacceptedreply) |

### `POST /api/v1/suggestions/:id/dismiss`

Dismisses a suggestion; says the suggestion as it now stands.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Query | none |
| Body | none |
| Reply | [`SuggestionDismissedReply`](#suggestiondismissedreply) |

## Sessions

### `GET /api/v1/chats/:chat/sessions`

A chat's sessions in the order they were opened, a page at a time: scenes, and the sessions of its sub-agents, jobs and talks, each with where it stands. Listed from the chat's index; no session file is read.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | `{ items: SessionShown[]; next: string | null }`, a page at a time |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/sessions/:session`

One session with what its next turn would carry in the mode asked for (continuing when none is) and each of its compactions, whether it still stands or was undone.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `session` |
| Query | `carry` (may be left out): [`CarryMode`](#carrymode), Which carry mode to show: continuing, records or nothing; continuing when left out |
| Body | none |
| Reply | [`SessionRead`](#sessionread) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/sessions/:session/close`

Closes the Author's open scene as his own change, placed after the chat's newest turn: the close is written in the story record, and the scene's session closes with it, hung after that turn so that its Undo, a swipe or a delete of that turn takes the closing back. Refused while a turn of the chat runs, for a session that is not a scene's, or one closed already.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `session` |
| Query | none |
| Body | none |
| Reply | [`SessionClosed`](#sessionclosed) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/sessions/:session/compact`

Asks for the open session to be compacted: it runs at the session's next turn, the Author first given its chance to save what it wants kept.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `session` |
| Query | none |
| Body | none |
| Reply | [`SessionCompactAnswer`](#sessioncompactanswer) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/sessions/:session/reopen`

His Undo of a close: takes back the change the close answered with, so the scene stands open in the story record, and opens the session again.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `session` |
| Query | none |
| Body | [`SessionReopenAsk`](#sessionreopenask) |
| Reply | [`SessionOne`](#sessionone) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/sessions/:session/turns`

The turns played in a session, newest first, a page at a time: each with its number on the chat's path (none where it left the path), when RPE received it and the runs of RPE's that ran in this session on it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `session` |
| Query | `limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | `{ items: SessionTurnRow[]; next: string | null }`, a page at a time |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/sessions/:session/uncompact`

Undoes one compaction of a session by its id: from its next turn the turns the summary stood for are carried whole again, until a later compaction; the file keeps both. Answers the session's compactions.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `session` |
| Query | none |
| Body | [`SessionUncompactAsk`](#sessionuncompactask) |
| Reply | [`SessionCompactions`](#sessioncompactions) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/sessions/housekeeping`

Preview of Housekeeping now for the chat: each session's size, what by-hand would let go, and what by-each-session would call.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`HousekeepingPreviewReply`](#housekeepingpreviewreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/sessions/housekeeping`

Runs or previews Housekeeping now for the chat: by hand (zero model calls) or by each session (for: tidy, ordered people -> heads -> Author).

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`HousekeepingAsk`](#housekeepingask) |
| Reply | [`HousekeepingReply`](#housekeepingreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/sessions/standing`

The chat's standing sessions for the Sessions page: each named by whom it plays (with Cast sheet link) or its lane, what it is doing, its window size against tellTokens, its largest held items, and when it last put itself in order. Ordered people first, then heads, the Author last.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`StandingSessionsReply`](#standingsessionsreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/sessions/standing/:key/holding`

What one standing session currently holds in its window, largest first, for the Sessions page's Let go… press.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `key` |
| Query | none |
| Body | none |
| Reply | [`StandingHoldingReply`](#standingholdingreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/sessions/standing/:key/let-go`

Lets named items of one standing session's window go, or hands it off to a fresh window with a note, calling no model.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `key` |
| Query | none |
| Body | [`SessionLetGoAsk`](#sessionletgoask) |
| Reply | [`SessionLetGoReply`](#sessionletgoreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/sessions/standing/:key/pause`

Pauses one standing session before its next call, or resumes it when go is true.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `key` |
| Query | none |
| Body | [`SessionPauseAsk`](#sessionpauseask) |
| Reply | [`SessionControlReply`](#sessioncontrolreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/sessions/standing/:key/say`

Says the user's own word to one standing session of the chat.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `key` |
| Query | none |
| Body | [`SessionSayAsk`](#sessionsayask) |
| Reply | [`SessionSayReply`](#sessionsayreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/sessions/standing/:key/stop`

Stops one standing session's current piece of work.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `key` |
| Query | none |
| Body | none |
| Reply | [`SessionControlReply`](#sessioncontrolreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/sessions/standing/:key/tidy`

Asks one standing session to put itself in order (for: tidy), lets its earlier pieces go by hand with zero model calls, or previews what it would do.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `key` |
| Query | none |
| Body | [`SessionTidyAsk`](#sessiontidyask) |
| Reply | [`SessionTidyReply`](#sessiontidyreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/sessions/measurements`

The kept reports of the session measurement, newest received first, a page at a time: each with when it ran, the connection and model it ran on, the judging connection and whether its recommendation is written. One report whole is read by its id.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | `{ items: MeasurementRow[]; next: string | null }`, a page at a time |

### `POST /api/v1/sessions/measurements`

Keeps a report of the session measurement, whole as it was sent: the three carry modes as played (each turn's tokens, time and calls, totals and medians, each planted decision with its check and the judge's answer, the look-ups and the repeated ones), when and on what it ran, and the recommendation of whoever ran it (blank until they write it). Every report is kept; one that does not fit its type is refused. Nothing here changes a setting: the default carry mode changes only when he presses it on the Sessions page.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`MeasurementReport`](#measurementreport) |
| Reply | [`MeasurementKept`](#measurementkept) |

### `GET /api/v1/sessions/measurements/:id`

One kept report of the session measurement, whole as it was sent, with when RPE received it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Query | none |
| Body | none |
| Reply | [`MeasurementRead`](#measurementread) |

## Jobs

### `GET /api/v1/bootstrap`

The chats the last migration carried, a page at a time, each with how its bootstrap stands (no job yet, queued, held, running, waiting for his word, or ended), its newest bootstrap job, and that job's question when it waits.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | `{ items: CarriedBootstrap[]; next: string | null }`, a page at a time |

### `POST /api/v1/bootstrap`

Starts the bootstrap job for the chats named, or for every chat the last migration carried, one after another, each with his choice of what to relive and his token limit if he sets one; says which started and which were refused, and why.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`BootstrapBatchAsk`](#bootstrapbatchask) |
| Reply | [`BootstrapBatchReply`](#bootstrapbatchreply) |

### `GET /api/v1/chats/:chat/bootstrap`

A chat's bootstrap: the six facts of "done enough"; the start as it stands (whether the skill is in force, the relive words it offers, the token limit at which a job asks, how a cached token counts, and each cap on a bootstrap job's run); the chat's bootstrap jobs under way; and the question of each that waits for his word.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`BootstrapChatReply`](#bootstrapchatreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/bootstrap`

Starts a chat's bootstrap job (taking on a story with a past), with his choice of what to relive (a word the skill offers, or none) and his own token limit for this job if he sets one; a second start while one is under way begins a second job. A start that is refused is answered in words, with nothing started.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`BootstrapStartAsk`](#bootstrapstartask) |
| Reply | [`JobView`](#jobview) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/bootstrap/:job/answer`

His word to a bootstrap job of the chat that waits for it at its token limit: go on in its own session, asking again after `more` tokens (its token limit again when left out), or end with what it has.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `job` |
| Query | none |
| Body | [`BootstrapAnswerAsk`](#bootstrapanswerask) |
| Reply | [`JobView`](#jobview) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/bootstrap/jobs`

A chat's bootstrap jobs a page at a time, the newest started first, each with what it was given and how it stands or ended.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | `{ items: BootstrapJobShown[]; next: string | null }`, a page at a time |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/jobs`

He starts a job of the chat, as his own and tied to no turn, with any agent definition, its brief, what it is given and limits of its own.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`JobStartAsk`](#jobstartask) |
| Reply | [`JobReply`](#jobreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/chats/:chat/jobs/cast-presses`

Reads the previews for the Cast page's three presses (Weigh what is carried, Go over what is known, Prepare the understudy) and the chat's Cast press jobs listed with the work owed.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`CastPressesReply`](#castpressesreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/jobs/known`

Cast page press Go over what is known: starts one job of the keeper (for: known) to go over what each person is recorded as knowing against what they have since lived, one person at a time.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`CastKnownAsk`](#castknownask) |
| Reply | [`CastKnownReply`](#castknownreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/jobs/prepare`

Cast page press Prepare the understudy: starts a job (for: prepare) of the player character's understudy session to take in the persona and what the player has said and done in this chat, as its own. Refuses cleanly when cast.understudy is off or the session has already lived part of the story.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`CastPrepareReply`](#castpreparereply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/jobs/take-in`

He starts jobs of the chat, as his own and tied to no turn, in which the agent that plays a character works on its record: its own session, a principal's or a supporting character's in no group (the character definition, playing it), a group member's group's session (the ensemble definition, playing the group, one job for the members of it named). For take-in (for left out), it takes in what it has perceived and not yet taken in, briefed by the line take_in, or take_in_members for a group, of `.prompts/cast-jobs.md`; where a great deal waits, its agent hands it out in batches to instances of itself (the setting cast.takeInTokens). A character with no playing session cannot start either job. For in-order, it puts the record in order (takes in what waits, files the carried files, settles the mind), briefed by in_order or in_order_members; all true names every character a session plays that has something waiting (a perception not taken in, a carried file not filed, a mind larger than cast.mindTokens). Each name is found as the cast finds it, and two names of one character start one job. A character whose job was not started is answered with why, in the words of `.prompts/cast-answers.md` or RPE's own: a name the cast does not hold (no_character); a job of the chat going on for that character, of either work, which is named in its own line (page_take_in_going for a take-in, page_in_order_going for a record being put in order; a job of its session for anything else, or of its group's session for other members, holds nothing back); a character no session plays (page_take_in_not_played or page_in_order_not_played) or, for in-order, one with nothing waiting (page_in_order_nothing). The others' jobs are started all the same.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`TakeInAsk`](#takeinask) |
| Reply | [`TakeInReply`](#takeinreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/jobs/weigh`

Cast page press Weigh what is carried: starts a job (for: weigh) per character session (or ensemble group session) so each person weighs their carried plans and wants.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`CastWeighAsk`](#castweighask) |
| Reply | [`TakeInReply`](#takeinreply) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/jobs`

His jobs a page at a time (the setting jobs.page, at most jobs.maxPage), of every chat or of one, in the states named or in any, the newest started first, each by its row: what a list shows of it, its whole read by its id.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, Only the jobs of this chat<br>`state` (may be left out): `string`, Only the jobs in these states, a comma between two: running,asking. Each is one of queued, held, running, asking, done, failed, cancelled, off-path, interrupted<br>`limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | `{ items: JobRow[]; next: string | null }`, a page at a time |

### `POST /api/v1/jobs`

He starts a job of no chat, as his own and tied to no turn, with any agent definition, its brief, what it is given and limits of its own.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`JobStartAsk`](#jobstartask) |
| Reply | [`JobReply`](#jobreply) |

### `GET /api/v1/jobs/:job`

One job: its record, its run's trace, what its run spent by agent, and how full each of its agents' windows is while it runs.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job` |
| Query | `trace` (may be left out): `"all" | "line" | "none"`, Which trace records to include: "all" (default) returns the full trace; "line" returns lifecycle records without model traffic; "none" omits trace records |
| Body | none |
| Reply | [`JobShownReply`](#jobshownreply) |
| Long | over TCP it answers at once, status 202, with `{ answer: <id> }`, and its reply is read from `GET /api/v1/answers/:id` once ready |

### `POST /api/v1/jobs/:job/answer`

Answers a job that asks whether to go on: it goes on in its own session, to the point it asks at next (none: it asks no more), or ends with what it has.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `job` |
| Query | none |
| Body | `{ press?: SteerPress; question?: string; questionRev?: string; go: "on"; askAt?: number } | { press?: SteerPress; question?: string; questionRev?: string; go: "end" }` |
| Reply | `{ job?: JobView; receipt: CommandReceipt; done?: boolean }` |

### `POST /api/v1/jobs/:job/cancel`

Cancels a job; one that has ended already is given as it ended.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job` |
| Query | `op` (may be left out): `string`<br>`generation` (may be left out): `string`<br>`rev` (may be left out): `string`<br>`epoch` (may be left out): `string`<br>`run` (may be left out): `string`<br>`turn` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`sessionIncarnation` (may be left out): `string`<br>`confirmTurn` (may be left out): `string`<br>`chat` (may be left out): `string` |
| Body | none |
| Reply | `{ job?: JobView; receipt: CommandReceipt; done?: boolean }` |

### `GET /api/v1/jobs/:job/changes`

What a job recorded, change by change, with its source, what it cites, whether it applied and what undid it, beside the gap checks, consents and rules the job was told.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job` |
| Query | none |
| Body | none |
| Reply | [`JobChangesReply`](#jobchangesreply) |

### `POST /api/v1/jobs/:job/changes/:change/undo`

Undoes one change a job recorded, as his own: the changes reversing it are recorded at the chat's head, citing it. Says what was recorded and what is left, as report codes and in the play answers' words.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job`, `change` |
| Query | none |
| Body | none |
| Reply | [`UndoReply`](#undoreply) |

### `POST /api/v1/jobs/:job/continue`

Carries on a job that stopped at one of its own limits, from its own session where it stood, with more of each limit named.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `job` |
| Query | none |
| Body | `{ limits?: JobLimitsAsk }` |
| Reply | [`JobReply`](#jobreply) |

### `POST /api/v1/jobs/:job/hold`

Holds a job that waits for a place: it keeps its place and does not start until let go.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job` |
| Query | `op` (may be left out): `string`<br>`generation` (may be left out): `string`<br>`rev` (may be left out): `string`<br>`epoch` (may be left out): `string`<br>`run` (may be left out): `string`<br>`turn` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`sessionIncarnation` (may be left out): `string`<br>`confirmTurn` (may be left out): `string`<br>`chat` (may be left out): `string` |
| Body | none |
| Reply | `{ job?: JobView; receipt: CommandReceipt; done?: boolean }` |

### `POST /api/v1/jobs/:job/pause`

Pauses a running job: every agent of its run waits at its next call until he lets it go.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job` |
| Query | `op` (may be left out): `string`<br>`generation` (may be left out): `string`<br>`rev` (may be left out): `string`<br>`epoch` (may be left out): `string`<br>`run` (may be left out): `string`<br>`turn` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`sessionIncarnation` (may be left out): `string`<br>`confirmTurn` (may be left out): `string`<br>`chat` (may be left out): `string` |
| Body | none |
| Reply | `{ job?: JobView; receipt: CommandReceipt; done?: boolean }` |

### `GET /api/v1/jobs/:job/questions`

The questions a job of his asked: each call held for his word (in a job he started himself, the Assistant's tools that destroy or stop wait for it), waiting first, then in the order asked, with his answer once given.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job` |
| Query | none |
| Body | none |
| Reply | `{ questions: CardQuestion[]; approval?: { id: string; call: string; press: { generation: string; epoch: string; attempt: string; rev: string; run: string; turn?: string; chat: string | null; sessionIncarnation?: string } }; historyOmitted?: boolean }` |

### `POST /api/v1/jobs/:job/questions/:question/answer`

His word on a question a job of his waits on: go ahead, or not with a reason the agent is given. Says whether it reached a question that was waiting.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `job`, `question` |
| Query | none |
| Body | [`ApprovalAnswerBody`](#approvalanswerbody) |
| Reply | [`ApprovalAnswerReply`](#approvalanswerreply) |

### `GET /api/v1/jobs/:job/record`

One job whole, as RPH keeps it, without its run's work: what a page shows of a job it opens, its trace read apart.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job` |
| Query | `generation` (may be left out): `string`<br>`rev` (may be left out): `string`<br>`session` (may be left out): `string`<br>`chat` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid) |
| Body | none |
| Reply | `{ job: JobView; observation: { job: string; scope: RunScope; press: { generation: string; rev: string; chat: string | null; epoch: string; attempt: string; turn?: string; run?: string } } | null; lastCallError: string | null }` |

### `POST /api/v1/jobs/:job/release`

Lets go a job he held while it waited, or one he paused while it ran.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job` |
| Query | `op` (may be left out): `string`<br>`generation` (may be left out): `string`<br>`rev` (may be left out): `string`<br>`epoch` (may be left out): `string`<br>`run` (may be left out): `string`<br>`turn` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`sessionIncarnation` (may be left out): `string`<br>`confirmTurn` (may be left out): `string`<br>`chat` (may be left out): `string` |
| Body | none |
| Reply | `{ job?: JobView; receipt: CommandReceipt; done?: boolean }` |

### `POST /api/v1/jobs/:job/restart`

Starts again a job that was interrupted by a restart, failed or was cancelled: a new job of his with the same agent, brief, attachments and limits, tied to no turn.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job` |
| Query | none |
| Body | none |
| Reply | [`JobReply`](#jobreply) |

### `GET /api/v1/jobs/:job/resumable`

What of a job that was interrupted by a restart, failed or was cancelled can be gone on with: its first agent's whole answers as points to go back to, and whether its work is whole (false: rebuilt without its thinking); or why it cannot be.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job` |
| Query | none |
| Body | none |
| Reply | [`JobResumable`](#jobresumable) |

### `POST /api/v1/jobs/:job/resume`

Goes on with a job that was interrupted by a restart, failed or was cancelled, the same job, from the last call its own session holds, with what it had done and spent: as it stood, or on another connection, model or effort for its first agent, from an earlier point of its work (what its tools wrote after it stands), or with more of its limits, as the body says.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `job` |
| Query | none |
| Body | `{ connection?: string; model?: string; effort?: Effort; from?: number; more?: JobLimitsAsk }` |
| Reply | [`JobReply`](#jobreply) |

### `GET /api/v1/jobs/:job/told`

What a job he started (which belongs to no turn) was told as it went: its gap checks, consents and rules fired.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job` |
| Query | none |
| Body | none |
| Reply | [`JobToldReply`](#jobtoldreply) |

### `POST /api/v1/jobs/:job/undo`

Undoes all a job recorded that no change of his undid yet, the newest first, as his own. Says what was recorded and what is left, as report codes and in the play answers' words.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job` |
| Query | none |
| Body | none |
| Reply | [`UndoReply`](#undoreply) |

### `POST /api/v1/jobs/:job/word`

Says a word to a running job's lead, which hears it at its next call as his.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `job` |
| Query | none |
| Body | `{ text: string; press?: SteerPress }` |
| Reply | `{ job?: JobView; receipt: CommandReceipt; done?: boolean }` |

### `GET /api/v1/jobs/switches`

His switches over all his jobs, and the limits in force for jobs (for the chat's levels, or the shared ones) with the use each is held against over the last 24 hours.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose levels the limits are read for; the shared levels when left out |
| Body | none |
| Reply | [`JobSwitchesReply`](#jobswitchesreply) |

### `POST /api/v1/jobs/switches`

Switches all his jobs off or on, holds them or lets them go, and answers the switches with the limits in force.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | `{ off?: boolean; held?: boolean }` |
| Reply | [`JobSwitchesReply`](#jobswitchesreply) |

## Agents

### `GET /api/v1/agents`

Every definition in force for a chat, or for none, resolved for an optional scenario (`as`, `for`, `playingUser`, `session`): its file, level, what it replaces, whether it is off, its effort and limits, its tools, what it reads and is given, what it runs on, and whether this is before the first turn after an update.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose stack of definitions is read; left out, the shipped level and the user's own<br>`as` (may be left out): [`AgentWay`](#agentway), A way the agent is run: session, helper, fork, job, job-helper, reader, or talk<br>`for` (may be left out): `string`, A purpose the agent is run for (table, take-in, referee, ...)<br>`playingUser` (may be left out): `boolean`, Whether the agent plays the user's own character<br>`session` (may be left out): `string`, The session key |
| Body | none |
| Reply | [`AgentsReply`](#agentsreply) |

### `POST /api/v1/agents/:agent/copy`

Copies an agent into a new agent folder at the global level (`@global/.agents/<name>/`), never as a whole-file `.md` copy.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `agent` |
| Query | none |
| Body | [`AgentCopyBody`](#agentcopybody) |
| Reply | [`AgentCopiedReply`](#agentcopiedreply) |

### `GET /api/v1/agents/:agent/detail`

Scenario-aware six-part inspector for one agent: its files by name, resolved keys with file and level, declared scenarios, general keys shadowed by a scenario section, tool/right disagreements, runs that fell to general keys, user own words, and shipped/replaced parts.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `agent` |
| Query | `chat` (may be left out): `string`, The chat whose stack of definitions is read; left out, the shipped level and the user's own<br>`as` (may be left out): [`AgentWay`](#agentway), A way the agent is run: session, helper, fork, job, job-helper, reader, or talk<br>`for` (may be left out): `string`, A purpose the agent is run for (table, take-in, referee, ...)<br>`playingUser` (may be left out): `boolean`, Whether the agent plays the user's own character<br>`session` (may be left out): `string`, The session key |
| Body | none |
| Reply | [`AgentDetailReply`](#agentdetailreply) |

### `GET /api/v1/agents/:agent/handed`

What an agent is handed before it does anything in a chat (for an optional scenario), part by part: each part of its opening with its characters and tokens (those the briefing is handed for a situation listed with their situations, not counted), the block whole, each tool of its fixed list and the list whole against the most the user allows, their sum, and a lead's kept block and list where its session is open.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `agent` |
| Query | `chat` (may be left out): `string`, The chat whose stack of definitions is read; left out, the shipped level and the user's own<br>`as` (may be left out): [`AgentWay`](#agentway), A way the agent is run: session, helper, fork, job, job-helper, reader, or talk<br>`for` (may be left out): `string`, A purpose the agent is run for (table, take-in, referee, ...)<br>`playingUser` (may be left out): `boolean`, Whether the agent plays the user's own character<br>`session` (may be left out): `string`, The session key |
| Body | none |
| Reply | [`Handed`](#handed) |

### `PUT /api/v1/agents/:agent/key`

Writes or removes one key in one YAML file (`agent`, `config`, `tools`, `skills`, `permissions`, `context`) of an agent's folder at a user level, leaving every other line and comment byte-for-byte intact and keeping earlier versions.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `agent` |
| Query | none |
| Body | [`AgentKeyWriteBody`](#agentkeywritebody) |
| Reply | [`AgentKeyWrittenReply`](#agentkeywrittenreply) |

### `PUT /api/v1/agents/:agent/part`

Writes or removes one markdown part of an agent's folder (`own` for `<agent>.md`, or `identity`, `system-prompt`, or a named part). Empty text removes the user's part at that level.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `agent` |
| Query | none |
| Body | [`AgentPartWriteBody`](#agentpartwritebody) |
| Reply | [`AgentPartWrittenReply`](#agentpartwrittenreply) |

### `GET /api/v1/agents/:agent/tools`

The fixed list of tools an agent's requests carry in a chat (for an optional scenario), as declared and counted in tokens, and every tool the registry holds there, so one a definition lists and nobody registers can be told.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `agent` |
| Query | `chat` (may be left out): `string`, The chat whose stack of definitions is read; left out, the shipped level and the user's own<br>`as` (may be left out): [`AgentWay`](#agentway), A way the agent is run: session, helper, fork, job, job-helper, reader, or talk<br>`for` (may be left out): `string`, A purpose the agent is run for (table, take-in, referee, ...)<br>`playingUser` (may be left out): `boolean`, Whether the agent plays the user's own character<br>`session` (may be left out): `string`, The session key |
| Body | none |
| Reply | [`AgentToolsReply`](#agenttoolsreply) |

### `GET /api/v1/agents/carry-report`

Differences recorded when the install carry compared what each agent ran on before and after carrying per-agent config settings into agent folders.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose stack of definitions is read; left out, the shipped level and the user's own |
| Body | none |
| Reply | [`CarryReportReply`](#carryreportreply) |

### `POST /api/v1/agents/carry-report/seen`

Marks the install carry comparison report as seen for a chat (or global when omitted).

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`CarryReportSeenBody`](#carryreportseenbody) |
| Reply | `{ ok: true }` |

### `GET /api/v1/agents/general-runs`

Every run whose agent's files had no section for its way or purpose and fell back to its general keys.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose stack of definitions is read; left out, the shipped level and the user's own |
| Body | none |
| Reply | [`AgentGeneralRunsReply`](#agentgeneralrunsreply) |

### `GET /api/v1/agents/handed`

What every definition in force for a chat, or for none, is handed before it does anything, in tokens: its opening block, its fixed list against the most the user allows, their sum, and a lead's kept block and list where its session is open.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose stack of definitions is read; left out, the shipped level and the user's own |
| Body | none |
| Reply | [`AgentsHandedReply`](#agentshandedreply) |

### `GET /api/v1/agents/skills`

How each skill in force stands before each definition's agents in a chat, for the Agents page's grid: the mode in force and what says so (a setting at a level, the definition's header, or the default), the rules that put it before an agent and the workflows' phases that give it whole, each skill's description, level, size in tokens and its brief's size, and whether each definition can load skills.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose stack of definitions is read; left out, the shipped level and the user's own |
| Body | none |
| Reply | [`AgentSkillsReply`](#agentskillsreply) |

### `POST /api/v1/agents/skills/lay`

Lays a skill before everyone who plays, leads, settles, tells or reads people: writes `always` into `_tier.cast/skills.yml` and the `skills.yml` of `director`, `co-writer`, `narrator`, and `editor`, and `listed` into `_all/skills.yml`, at the chosen level, and nothing else.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`SkillLayBody`](#skilllaybody) |
| Reply | [`SkillLayReply`](#skilllayreply) |

### `GET /api/v1/agents/workflows`

Every workflow in force for a chat, or for none, by name: its file and level, what it replaces, when it fits, the situations that hand it to the briefing, its phases with the skills each gives, and its header as written.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose stack of definitions is read; left out, the shipped level and the user's own |
| Body | none |
| Reply | [`AgentWorkflowsReply`](#agentworkflowsreply) |

### `GET /api/v1/chats/:chat/given`

What each agent definition in force for a chat is given by name, each name's kind and whether it resolves at the chat's newest turn as the turn would give it, and the names nothing provides.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`GivenReply`](#givenreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

## The Assistant's threads

### `GET /api/v1/talks`

Lists Assistant threads for this chat or for no chat, newest opening first. Stored conversations are indexed on demand. If only an opening is available, its owner can select it separately to inspect unverified local history.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat`: `string`, A chat's id, or `none` for the threads of no chat<br>`limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | `{ items: (TalkShown | { kind: "earlier"; id: string; chat: string | null; opened: number; selection: string | null })[]; next: string | null }`, a page at a time |

### `POST /api/v1/talks`

Opens a new thread with his Assistant (the agent `assistant.agent` names), of a chat or of no chat, and sends it his first message. Answers the thread at once; the agent's answer comes on the live socket as it is written.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`TalkOpen`](#talkopen) |
| Reply | [`TalkReply`](#talkreply) |

### `GET /api/v1/talks/:talk`

A thread and a page of its entries, oldest first.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `talk` |
| Query | `changeEntry` (may be left out): `string`<br>`changeAfter` (may be left out): `number`<br>`before` (may be left out): `string`<br>`after` (may be left out): `string`<br>`limit` (may be left out): `number` |
| Body | none |
| Reply | [`TalkRead`](#talkread) |

### `POST /api/v1/talks/:talk/changes/:change/undo`

Undoes one change a tool call of his thread made, as his own: the changes reversing it are recorded at the chat's head, citing it. Says what was recorded and what is left, as report codes and in the play answers' words.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `talk`, `change` |
| Query | none |
| Body | none |
| Reply | [`UndoReply`](#undoreply) |

### `POST /api/v1/talks/:talk/close`

Closes one of his threads and its session, as his own close: it stays listed, and his next message to it opens it again. A run going on in it goes on.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `talk` |
| Query | `op` (may be left out): `string`<br>`generation` (may be left out): `string`<br>`rev` (may be left out): `string`<br>`epoch` (may be left out): `string` |
| Body | none |
| Reply | `{ talk: TalkShown; receipt?: CommandReceipt }` |

### `GET /api/v1/talks/:talk/close/:op`

Reads one control receipt without sending the command again.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `talk`, `op` |
| Query | none |
| Body | none |
| Reply | `{ receipt: CommandReceipt }` |

### `POST /api/v1/talks/:talk/earlier`

Shows completed plain-text exchanges from an earlier local thread to its owner. The wording and completeness are unverified. Opening this view leaves the thread closed.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `talk` |
| Query | none |
| Body | `{ chat: string | null; selection: string; custody: true }` |
| Reply | `{ kind: "unavailable" } | { kind: "unverified"; exchanges: { question: string; answer: string }[] }` |

### `GET /api/v1/talks/:talk/entries/:entry/range`

TalkEntryShown

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `talk`, `entry` |
| Query | `field`: `"text" | "thinking" | "arguments" | "answer"`<br>`revision`: `string`<br>`generation`: `string`<br>`epoch`: `string`<br>`from`: `number`<br>`to`: `number`<br>`after` (may be left out): `string` |
| Body | none |
| Reply | `{ generation: string; epoch: string; revision: string; field: string; from: number; to: number; total?: number; text?: string; missing: { from: number; to: number }[]; unavailable?: string; next?: number; cursor?: string }` |

### `POST /api/v1/talks/:talk/messages`

Sends a message to one of his threads: a run of its own where the agent is idle (a closed thread opens again), or, where it is at work, a message into that work as `talk.whileBusy` says. Taken at once (202); the answer comes on the live socket.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `talk` |
| Query | none |
| Body | [`TalkMessage`](#talkmessage) |
| Reply | [`TalkReply`](#talkreply) |

### `POST /api/v1/talks/:talk/stop`

TalkStopped

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `talk` |
| Query | `op` (may be left out): `string`<br>`run` (may be left out): `string`<br>`generation` (may be left out): `string`<br>`rev` (may be left out): `string`<br>`epoch` (may be left out): `string` |
| Body | none |
| Reply | [`TalkStopped`](#talkstopped) |

### `GET /api/v1/talks/:talk/work`

The work of his Assistant and its helpers in this thread's current or latest recorded run, with the questions they asked.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `talk` |
| Query | `after` (may be left out): `string`<br>`limit` (may be left out): `number` |
| Body | none |
| Reply | [`TalkWork`](#talkwork) |

## Rules

### `POST /api/v1/chats/:chat/rules/:name/test`

Runs a rule, as it reads now, against a past turn of the chat, with that turn's facts; writes nothing. A turn joined to another is answered as such.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `name` |
| Query | none |
| Body | [`RuleTestAsk`](#ruletestask) |
| Reply | [`RuleTest`](#ruletest) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Long | over TCP it answers at once, status 202, with `{ answer: <id> }`, and its reply is read from `GET /api/v1/answers/:id` once ready |

### `GET /api/v1/chats/:chat/rules/firings`

The rules that fired in a chat, newest first, a page at a time (a job's of his among them), each with what the agent did next. The setting `turns.page` gives a page's length, at most `turns.maxPage`.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `rule` (may be left out): `string`, Only this rule's firings<br>`limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | [`FiringsReply`](#firingsreply), a page at a time |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/rules`

Every rule of a chat's stack, in force or not and why; with no chat, those of the shipped and global levels, as a new chat takes them.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose stack is read; left out, the shipped and global levels |
| Body | none |
| Reply | [`RulesReply`](#rulesreply) |

### `POST /api/v1/rules/:name/switch`

Switches a rule on or off at a chat's level or the global one: its name goes into, or out of, the `stack.off` list of that level's config, the one list the Files page's switch writes; one switched off at a farther level stays off. An example is never in force and is not switched.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `name` |
| Query | none |
| Body | [`RuleSwitch`](#ruleswitch) |
| Reply | [`RuleSwitched`](#ruleswitched) |

### `GET /api/v1/rules/facts`

Every fact a rule's trigger can name, RPH's and RPE's, with its value in the chat where RPE counts it and the rules whose text names it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose values are read; left out, no value is given |
| Body | none |
| Reply | [`FactsReply`](#factsreply) |

## Connections

### `GET /api/v1/connections`

The connections, each with whether a key is set (nothing of the key), its model's limits as RPH uses them and its newest tag check; the default; the providers offered.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`ConnectionsShown`](#connectionsshown) |

### `POST /api/v1/connections`

Adds a connection, with its key when it has one.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`SaveConnection`](#saveconnection) |
| Reply | [`ConnectionShown`](#connectionshown) |

### `PUT /api/v1/connections/:id`

Changes a connection, whole: a field left out is cleared; its key stays when the body leaves it out, and goes when it is null.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `id` |
| Query | none |
| Body | [`SaveConnection`](#saveconnection) |
| Reply | [`ConnectionShown`](#connectionshown) |

### `DELETE /api/v1/connections/:id`

Removes a connection, and its key.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Query | none |
| Body | none |
| Reply | nothing (204) |

### `PUT /api/v1/connections/:id/default`

Makes a connection the default.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Query | none |
| Body | none |
| Reply | nothing (204) |

### `GET /api/v1/connections/:id/models`

Lists the models offered by a connection's provider (`chat`, `picture`, `classifier`, or `embedding`), resolving a connection id, name, or `default`.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Query | `of` (may be left out): `"chat" | "picture" | "classifier" | "embedding"`, Kind of models to list; chat when left out |
| Body | none |
| Reply | [`ConnectionModelsReply`](#connectionmodelsreply) |

### `GET /api/v1/connections/:id/signin`

Where the sign-in of a connection that signs in to its provider stands: signed in or not, until when, its open flow.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Query | none |
| Body | none |
| Reply | [`SignInState`](#signinstate) |

### `POST /api/v1/connections/:id/signin`

Starts signing a connection in to its provider: the flow, and the address the user opens to sign in.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Query | none |
| Body | none |
| Reply | [`SignInStart`](#signinstart) |

### `DELETE /api/v1/connections/:id/signin`

Signs a connection's provider out: its tokens are forgotten.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Query | none |
| Body | none |
| Reply | nothing (204) |

### `POST /api/v1/connections/:id/signin/cancel`

Cancels a sign-in's open flow; nothing of it is kept.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `id` |
| Query | none |
| Body | `{ flow: string }` |
| Reply | nothing (204) |

### `POST /api/v1/connections/:id/signin/finish`

Finishes a sign-in with what the user pasted back, and says how it stands; the token is kept by the model layer and never answered.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `id` |
| Query | none |
| Body | `{ flow: string; code: string }` |
| Reply | [`SignInState`](#signinstate) |
| Long | over TCP it answers at once, status 202, with `{ answer: <id> }`, and its reply is read from `GET /api/v1/answers/:id` once ready |

### `POST /api/v1/connections/:id/tag-check`

Checks whether a connection keeps the reply's tags: simple turns played on it as a job, whose id is answered at once; the connection's view then shows the result, when it was checked and the reply form it got.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Query | none |
| Body | none |
| Reply | [`TagCheckStarted`](#tagcheckstarted) |

### `POST /api/v1/connections/:id/test`

Tests a connection with one small call: how long it took, and the model that answered or the provider's words with its key taken out; and that model's limits.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Query | none |
| Body | none |
| Reply | [`ConnectionTested`](#connectiontested) |

### `POST /api/v1/connections/models`

Lists the models offered for a connection draft (provider, optional saved connection id, auth, address, API, key) without requiring it to be saved first.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`ConnectionModelsAsk`](#connectionmodelsask) |
| Reply | [`ConnectionModelsReply`](#connectionmodelsreply) |

### `POST /api/v1/connections/pictures/test`

Draws one small test picture on the configured picture connection and model, reporting any failure in RPE's words.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | `{ prompt?: string }` |
| Reply | [`PictureTestReply`](#picturetestreply) |
| Long | over TCP it answers at once, status 202, with `{ answer: <id> }`, and its reply is read from `GET /api/v1/answers/:id` once ready |

### `GET /api/v1/connections/web`

The web search provider web_search asks: its address, and whether a key is kept for it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`WebProviderShown`](#webprovidershown) |

### `PUT /api/v1/connections/web`

Sets the web search provider web_search asks, or takes it away; a key follows the address it was given for.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`WebProviderSet`](#webproviderset) |
| Reply | [`WebProviderShown`](#webprovidershown) |

### `POST /api/v1/connections/web/test`

Makes one test search on the saved web search provider and says whether it answered and, where it did not, why. Changes nothing.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | `{ ok: boolean; ms: number; said: string | null }` |

## Settings

### `GET /api/v1/settings`

Every setting RPH and RPE read, with the value in force for a chat (or for every chat), its default, the level and file it comes from, when a change takes effect, what it does and where the page shows it; one set per connection or per agent once for each.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, The chat whose levels are read; left out or empty, the levels every chat shares |
| Body | none |
| Reply | [`SettingsReply`](#settingsreply) |

### `PUT /api/v1/settings`

Writes one setting into one level's config file, as the user would write it, and answers every setting as it then stands.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`SettingsWrite`](#settingswrite) |
| Reply | [`SettingsReply`](#settingsreply) |

### `POST /api/v1/settings/carry`

Carries per-agent keys set in a level's config file where they are no longer read (every carriable key, or one named by `level` and/or `key`) into the agents' own files or profile folders, recording them as carried, and answers every setting as it then stands.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`SettingsCarry`](#settingscarry) |
| Reply | [`SettingsReply`](#settingsreply) |

### `PUT /api/v1/settings/many`

Writes many settings into one level's config file in one write, as the user would write them (each key's own lines changed, in order), each value checked as one write is: all of them, or none, refused naming the first key that cannot be written. Answers every setting as it then stands. The Agents page sets many agents and saves profiles through it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`SettingsWriteMany`](#settingswritemany) |
| Reply | [`SettingsReply`](#settingsreply) |

### `PUT /api/v1/settings/profile`

Renames a profile (`to` its new name) or removes it (`to` null): its table moved or taken away in your own file, and every level whose `profile` names it, of every character and every chat whether open or not, moved to the new name or taken back to no profile. Every file is written, or none; refused in plain words for a name with a dot, a name another profile has, a profile that is not there, and a file that does not read. Answers the levels it moved or took back.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`ProfileChange`](#profilechange) |
| Reply | [`ProfileChanged`](#profilechanged) |

### `GET /api/v1/settings/profile/naming`

Every level whose config file names a profile as the one in force (`profile`): yours, and every character's and every chat's, open or not, each with where it is in words. The Agents page names them before a profile is removed.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `profile`: `string`, The profile's name |
| Body | none |
| Reply | [`ProfileNamingReply`](#profilenamingreply) |

### `GET /api/v1/settings/values`

The values in force of the settings whose keys begin with `under` (a page's own: `pages.`), for a chat or for every chat, and the install's facts: what a page reads of its own settings at its start, without each setting's words, levels and advice.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `under`: `string`, The start of the keys whose values are given, such as `pages.`<br>`chat` (may be left out): `string`, The chat whose levels are read; left out or empty, the levels every chat shares |
| Body | none |
| Reply | [`SettingsValues`](#settingsvalues) |

## Worlds

### `GET /api/v1/build/jobs`

The user's jobs for a world, oldest first, each with its status, progress and result.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `world`: `string`, The world whose jobs are listed |
| Body | none |
| Reply | `{ jobs: BuildJob[] }` |

### `POST /api/v1/build/jobs`

Starts a job on a world: its progress and result are told on the user's live channel as it goes, and kept. Refused where as many jobs run as `build.jobs.atOnce` allows.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | `{ world: string; kind: "import_lore" | "refine" | "describe_map" | "propose_routines" | "playtest" | "check_world" | "index_text"; input: JsonValue }` |
| Reply | `{ job: string }` |

### `DELETE /api/v1/build/jobs/:job`

Removes the user's own job that has ended, with its result.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job` |
| Query | none |
| Body | none |
| Reply | nothing (204) |

### `POST /api/v1/build/jobs/:job/cancel`

Cancels the user's own running job.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `job` |
| Query | none |
| Body | none |
| Reply | `{ cancelled: boolean }` |

### `GET /api/v1/chats/:chat/upgrade`

What moving the chat to a revision of its world would bring in, entity by entity and part by part, each with the pick it defaults to and why; a secret row is marked out of the player's sight.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `to`: `string`, The revision to move to |
| Body | none |
| Reply | `JsonValue` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/upgrade`

Moves the chat to a revision of its world from its next turn, with his picks (a change not named takes its default): his own change, placed after the newest reply while a run goes on. The turn that runs now keeps the revision it started with; the next plays the new one and tells the Author.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | `{ to: string; merge?: JsonValue }` |
| Reply | [`ChatUpgraded`](#chatupgraded) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `POST /api/v1/chats/:chat/upgrade/undo`

Takes an Upgrade of the chat back, whole: the chat goes to the revision it came from, from its next turn; what play changed since stays as played.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | `{ edit: string }` |
| Reply | [`ChatUpgradeUndone`](#chatupgradeundone) |
| The chat | taken on first, as the route keeps or changes something of it: RPE's record of the chat and its folders are made, by what Lumiverse says of it; a chat Lumiverse does not have is refused with 404 |

### `GET /api/v1/worlds`

His worlds, by name.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | `{ worlds: WorldIndexRow[] }` |

### `POST /api/v1/worlds`

A new world, from a starter or blank.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | at most 4 MiB |
| Params | none |
| Query | none |
| Body | `{ name: string; template: string | null }` |
| Reply | [`WorldCreated`](#worldcreated) |

### `GET /api/v1/worlds/:world`

A world at a revision (its head by default), with how each revision became head and what the packs give the editors.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world` |
| Query | `revision` (may be left out): `string`, A revision of the world; its head by default |
| Body | none |
| Reply | [`WorldRead`](#worldread) |

### `DELETE /api/v1/worlds/:world`

A world gone, with its draft, its history and every revision no chat plays; his worlds as they stand after. A chat that plays it keeps its record and the revisions it played, and plays no world from then on: a world can be attached to it again (`POST /worlds/:world/attach`). The chats that play a world are listed by `GET /worlds/chats?world=`, which is what to read before deleting it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world` |
| Query | none |
| Body | none |
| Reply | `{ worlds: WorldIndexRow[] }` |

### `POST /api/v1/worlds/:world/attach`

Attaches the world to a chat. A chat that plays no world takes the world's head revision from its next turn (a turn that runs now keeps the state it started with); so does one whose world was deleted, from the revision it played, which the deletion kept; one that plays an older revision of it is answered with where it stands, so the Upgrade is offered, and one that plays another world, with which. A chat that is not one of the user's chats in Lumiverse is refused (404). RPE writes nothing to Lumiverse for it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `world` |
| Query | none |
| Body | `{ chat: string }` |
| Reply | [`WorldAttached`](#worldattached) |

### `GET /api/v1/worlds/:world/changes`

What changed from one version of a world to another, part by part: for each part how many things were added, changed and removed, and the first of them named (the setting `worlds.maxChangesListed` says how many). From the world's head to its draft by default.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world` |
| Query | `from` (may be left out): `string`, A revision of the world to compare against; its head by default<br>`to` (may be left out): `string`, A revision of the world to compare; its draft by default |
| Body | none |
| Reply | [`WorldChanges`](#worldchanges) |

### `GET /api/v1/worlds/:world/characters/:entity`

A character as its own model, from the world's draft.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world`, `entity` |
| Query | none |
| Body | none |
| Reply | `JsonValue` |

### `POST /api/v1/worlds/:world/commit`

The draft as the world's next revision, with its note; one made on a draft that has moved on, or on a head that has, is refused. The source is the agent's where the command line or the MCP server made it, Build's where a page did.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `world` |
| Query | none |
| Body | `{ base: string | null; note?: string; version?: number }` |
| Reply | [`WorldCommitted`](#worldcommitted) |
| Long | over TCP it answers at once, status 202, with `{ answer: <id> }`, and its reply is read from `GET /api/v1/answers/:id` once ready |

### `GET /api/v1/worlds/:world/draft`

A world's draft as it stands (the head while none is stored), with its lint, base and version.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world` |
| Query | none |
| Body | none |
| Reply | [`WorldDraft`](#worlddraft) |

### `POST /api/v1/worlds/:world/draft/discard`

Discards the stored draft: the world goes back to its head.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `world` |
| Query | none |
| Body | `{ version?: number }` |
| Reply | [`WorldDraft`](#worlddraft) |

### `PUT /api/v1/worlds/:world/draft/items/:collection/:id`

Puts one item of a collection into the draft (a new one without its id takes its key); what a map draws is edited in its map.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | at most 4 MiB |
| Params | `world`, `collection`, `id` |
| Query | none |
| Body | `{ value: JsonValue; base: string | null; version?: number }` |
| Reply | [`WorldDraft`](#worlddraft) |

### `DELETE /api/v1/worlds/:world/draft/items/:collection/:id`

Takes one item of a collection out of the draft.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world`, `collection`, `id` |
| Query | `base` (may be left out): `string`, The revision the draft began from, as the writer read it<br>`version` (may be left out): `number`, The draft version the writer read |
| Body | none |
| Reply | [`WorldDraft`](#worlddraft) |

### `PUT /api/v1/worlds/:world/draft/parts/:part`

Sets one part of the draft (the world's name and start, its calendar, its ruleset, its tiers, its minds, its lookup table…) whole, as its editor sends it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | at most 4 MiB |
| Params | `world`, `part` |
| Query | none |
| Body | `{ value: JsonValue; base: string | null; version?: number }` |
| Reply | [`WorldDraft`](#worlddraft) |

### `POST /api/v1/worlds/:world/draft/patch`

Applies an RFC 6902 patch to the draft, all of it or none; at most `worlds.maxPatchOps` operations bringing in at most `worlds.maxPatchChars`.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | at most 4 MiB |
| Params | `world` |
| Query | none |
| Body | `{ ops: JsonValue; base: string | null; version?: number }` |
| Reply | [`WorldDraft`](#worlddraft) |

### `POST /api/v1/worlds/:world/draft/profile`

Brings a ruleset profile into the draft in one write, each choice taking the author's own or the profile's.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `world` |
| Query | none |
| Body | `{ profile: string; choices: { [key: string]: "mine" | "profile" }; base: string | null; version?: number }` |
| Reply | [`WorldDraft`](#worlddraft) |

### `POST /api/v1/worlds/:world/draft/restore`

Puts a copy of one of the world's revisions into the draft; committing it makes that content the head again.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `world` |
| Query | none |
| Body | `{ revision: string; base: string | null; version?: number }` |
| Reply | [`WorldDraft`](#worlddraft) |

### `POST /api/v1/worlds/:world/draft/shipped`

Takes the version this build ships of each named data table into the draft.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `world` |
| Query | none |
| Body | `{ tables: string[]; base: string | null; version?: number }` |
| Reply | [`WorldDraft`](#worlddraft) |

### `GET /api/v1/worlds/:world/export`

A world at a revision as an export file.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world` |
| Query | `revision` (may be left out): `string`, A revision of the world; its head by default |
| Body | none |
| Reply | `{ file: JsonValue }` |

### `GET /api/v1/worlds/:world/lint`

The lint of a world at a revision (its head by default).

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world` |
| Query | `revision` (may be left out): `string`, A revision of the world; its head by default |
| Body | none |
| Reply | `{ lint: WorldLintIssue[] }` |

### `GET /api/v1/worlds/:world/people/:entity/things`

A person's things, in the Character page's groups.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world`, `entity` |
| Query | none |
| Body | none |
| Reply | `JsonValue` |

### `GET /api/v1/worlds/:world/revisions`

A page of the world's revisions, newest first: when each became head and what made it, the note given with it, how many things it changed against the revision before it, and the chats that play it now. The settings `worlds.revisionsPage` and `worlds.maxRevisionsPage` give a page's length.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world` |
| Query | `limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | `{ items: WorldRevisionRow[]; next: string | null }`, a page at a time |

### `POST /api/v1/worlds/:world/sheet`

The Sheet Designer's live preview: the draft with an unsaved ruleset in place of its own, read on an entity (the point of view by default) as a new chat would start; nothing is saved.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | at most 4 MiB |
| Params | `world` |
| Query | none |
| Body | `{ ruleset: JsonValue; entity?: string }` |
| Reply | `{ sheet: JsonValue }` |

### `GET /api/v1/worlds/:world/things`

Every thing of the draft as a chat would start from it, with its size, where it is and whose it is, and the same by owner. A draft whose calendar or start does not read is refused naming which.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world` |
| Query | none |
| Body | none |
| Reply | `JsonValue` |

### `GET /api/v1/worlds/:world/things/:entity`

One thing's page: where it is kept, who may use it and what it holds.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world`, `entity` |
| Query | none |
| Body | none |
| Reply | `JsonValue` |

### `GET /api/v1/worlds/:world/things/find`

The things and people whose names words name, or start with.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world` |
| Query | `words`: `string`, The words to find |
| Body | none |
| Reply | `JsonValue` |

### `GET /api/v1/worlds/:world/things/types`

The catalog's types of thing with the sizes they give.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world` |
| Query | none |
| Body | none |
| Reply | `JsonValue` |

### `GET /api/v1/worlds/:world/updates`

The data tables this build ships newer than the world's copies, for its draft or one of its revisions.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `world` |
| Query | `revision` (may be left out): `string`, A revision of the world; its draft by default |
| Body | none |
| Reply | `{ updates: JsonValue }` |

### `GET /api/v1/worlds/chats`

The chats that play one of his worlds (one world's, or one chat), each with its name, the revision it plays and whether that is behind the world's head.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `world` (may be left out): `string`, Only the chats that play this world<br>`chat` (may be left out): `string`, Only this chat, if it plays a world |
| Body | none |
| Reply | `{ chats: WorldChat[] }` |

### `POST /api/v1/worlds/import`

A world file brought in as a new world; the macros in its lore and templates come back as warnings to review before playing it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | at most 4 MiB |
| Params | none |
| Query | none |
| Body | `{ file: JsonValue }` |
| Reply | [`WorldImported`](#worldimported) |
| Long | over TCP it answers at once, status 202, with `{ answer: <id> }`, and its reply is read from `GET /api/v1/answers/:id` once ready |

### `GET /api/v1/worlds/templates`

The starter worlds a new world can be made from.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | `{ templates: { id: string; name: string; summary: string }[] }` |

## Migration

### `GET /api/v1/chats/:chat/carried`

A migrated chat's carried turns, in the order the run imported them, each tied to its message and swipe, with the engine that played it, why it stood with no turn played, and how many departures and texts of the old engine it holds. `from` is how many to pass over; `limit` how many to give (the setting `migration.page` when left out, at most `migration.maxPage`).

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `from` (may be left out): `number`, How many carried turns to pass over; none when left out<br>`limit` (may be left out): `number`, How many carried turns to give: the setting `migration.page` when left out, and at most `migration.maxPage` |
| Body | none |
| Reply | [`CarriedTurnsReply`](#carriedturnsreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/turns/:turn/carried`

What an old engine recorded on a reply the migration carried, for the reply's Turn page: the engine that played the chat, each part of the record by name, every text it names word for word, why the reply stood with no turn played, and each line where it says something against its turn.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `turn` |
| Query | none |
| Body | none |
| Reply | [`CarriedTurnReply`](#carriedturnreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/migration`

The Migration page's summary: the last real run and the page's rehearsal in brief, the folders a rehearsal reads, the backup, what waits on the user, the swap's steps and going back's with the permissions by name; before any run as after.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`MigrationReply`](#migrationreply) |

### `GET /api/v1/migration/:of/chats`

A page of a report's chats, each by its name in Lumiverse: what today's readers found, what the real run did with it and its check, and, for a chat the report found off RPE, where it stands now (the same read as the list at the head of the Migration page). `q` keeps those whose name or id holds it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `of` |
| Query | `q` (may be left out): `string`, Words a chat's name or id holds, any case; all chats when left out<br>`limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | [`MigrationChatsReply`](#migrationchatsreply), a page at a time |

### `GET /api/v1/migration/:of/chats/:chat`

One chat of a report in full: as the chats' list gives it, what today's readers found of it, and what the last real run that imported it carried of it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `of`, `chat` |
| Query | none |
| Body | none |
| Reply | [`MigrationChatReply`](#migrationchatreply) |

### `GET /api/v1/migration/:of/chats/:chat/differences`

A page of where a chat's state differed from today's fold, in the order the run checked it: at a swipe or at the head, the values that differ by path, and whether today's state there is kept as the turn's start.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `of`, `chat` |
| Query | `limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | [`MigrationDifferencesReply`](#migrationdifferencesreply), a page at a time |

### `GET /api/v1/migration/:of/file`

A report whole, with its printed text and the name to save it under, for the page to save as a file: counts, paths and checksums, never content.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `of` |
| Query | none |
| Body | none |
| Reply | [`MigrationFileReply`](#migrationfilereply) |

### `GET /api/v1/migration/:of/items`

A page of the things a report found, in the order it found them: where each is, its path, size and SHA-256, its row and fate. `q` keeps those whose place, path, row or note holds it; `row` those of one row (`none`: found, not classified).

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `of` |
| Query | `q` (may be left out): `string`, Words a thing's place, path, row or note holds, any case<br>`row` (may be left out): `string`, One row's id; `none` for what was found, not classified<br>`limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | [`MigrationItemsReply`](#migrationitemsreply), a page at a time |

### `GET /api/v1/migration/:of/rows`

A page of a report's rows (`run`: the last real run's; `rehearsal`: the page's), in the plan's order: each row's things counted to their ends, those with no place and why, and after a real run where they now are.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `of` |
| Query | `limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | [`MigrationRowsReply`](#migrationrowsreply), a page at a time |

### `GET /api/v1/migration/:of/text`

A report's printed text, as the rehearsal or the run printed it.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `of` |
| Query | none |
| Body | none |
| Reply | [`MigrationTextReply`](#migrationtextreply) |

### `POST /api/v1/migration/chats/:chat/answer`

Answers the keep-or-discard question today's build left the chat paused on (R-54): kept in RPE's database, written at every later run as today's pause chip writes it, and at once the held turns' changes land on their own turns, the later turns applied again on top, what no longer applies reported and the stretch named in the chat's next briefing. Today's data is never written.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | [`PausedAnswerAsk`](#pausedanswerask) |
| Reply | [`PausedAnswered`](#pausedanswered) |
| Long | over TCP it answers at once, status 202, with `{ answer: <id> }`, and its reply is read from `GET /api/v1/answers/:id` once ready |

### `GET /api/v1/migration/chats/:chat/failure`

One chat's record of why a run could not carry it, as RPE's data folder keeps it until a run carries the chat: the stage, the error's own words and its stack, the message it stood at, the broken record's place, kind and shape (never its content), and where that record is in the previous build's files; and the record's file.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`MigrationFailureReply`](#migrationfailurereply) |

### `POST /api/v1/migration/connection`

Picks one of RPE's connections for the work one of his own agents does, where today's choice named a connection that lives in Lumiverse: written as the `model:` of the agent's attached file, and of the one in force where it is switched on, so that work uses it from then on.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`ConnectionPick`](#connectionpick) |
| Reply | [`ConnectionPicked`](#connectionpicked) |

### `POST /api/v1/migration/engine-books/:book/removal`

Removes one engine book of today's build and takes it out of every chat it is attached to, through Lumiverse's own routes as him, changing nothing else of any chat; only after he has said he will not go back. What it removed, and what it could not.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `book` |
| Query | none |
| Body | none |
| Reply | [`EngineBookRemoved`](#enginebookremoved) |
| Long | over TCP it answers at once, status 202, with `{ answer: <id> }`, and its reply is read from `GET /api/v1/answers/:id` once ready |

### `GET /api/v1/migration/going-back`

Going back as it stands: its steps with the configured branch, the chats moved onto RPE's connections since the swap, RPE's own earlier connection and a key to put back; the permissions by name; what today's build put in Lumiverse; his word that he will not go back; and, only once he has said it, each engine book with the chats it is attached to.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`GoingBackShown`](#goingbackshown) |
| Long | over TCP it answers at once, status 202, with `{ answer: <id> }`, and its reply is read from `GET /api/v1/answers/:id` once ready |

### `POST /api/v1/migration/going-back`

Keeps his word that he will not go back, once confirmed, with its time; said again, the first time stands. Only after it does the page offer to remove what today's build put in Lumiverse.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`NoGoingBackAsk`](#nogoingbackask) |
| Reply | [`NoGoingBackSaid`](#nogoingbacksaid) |

### `POST /api/v1/migration/rehearsals`

Starts a rehearsal over today's data, read-only as `rpe migrate --rehearse` reads it, and answers its report in brief once read; the running RPE holds the report in memory beside the last real run's, and nothing of it is written, RPE's database included. One under way is refused.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`RehearsalAsk`](#rehearsalask) |
| Reply | [`RehearsalReply`](#rehearsalreply) |
| Long | over TCP it answers at once, status 202, with `{ answer: <id> }`, and its reply is read from `GET /api/v1/answers/:id` once ready |

### `POST /api/v1/migration/switch-on`

One press switches one of his attached files on (R-81): GUIDANCE.md as AGENTS.md at the user's level, an agent where agents are read, a skill where skills are read; the attached file and its original stay under imported/ word for word. A file of that name already in force there is never written over: it is answered beside the attached one.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`SwitchOnAsk`](#switchonask) |
| Reply | [`SwitchedOnShown`](#switchedonshown) |

## Service

### `GET /api/v1/answers/:id`

The answer of a request to a long route, by the id it was answered with: the same 202 and id while its work runs, with how far the chat it waits for is from ready while RPE makes it ready for its build, then the route's own answer, once.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Answers | 202 with `{ answer: <id> }` while the work runs, and `preparing: { chat, ahead, done, of }` beside it while the chat is made ready; then the route's own status and body, once; 410 for an id RPE does not hold |

### `GET /api/v1/backups`

Every copy of the database taken before a migration, every archive rpe backup made in the data folder, and every backup the migration took, with its kind, size and date; RPE removes none but the copies past database.copiesKept.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`BackupsReply`](#backupsreply) |

### `POST /api/v1/backups`

Makes a backup now: the archive `rpe backup` makes, of the database (copied whole by SQLite while RPE runs), every session's store (copied whole by RPH, open or not) and the file tree, in the backups folder, readable by you alone and never written over another. Refused where the database is not there yet, or an archive of that second exists.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`BackupMadeReply`](#backupmadereply) |

### `GET /api/v1/backups/next`

What a backup made now would hold, said first: its name, the database's size, how many files of the tree and how many bytes, and what it leaves out: a session's store another process holds alone now, and the links.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`BackupPlan`](#backupplan) |

### `POST /api/v1/command/backup`

Makes the backup `rpe backup` asks for while RPE runs: the archive Make a backup now makes, at the file the command line names or in the backups folder, every session's store in it, open or not. Refused where a file is at that name already.

| | |
|---|---|
| Access | command: the server's own command line, on its socket in the data folder that only the owner's account may open; never on the TCP listener, so no page reaches it |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`BackupAsk`](#backupask) |
| Reply | [`BackupMadeReply`](#backupmadereply) |

### `GET /api/v1/command/busy`

How many turns and jobs run now: what a later `rpe up` waits to be none before it restarts RPE's service.

| | |
|---|---|
| Access | command: the server's own command line, on its socket in the data folder that only the owner's account may open; never on the TCP listener, so no page reaches it |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`Busy`](#busy) |

### `POST /api/v1/command/keys`

Makes a new key of a kind, which retires the one before it; shown this once.

| | |
|---|---|
| Access | command: the server's own command line, on its socket in the data folder that only the owner's account may open; never on the TCP listener, so no page reaches it |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`KeyAsk`](#keyask) |
| Reply | [`KeyMade`](#keymade) |

### `POST /api/v1/command/keys/taken`

Takes over the provider key today's connections hold, by its hash alone, paired with their model names.

| | |
|---|---|
| Access | command: the server's own command line, on its socket in the data folder that only the owner's account may open; never on the TCP listener, so no page reaches it |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`TakenKeyAsk`](#takenkeyask) |
| Reply | nothing (204) |

### `PUT /api/v1/command/lumiverse`

Keeps RPE's sign-in to Lumiverse and the config's Lumiverse block.

| | |
|---|---|
| Access | command: the server's own command line, on its socket in the data folder that only the owner's account may open; never on the TCP listener, so no page reaches it |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | [`LumiverseSave`](#lumiversesave) |
| Reply | nothing (204) |

### `GET /api/v1/command/status`

The keys in force, the switches and the builds, for `rpe status`.

| | |
|---|---|
| Access | command: the server's own command line, on its socket in the data folder that only the owner's account may open; never on the TCP listener, so no page reaches it |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`CommandStatus`](#commandstatus) |

### `PUT /api/v1/command/switches/:name`

Switches a thing that runs a command or calls out on or off: the one road to it.

| | |
|---|---|
| Access | command: the server's own command line, on its socket in the data folder that only the owner's account may open; never on the TCP listener, so no page reaches it |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `name` |
| Query | none |
| Body | [`SwitchAsk`](#switchask) |
| Reply | [`Switched`](#switched) |

### `POST /api/v1/ext/arrived`

The extension's word that a new app file has arrived, with the hash stated for it, answered at once: after the answer RPE reads the source it was set up from, takes the build only when every file matches, starts it for real on a scratch copy of its data, and swaps onto it once no turn or job runs; the Runtime page shows each stage.

| | |
|---|---|
| Access | extension: the light extension (its registration key) |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | `{ hash?: string }` |
| Reply | [`Arrived`](#arrived) |

### `POST /api/v1/ext/confirm`

The extension asks whether the registration it holds is the one this RPE made.

| | |
|---|---|
| Access | extension: the light extension (its registration key) |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Answers | JSON: `{ rpe: "confirmed", user, relay }`, or 409 for a registration this RPE did not make |

### `POST /api/v1/ext/live`

A page's follow of a chat's live events, carried by the extension to RPE's relay.

| | |
|---|---|
| Access | extension: the light extension (its registration key) |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Answers | JSON: an empty object, or 400 for a follow RPE does not read |

### `POST /api/v1/ext/question`

The extension's question for a prompt it is about to send: which of its lore entries and messages RPE keeps, by its window and its secrecy rules.

| | |
|---|---|
| Access | extension: the light extension (its registration key) |
| Body limit | at most 8 MiB |
| Params | none |
| Answers | JSON, the extension's own message (`src/adapter/lumiverse/wire.ts`) |

### `POST /api/v1/ext/start`

A page's start-up facts, asked for by the extension: a page token for the user this RPE belongs to, its end, RPE's addresses a browser may try, and its build.

| | |
|---|---|
| Access | extension: the light extension (its registration key) |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Answers | JSON: the page's start-up facts (`StartFacts`, `src/adapter/lumiverse/pipe-wire.ts`) |

### `POST /api/v1/ext/stopped`

The extension's record of a generation it stopped because it could not tell whose chat it was: neither RPE's registration nor the connection's own record could be read.

| | |
|---|---|
| Access | extension: the light extension (its registration key) |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Answers | JSON: `{ kept: true }`, or 400 for a record the extension does not send |

### `GET /api/v1/external`

Lists everything the user's files name that runs a command or calls out, including MCP server sign-in states and per-origin switches.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, Optional chat id; when absent, reads the user's shared levels |
| Body | none |
| Reply | [`ExternalShown`](#externalshown) |

### `GET /api/v1/external/servers/:name/signin`

Where an MCP server's sign-in stands: whether needed, signed in, until when, open flow, last failure, and called origins.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `name` |
| Query | none |
| Body | none |
| Reply | [`ServerSignInState`](#serversigninstate) |

### `POST /api/v1/external/servers/:name/signin`

Starts or renews an MCP server's sign-in (never opening a harness localhost listener): returns signedIn, waiting origins, or an authorization flow URL.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `name` |
| Query | none |
| Body | `{ redirect?: string }` |
| Reply | [`ServerSignInStart`](#serversigninstart) |

### `DELETE /api/v1/external/servers/:name/signin`

Signs out of an MCP server, forgetting its stored tokens and registered client.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `name` |
| Query | none |
| Body | none |
| Reply | nothing (204) |

### `POST /api/v1/external/servers/:name/signin/cancel`

Cancels an open MCP server sign-in flow.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `name` |
| Query | none |
| Body | `{ flow: string }` |
| Reply | nothing (204) |

### `POST /api/v1/external/servers/:name/signin/finish`

Finishes an open MCP server sign-in flow with the final browser redirect URL (or code and state), storing tokens only in the secrets file.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `name` |
| Query | none |
| Body | `{ flow: string; url: string } | { flow: string; code: string; state: string; iss?: string }` |
| Reply | [`ServerSignInState`](#serversigninstate) |

### `GET /api/v1/external/signin/callback`

Receives an MCP server OAuth 2.1 browser redirect, completes the sign-in with the authorization code and state, and returns a completion page.

| | |
|---|---|
| Access | public: anyone who reaches RPE |
| Body limit | takes no body |
| Params | none |
| Answers | an HTML completion page stating whether signing in to the MCP server succeeded or why it did not, with no tokens or codes |

### `GET /api/v1/service`

How RPE runs: under its service or by hand, since when, where it listens, its build, whether its service put the known-good copy back, and the memory it holds now against its service's limit.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`ServiceHow`](#servicehow) |

### `GET /api/v1/service/log`

RPE's own newest log lines, newest first, each with its level, time, area and the chat, turn or job it names, no secret in any; those of one area, chat, turn or job, or of one level and worse, when asked.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `area` (may be left out): `string`, Only the lines of this area<br>`chat` (may be left out): `string`, Only the lines that name this chat<br>`turn` (may be left out): `string`, Only the lines that name this turn<br>`job` (may be left out): `string`, Only the lines that name this job<br>`level` (may be left out): `"debug" | "info" | "warn" | "error"`, Only this level and the worse<br>`limit` (may be left out): `number`, At most this many; every one kept (`service.logLines`) when left out |
| Body | none |
| Reply | [`ServiceLog`](#servicelog) |

### `POST /api/v1/service/memory/free`

"Free what can be freed now": a full collection of the engine's heap, with the memory outside it freed too, and the process's figures before and after. Where they fall far, the engine was slow to collect; where they do not, something holds the memory.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`MemoryFreed`](#memoryfreed) |

### `POST /api/v1/service/restart`

Restarts RPE for the values that hold only at a restart, once no turn and no job runs, as "Update now" restarts; says it waits while they run, and, run by hand, that it cannot.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`BuildsStatus`](#buildsstatus) |

### `GET /api/v1/service/timings`

How long the parts of a turn took across the latest turns of a chat, or of all chats: for each part, how many turns it was seen in, the middle time, the slowest and the latest.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`, Only this chat's turns; every chat's when left out<br>`limit` (may be left out): `number`, How many of the latest turns; `service.timingsTurns` when left out, and at most that |
| Body | none |
| Reply | [`ServiceTimings`](#servicetimings) |

### `POST /api/v1/signin/end`

Signs out: ends the session the call came with, so it opens nothing more, and the Lumiverse session its sign-in by password made, or the one the caller names, through the door to Lumiverse.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | `{ lumiverse?: string }` |
| Reply | nothing (204) |

### `POST /api/v1/signin/lumiverse`

Signs in with a Lumiverse account: a username and password, or a Lumiverse session the caller holds. RPE checks it against Lumiverse and accepts it only for the user it belongs to; it keeps no password. The answer is a session.

| | |
|---|---|
| Access | public: anyone who reaches RPE |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | `{ client?: "web shell" | "command line" | "mcp server"; username?: string; password?: string; session?: string }` |
| Reply | [`Session`](#session) |

### `POST /api/v1/signin/session`

Trades the web app's printed token for a session, or a session that is still in time for a new one before it ends; the session says which client asked for it (the web shell where none is named).

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | none |
| Query | none |
| Body | `{ client?: "web shell" | "command line" | "mcp server" }` |
| Reply | [`Session`](#session) |

### `GET /api/v1/status`

Says that RPE answers here, its build, and the address of the Lumiverse it belongs to; nothing more, and no work to say it.

| | |
|---|---|
| Access | public: anyone who reaches RPE |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`Status`](#status) |

### `GET /api/v1/status/builds`

When RPE started, and the builds that meet at it, its app file read again.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`BuildsReply`](#buildsreply) |

### `GET /api/v1/status/changelog`

One changelog entry for a verified Runtime build, newest first.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `build`: `string`<br>`project` (may be left out): `"engine" | "harness"`<br>`limit` (may be left out): `number`, the page's size<br>`cursor` (may be left out): `string`, where the page starts: a page's `next` |
| Body | none |
| Reply | `{ items: ({ version: string; type: "alpha" | "beta" | "rc" | "stable"; build: string; date: string; sections: readonly ({ kind: "added" | "changed" | "mended" | "upgrade" | "host" | "text"; text: string })[] })[]; next: string | null }`, a page at a time |

### `GET /api/v1/status/extension`

How RPE's extension in Lumiverse last said it stands with RPE.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`ExtensionStatusReply`](#extensionstatusreply) |

### `GET /api/v1/status/proof`

Proves to a page that this is the RPE that holds its page token, before the page sends it the token: a keyed hash of the page's nonce.

| | |
|---|---|
| Access | public: anyone who reaches RPE |
| Body limit | takes no body |
| Params | none |
| Query | `id`: `string`, The first 8 hexadecimal characters of the SHA-256 of the page's token<br>`nonce`: `string`, The page's own nonce: 16 to 64 hexadecimal characters |
| Body | none |
| Reply | [`PageProof`](#pageproof) |

### `GET /api/v1/status/session`

Whose the page's credential is, what it is (a session, which is renewed while a page is open, or the web key itself) and when it ends, and the web key in force with when it was made and when it ends.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`SessionReply`](#sessionreply) |

### `GET /api/v1/switches`

Every thing that runs a command or calls out that the page's own user has listed and a file of theirs names now, and whether it waits, is on or is off, with what it runs or calls, or the address its connection's key would go to. A thing whose file is gone is not listed, and is there again, as it was switched, when a file names it again. Only rpe allow and rpe deny on the server switch one; no page can.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`SwitchesShown`](#switchesshown) |

### `POST /api/v1/update`

"Update now": RPE restarts onto its new app file once no turn or job runs, whatever update.restart says, and answers where that stands.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | none |
| Body | none |
| Reply | [`BuildsStatus`](#buildsstatus) |

## The live socket

### `GET /api/v1/artifacts`

List visible artifact heads.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `session`: `string`<br>`generation`: `string`<br>`space`: `string`<br>`branch`: `string`<br>`epoch`: `string`<br>`reality` (may be left out): `string`<br>`scene` (may be left out): `string`<br>`input` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`take` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`chat` (may be left out): `string`<br>`cursor` (may be left out): `string` |
| Body | none |
| Reply | [`PaneRevisions`](#panerevisions) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/artifacts/:id/commands`

Apply one authorized change to a draft, revision, decision, membership or binding.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `id` |
| Query | `session`: `string`<br>`generation`: `string`<br>`space`: `string`<br>`branch`: `string`<br>`epoch`: `string`<br>`reality` (may be left out): `string`<br>`scene` (may be left out): `string`<br>`input` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`take` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`chat` (may be left out): `string` |
| Body | `{ kind: "create"; op: string; definition: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }; expectedRev: null; parts: { key: string; value: JsonValue; sources: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }[] }[] } | { kind: "revise"; op: string; definition: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }; expectedRev: string; aclRev: string; parts: { key: string; value: JsonValue; sources: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }[] }[] } | { kind: "amend"; op: string; definition: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }; expectedRev: string; aclRev: string; lock: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }; reasonRef: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }; parts: { key: string; value: JsonValue; sources: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }[] }[]; relock?: boolean } | { kind: "lock"; op: string; definition: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }; expectedRev: string; aclRev: string; parts: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }[] } | { kind: "sign"; op: string; definition: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }; expectedRev: string; aclRev: string; decision: "approve" | "decline" } | { kind: "share"; op: string; definition: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }; expectedRev: string; aclRev: string; recipient: string; rights: ("read" | "write" | "lock" | "sign" | "interpret" | "share" | "bind")[] } | { kind: "bind"; op: string; definition: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }; expectedRev: string; aclRev: string; workflow: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }; contractDigest: string; assignment: string; attempt: string; piece?: string; bindingRev: string; use: string; artifact: { space: string; kind: string; id: string; rev: string; part?: string; digest: string } }` |
| Reply | [`PaneResult`](#paneresult) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/artifacts/:id/history`

Read a page of immutable revisions of one artifact.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Query | `session`: `string`<br>`generation`: `string`<br>`space`: `string`<br>`branch`: `string`<br>`epoch`: `string`<br>`reality` (may be left out): `string`<br>`scene` (may be left out): `string`<br>`input` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`take` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`chat` (may be left out): `string`<br>`cursor` (may be left out): `string` |
| Body | none |
| Reply | [`PaneRevisions`](#panerevisions) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/artifacts/:id/revisions/:rev`

Read a range from one part at its selected revision.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id`, `rev` |
| Query | `session`: `string`<br>`generation`: `string`<br>`space`: `string`<br>`branch`: `string`<br>`epoch`: `string`<br>`reality` (may be left out): `string`<br>`scene` (may be left out): `string`<br>`input` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`take` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`chat` (may be left out): `string`<br>`part`: `string`<br>`from`: `number`<br>`to`: `number`<br>`cursor` (may be left out): `string` |
| Body | none |
| Reply | [`PaneRange`](#panerange) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/artifacts/:id/revisions/:rev/attestations`

Read the locks, approvals and declines recorded for this exact content.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id`, `rev` |
| Query | `session`: `string`<br>`generation`: `string`<br>`space`: `string`<br>`branch`: `string`<br>`epoch`: `string`<br>`reality` (may be left out): `string`<br>`scene` (may be left out): `string`<br>`input` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`take` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`chat` (may be left out): `string`<br>`digest`: `string`<br>`cursor` (may be left out): `string` |
| Body | none |
| Reply | [`PaneAttestations`](#paneattestations) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/artifacts/:id/revisions/:rev/compare`

Compare changed parts with another selected revision.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id`, `rev` |
| Query | `session`: `string`<br>`generation`: `string`<br>`space`: `string`<br>`branch`: `string`<br>`epoch`: `string`<br>`reality` (may be left out): `string`<br>`scene` (may be left out): `string`<br>`input` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`take` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`chat` (may be left out): `string`<br>`compare`: `string`<br>`cursor` (may be left out): `string` |
| Body | none |
| Reply | [`PaneDiff`](#panediff) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/artifacts/:id/revisions/:rev/schema`

Interpret a revision under its stored definition.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id`, `rev` |
| Query | `session`: `string`<br>`generation`: `string`<br>`space`: `string`<br>`branch`: `string`<br>`epoch`: `string`<br>`reality` (may be left out): `string`<br>`scene` (may be left out): `string`<br>`input` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`take` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`chat` (may be left out): `string` |
| Body | none |
| Reply | [`PaneDefinition`](#panedefinition) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/artifacts/definitions/:id`

Resolve the selected effective source and its reusable definitions.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `id` |
| Query | `session`: `string`<br>`generation`: `string`<br>`space`: `string`<br>`branch`: `string`<br>`epoch`: `string`<br>`reality` (may be left out): `string`<br>`scene` (may be left out): `string`<br>`input` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`take` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`chat` (may be left out): `string`<br>`kind`: `string`<br>`rev`: `string`<br>`digest`: `string`<br>`part` (may be left out): `string` |
| Body | none |
| Reply | [`PaneResolution`](#paneresolution) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/artifacts/receipts/:op`

Read an existing operation state without repeating the change.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `op` |
| Query | `session`: `string`<br>`generation`: `string`<br>`space`: `string`<br>`branch`: `string`<br>`epoch`: `string`<br>`reality` (may be left out): `string`<br>`scene` (may be left out): `string`<br>`input` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`take` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`chat` (may be left out): `string` |
| Body | none |
| Reply | [`PaneReceipt`](#panereceipt) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/board`

Read active work, the selected or latest turn and the newest job in this chat. The first page reports whether active discovery is complete independently of historical gaps.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `turn` (may be left out): [`TurnId`](#turnid)<br>`cursor` (may be left out): `string` |
| Body | none |
| Reply | [`BoardRead`](#boardread) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/lanes/:lane/pause`

Controls the selected lane.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `lane` |
| Query | none |
| Body | `{ press: SteerPress }` |
| Reply | [`SteerReply`](#steerreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/lanes/:lane/resume`

Controls the selected lane.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `lane` |
| Query | none |
| Body | `{ press: SteerPress }` |
| Reply | [`SteerReply`](#steerreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/lanes/:lane/stop`

Controls the selected lane.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `lane` |
| Query | none |
| Body | `{ press: SteerPress }` |
| Reply | [`SteerReply`](#steerreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/panes`

Locate the work, windows and scene of the selected turn.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | `turn`: [`TurnId`](#turnid) |
| Body | none |
| Reply | [`PaneCatalog`](#panecatalog) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/say`

Sends words to the selected session or window.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat` |
| Query | none |
| Body | `{ press: SteerPress; to: string; text: string; urgent?: boolean; wake?: boolean }` |
| Reply | [`SteerReply`](#steerreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/scenes/:scene/events`

Read recorded events in a scene.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `scene` |
| Query | `turn`: [`TurnId`](#turnid)<br>`beat` (may be left out): `string`<br>`take` (may be left out): `string`<br>`after` (may be left out): `string`<br>`at` (may be left out): `string`<br>`cursor` (may be left out): `string` |
| Body | none |
| Reply | [`ScenePage`](#scenepage) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/chats/:chat/sessions/:session/pause`

Controls the selected standing session.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `session` |
| Query | none |
| Body | `{ press: SteerPress }` |
| Reply | [`SteerReply`](#steerreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/sessions/:session/resume`

Controls the selected standing session.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `session` |
| Query | none |
| Body | `{ press: SteerPress }` |
| Reply | [`SteerReply`](#steerreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `POST /api/v1/chats/:chat/sessions/:session/stop`

Controls the selected standing session.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `chat`, `session` |
| Query | none |
| Body | `{ press: SteerPress }` |
| Reply | [`SteerReply`](#steerreply) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |

### `GET /api/v1/chats/:chat/windows`

Read the head or one section at an exact window revision.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat` |
| Query | none |
| Body | none |
| Reply | [`PaneSelection`](#paneselection) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/windows/:window`

Read the head or one section at an exact window revision.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `window` |
| Query | `session`: `string`<br>`generation`: `string`<br>`space`: `string`<br>`branch`: `string`<br>`epoch`: `string`<br>`reality` (may be left out): `string`<br>`scene` (may be left out): `string`<br>`input` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`take` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`revision` (may be left out): `string`<br>`section` (may be left out): `"members" | "parts" | "locks" | "history" | "speech" | "children"`<br>`cursor` (may be left out): `string` |
| Body | none |
| Reply | `PaneWindow | PaneWindowPage` |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/chats/:chat/windows/:window/range`

Read part of a visible window field or conversation line.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `chat`, `window` |
| Query | `session`: `string`<br>`generation`: `string`<br>`space`: `string`<br>`branch`: `string`<br>`epoch`: `string`<br>`reality` (may be left out): `string`<br>`scene` (may be left out): `string`<br>`input` (may be left out): `string`<br>`attempt` (may be left out): `string`<br>`take` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`from`: `number`<br>`to`: `number`<br>`cursor` (may be left out): `string`<br>`revision`: `string`<br>`id`: `string`<br>`kind`: `"window-part" | "window-speech"`<br>`rev`: `string`<br>`digest`: `string`<br>`part` (may be left out): `string` |
| Body | none |
| Reply | [`PaneRange`](#panerange) |
| The chat | not taken on: a chat RPE does not hold is answered as an untouched one reads, and nothing of it is made |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/jobs/board`

Read active jobs and the newest job outside chats.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `cursor` (may be left out): `string` |
| Body | none |
| Reply | [`BoardRead`](#boardread) |

### `GET /api/v1/live`

The live socket: a page follows chats on it (and ~jobs, ~user, or an address RPE gave it), and is sent each one's events in order (the live kinds), held to the token it opened with.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Answers | a WebSocket on the protocol rpe.live; 426 when the request is not a socket's, 400 when it offers protocols and not rpe.live |

### `GET /api/v1/live/board-reader`

Whose the page's credential is, where the board can be read and when access ends.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `chat` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`session` (may be left out): `string`<br>`run` (may be left out): `string`<br>`generation` (may be left out): `string` |
| Body | none |
| Reply | `{ user: string; chat: string | null; access: string; expires?: number; scope: { space: string; branch: string; epoch: string; reality?: string; scene?: string; input?: string; turn?: string; attempt?: string; take?: string }; target?: { session: string; run: string; generation: string } }` |

### `GET /api/v1/live/receipts/:op`

Reads one control receipt without sending the command again.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `op` |
| Query | none |
| Body | none |
| Reply | `{ receipt: CommandReceipt }` |

### `POST /api/v1/runs/:run/agents/:agent/answer`

Answers one open player question.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `run`, `agent` |
| Query | none |
| Body | `{ press: SteerPress; question: string; call: string; text: string }` |
| Reply | [`SteerReply`](#steerreply) |

### `POST /api/v1/runs/:run/agents/:agent/retry`

Retries the selected attempt if still eligible.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `run`, `agent` |
| Query | none |
| Body | `{ press: SteerPress }` |
| Reply | [`SteerReply`](#steerreply) |

### `POST /api/v1/runs/:run/agents/:agent/runs-on`

Changes the next requests of this agent in this run.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `run`, `agent` |
| Query | none |
| Body | `{ press: SteerPress; connection?: string; model?: string; effort?: Effort }` |
| Reply | [`SteerReply`](#steerreply) |

### `GET /api/v1/runs/:run/board`

Read one run from a sequence number, optionally restricted to one generation and agent.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `run` |
| Query | `chat` (may be left out): `string`<br>`session`: `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`generation` (may be left out): `string`<br>`from` (may be left out): `number`<br>`agent` (may be left out): `string`<br>`cursor` (may be left out): `string` |
| Body | none |
| Reply | [`BoardRead`](#boardread) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/runs/:run/pause`

Changes only the hold on this run.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `run` |
| Query | none |
| Body | `{ press: SteerPress }` |
| Reply | [`SteerReply`](#steerreply) |

### `GET /api/v1/runs/:run/range`

Read part of a stored field at its exact revision. Resume at next with the returned cursor.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `run` |
| Query | `chat` (may be left out): `string`<br>`session`: `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`generation`: `string`<br>`from`: `number`<br>`to`: `number`<br>`cursor` (may be left out): `string`<br>`seq`: `number`<br>`rev`: `string`<br>`field`: `"event" | "text" | "thinking" | "arguments" | "result"` |
| Body | none |
| Reply | [`BoardRange`](#boardrange) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/runs/:run/resume`

Changes only the hold on this run.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `run` |
| Query | none |
| Body | `{ press: SteerPress }` |
| Reply | [`SteerReply`](#steerreply) |

### `POST /api/v1/runs/:run/stop`

Stops the selected execution through its owner.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `run` |
| Query | none |
| Body | `{ press: SteerPress; kind: "turn" } | { press: SteerPress; kind: "job"; job: string } | { press: SteerPress; kind: "talk"; session: string } | { press: SteerPress; kind: "stretch"; key: string }` |
| Reply | [`SteerReply`](#steerreply) |

### `GET /api/v1/runs/:run/stream`

Recover a missing text or thinking span of one call attempt.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `run` |
| Query | `chat` (may be left out): `string`<br>`session`: `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`generation`: `string`<br>`from`: `number`<br>`to`: `number`<br>`cursor` (may be left out): `string`<br>`agent`: `string`<br>`call`: `number`<br>`attempt`: `number`<br>`field`: `"text" | "thinking"` |
| Body | none |
| Reply | [`BoardRange`](#boardrange) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/runs/:run/whole`

Resolve comma-separated sequence numbers to immutable event and field references.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `run` |
| Query | `chat` (may be left out): `string`<br>`session`: `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`generation`: `string`<br>`seqs`: `string`<br>`cursor` (may be left out): `string` |
| Body | none |
| Reply | [`BoardRead`](#boardread) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/work`

Lists assignments for one session.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | none |
| Query | `space`: `string`<br>`owner`: `string`<br>`session`: `string`<br>`chat` (may be left out): `string`<br>`cursor` (may be left out): `string`<br>`limit` (may be left out): `number`<br>`revision` (may be left out): `string` |
| Body | none |
| Reply | [`WorkPageView`](#workpageview) |

### `GET /api/v1/work/:assignment`

Reads the pieces of an assignment.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `assignment` |
| Query | `space`: `string`<br>`owner`: `string`<br>`session`: `string`<br>`chat` (may be left out): `string`<br>`cursor` (may be left out): `string`<br>`limit` (may be left out): `number`<br>`revision` (may be left out): `string` |
| Body | none |
| Reply | [`WorkPageView`](#workpageview) |

### `POST /api/v1/work/:assignment/commands`

Addresses one work command or rejoins its receipt.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `assignment` |
| Query | `space`: `string`<br>`owner`: `string`<br>`session`: `string`<br>`chat` (may be left out): `string` |
| Body | [`WorkCommandPress`](#workcommandpress) |
| Reply | [`WorkCommandDecision`](#workcommanddecision) |

### `GET /api/v1/work/:assignment/contracts`

Read current or historical requirements for a specific assignment attempt.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `assignment` |
| Query | `session`: `string`<br>`generation`: `string`<br>`space`: `string`<br>`branch`: `string`<br>`epoch`: `string`<br>`reality` (may be left out): `string`<br>`scene` (may be left out): `string`<br>`input` (may be left out): `string`<br>`attempt`: `string`<br>`take` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`chat` (may be left out): `string`<br>`piece` (may be left out): `string`<br>`at` (may be left out): `string`<br>`cursor` (may be left out): `string` |
| Body | none |
| Reply | [`PaneBindings`](#panebindings) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `POST /api/v1/work/:assignment/contracts`

Replace the entire reviewed binding selection at the expected revision.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | the server's `server.maxBodyBytes` (1 MiB as shipped) |
| Params | `assignment` |
| Query | `session`: `string`<br>`generation`: `string`<br>`space`: `string`<br>`branch`: `string`<br>`epoch`: `string`<br>`reality` (may be left out): `string`<br>`scene` (may be left out): `string`<br>`input` (may be left out): `string`<br>`attempt`: `string`<br>`take` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`chat` (may be left out): `string`<br>`piece` (may be left out): `string` |
| Body | `{ state: "empty"; op: string; expectedRev: string | null; workflow: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }; contractDigest: string; comparison: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }; proof: { space: string; kind: string; id: string; rev: string; part?: string; digest: string } } | { state: "declared"; op: string; expectedRev: string | null; workflow: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }; contractDigest: string; comparison: { space: string; kind: string; id: string; rev: string; part?: string; digest: string }; requirements: ({ state: "pending"; use: string } | { state: "bound"; use: string; artifact: { space: string; kind: string; id: string; rev: string; part?: string; digest: string } })[] }` |
| Reply | [`PaneResult`](#paneresult) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/work/:assignment/contracts/check`

Inspect a protected action without changing the work.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `assignment` |
| Query | `session`: `string`<br>`generation`: `string`<br>`space`: `string`<br>`branch`: `string`<br>`epoch`: `string`<br>`reality` (may be left out): `string`<br>`scene` (may be left out): `string`<br>`input` (may be left out): `string`<br>`attempt`: `string`<br>`take` (may be left out): `string`<br>`turn` (may be left out): [`TurnId`](#turnid)<br>`chat` (may be left out): `string`<br>`piece` (may be left out): `string`<br>`action`: `string`<br>`bindingRev`: `string` |
| Body | none |
| Reply | [`PaneCheck`](#panecheck) |
| Also answers | status 409, [`JoinedAnswer`](#joinedanswer): the turn is joined to another, and the turn it joined is the one to ask for |

### `GET /api/v1/work/:assignment/details`

Reads a section at its assignment and item revisions.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `assignment` |
| Query | `space`: `string`<br>`owner`: `string`<br>`session`: `string`<br>`chat` (may be left out): `string`<br>`cursor` (may be left out): `string`<br>`limit` (may be left out): `number`<br>`revision`: `string`<br>`piece` (may be left out): `string`<br>`pieceRev` (may be left out): `string`<br>`join` (may be left out): `string`<br>`joinRev` (may be left out): `string`<br>`section`: `"joins" | "subscriptions" | "ready" | "pending" | "attempts" | "waits" | "partials" | "questions" | "effects" | "deliveries"` |
| Body | none |
| Reply | [`WorkPageView`](#workpageview) |

### `GET /api/v1/work/:assignment/events`

Reads ordered events for an assignment.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `assignment` |
| Query | `space`: `string`<br>`owner`: `string`<br>`session`: `string`<br>`chat` (may be left out): `string`<br>`cursor` (may be left out): `string`<br>`limit` (may be left out): `number`<br>`after` (may be left out): `string`<br>`check` (may be left out): `boolean` |
| Body | none |
| Reply | [`WorkPageView`](#workpageview) |

### `GET /api/v1/work/:assignment/pieces/:piece/result`

Reads a range of one immutable result.

| | |
|---|---|
| Access | page: a page of the Lumiverse user this RPE belongs to (a page token or the web UI's token), or the server's own command line on its socket |
| Body limit | takes no body |
| Params | `assignment`, `piece` |
| Query | `space`: `string`<br>`owner`: `string`<br>`session`: `string`<br>`chat` (may be left out): `string`<br>`revision`: `string`<br>`attempt`: `string`<br>`from`: `number`<br>`to`: `number`<br>`cursor` (may be left out): `string` |
| Body | none |
| Reply | `{ revision: string; from: number; to: number; text?: string; provisional: boolean; missing: { from: number; to: number }[]; next?: number; cursor?: string }` |

## The web UI

### `GET /ui/*`

The web app's files, to anyone who reaches RPE; what a page then does is held to its own token by the API.

| | |
|---|---|
| Access | public: anyone who reaches RPE |
| Body limit | takes no body |
| Params | `*` (the rest of the path) |
| Answers | a file of the built web app (its page, scripts and styles), or 404 with words saying why there is none |

## The live socket's kinds

What a page following a chat on `/api/v1/live` is sent: each event is `{ chat, seq, kind, key?, at, data }`, numbered from 1 per chat, and `data` is what its kind carries.

| Kind | Carries | What it says |
|---|---|---|
| `trace` | [`TraceRecord`](#tracerecord) | A record of RPH's trace, for a run played in the chat (on ~jobs, for a job of no chat): every event of the run, as RPH gave it. |
| `delta` | [`TraceDelta`](#tracedelta) | A piece of a model call's text as it streams, for the live view; the call's call_ended record holds it whole. |
| `reply` | [`ReplyPiece`](#replypiece) | What went to the chat as the reply was written: its text, and the progress lines of its thinking block. |
| `released` | [`ReplyReleased`](#replyreleased) | A run's reply began to go out to the chat (its first text, or the harness's release, whichever came first), told at that moment while the run may go on. |
| `state` | `Record<string, never>` | The chat's state changed, and a page reads it again. A newer one replaces one a page has not taken yet. |
| `handler_failed` | `{ op: string; error: string; turn: string; change: number | null }` | An engine handler failed on a change of this chat, which is recorded as not applied: the operation, the handler's error, the turn and the change (null for one never kept). |
| `requests` | `{ waiting: number }` | What waits in the chat, asked for beside the player's words, changed: how many requests wait now; a page reads them again. |
| `folder` | `{ turn: string; path: string }` | A turn's folder gained or changed a file: the turn and the file's path; a page reads the folder again. |
| `job` | `{ job: JobRow }` | One of his jobs changed: its row as a list shows it now; its whole is read by its id. |
| `empty_reply` | `{ turn: string; message: string; off: boolean }` | A turn ended before a word of its reply went out, and the empty reply Lumiverse kept for it stays in the chat, by its turn and message; `off` says the setting lumiverse.reply.removeEmpty is off (false: it is on, and taking the reply away failed). The page says what to do with it. |
| `turn_halted` | `{ turn: string; message: string | null; cause: "failed" | "stopped" | "limit" | "restart" } | { turn: string; gone: true }` | A turn of the chat stopped before it finished and its work can be gone on with, by its turn, the message its reply went to (null where Lumiverse kept none) and why it stopped; or such a turn was gone on with to its end or let go (`gone`). The line under its reply, the HUD and the drawer offer Resume while it stands. |
| `talk` | `{ talk: string; say: "progress" | "thinking" | "content" | "finish" | "error"; text?: string; agent?: string; error?: JsonValue }` | What the agent of one of his Assistant's threads writes, as it writes it: a progress line, a piece of its thinking (with whose it is) or of its words, the end of its answer, or how it failed. The thread's run's trace comes beside it. |
| `whole_files` | `{ waiting: boolean }` | Whether a chat's turn is waiting on the user's choice about whole-file definitions from an earlier build changed. |
| `history_hide` | `{ state: "done" | "failed"; words?: string; hidden?: number; shown?: number }` | RPE's hide of old messages in Lumiverse for the chat ended: `done` with how many it hid (`hidden`) or showed again (`shown`), or `failed` with the words of why (the next turn tries again). The chat's activity line shows a failure. |
| `world` | [`WorldChanged`](#worldchanged) | A world of his changed: the page reads what it shows of that world again. |
| `build_job` | [`BuildJobChanged`](#buildjobchanged) | A job of his changed: the page shows its progress or its result. |
| `extension` | [`ExtensionStatusReply`](#extensionstatusreply) | The extension's status changed: as GET /api/v1/status/extension answers it. |

## The live socket's messages

A page opens `/api/v1/live` as a WebSocket, offering the protocol `rpe.live`. A page that cannot set the Authorization header offers its token as a second protocol: `rpe.token.` and then the token. Every message, either way, is JSON. Besides chats, a page follows `~jobs` (the user's jobs, in every chat and in none), `~user` (what concerns the user and no one chat) and `~to:` with an address RPE gave its caller.

| | |
|---|---|
| A page sends | [`LiveAsk`](#liveask) |
| A page is sent | [`LiveMessage`](#livemessage) |
| A chat's events, as the relay hands them on | [`LiveBatch`](#livebatch) |
| Closed | with the code 4401 and the reason "The page's token has run out or was replaced: open the live socket again with a new one.", once the token it opened with has run out or been replaced |

## Types

Every type a route, a live kind or the live socket's messages name, as the generated types write it. `JsonValue` is any JSON value.

### `AccessChip`

One ground on which people may use a thing beyond a grant, as Owner & use shows it: what it rests on, its words, and the people it covers by name.

```ts
export interface AccessChip {
  basis: "owner" | "member" | "position" | "delegate" | "control" | "grant" | "permit" | "household" | "housemate" | "partner" | "family" | "staff" | "customer" | "public";
  label: string;
  who: string[];
}
```

### `Advice`

A line the Settings page shows beside a setting's control while its value is below `below` or above `above`, saying what such a value does; the value is taken all the same.

```ts
export interface Advice {
  below?: number;
  above?: number;
  says: string;
}
```

### `AgentCopiedReply`

Result of copying an agent as a new folder at the global level.

```ts
export interface AgentCopiedReply {
  agent: string;
  name: string;
  folder: string;
  files: string[];
}
```

### `AgentCopyBody`

Copies an agent as a new agent folder at the global level (`@global/.agents/<name>/`), never as a whole-file `.md` copy.

```ts
export interface AgentCopyBody {
  chat?: string | null;
  name: string;
}
```

### `AgentDetailReply`

Scenario-aware six-part inspector for one agent: its resolved definition, all files in its chain, declared scenarios, general keys shadowed by a scenario section, tool/right disagreements, runs that fell to general keys, user own words, and shipped/replaced markdown parts.

```ts
export interface AgentDetailReply {
  chat: string | null;
  agent: AgentShown;
  scenario: { as?: AgentWay; for?: string; playingUser?: boolean; session?: string };
  scenarios: { id: string; label: string; as?: AgentWay; for?: string; playingUser?: boolean; session?: string }[];
  files: ({ name: string; folder: string; path: string; level: LayerLevel; kind: "yaml" | "markdown" | "whole"; shared: boolean })[];
  shadowed: ({ file: "agent" | "config" | "tools" | "skills" | "permissions" | "context"; key: string; scenarios: string[] })[];
  disagreements: ({ tool: string; right: string; kind: "held-closed" | "open-off"; message: string })[];
  generalRuns: GeneralRunShown[];
  ownWords: { path: string; level: LayerLevel; text: string }[];
  shippedParts: { name: string; path: string; level: LayerLevel; replaced: boolean }[];
}
```

### `AgentGeneralRunsReply`

Every run that fell back to general keys in this chat or globally.

```ts
export interface AgentGeneralRunsReply {
  chat: string | null;
  runs: GeneralRunShown[];
}
```

### `AgentKeyWriteBody`

Writes or removes one key in one YAML file of an agent's folder at a user level, leaving every other line and comment byte-for-byte intact.

```ts
export interface AgentKeyWriteBody {
  chat?: string | null;
  level: "global" | "character" | "chat";
  file: "agent" | "config" | "tools" | "skills" | "permissions" | "context";
  key: string;
  section?: string;
  value?: JsonValue;
  remove?: boolean;
  none?: boolean;
}
```

### `AgentKeyWrittenReply`

Result of writing or removing one YAML key in an agent's folder, with any scenario sections that shadow a general key.

```ts
export interface AgentKeyWrittenReply {
  agent: string;
  file: "agent" | "config" | "tools" | "skills" | "permissions" | "context";
  key: string;
  section: string | null;
  path: string;
  level: LayerLevel;
  changed: boolean;
  shadowedBy: string[];
}
```

### `AgentOperation`

What an agent's calls are for: a lead's turn, a sub-agent's work, an instance of a task, the reply's writer, a job's agent, a compaction's summary, the save before one, a judging model's question, a tag check's turn, a reader's answer about what it read, a read that keeps the provider's cache warm, a standing session's stretch.

```ts
export type AgentOperation = "lead" | "sub" | "task" | "writer" | "job" | "compaction" | "save" | "judge" | "tag-check" | "reader" | "warm" | "stretch";
```

### `AgentPartWriteBody`

Writes or removes one markdown part of an agent's folder (`own` for `<agent>.md`, or `identity`, `system-prompt`, or a named part). Empty text removes the user's part at that level.

```ts
export interface AgentPartWriteBody {
  chat?: string | null;
  level: "global" | "character" | "chat";
  part: string;
  text: string;
}
```

### `AgentPartWrittenReply`

Result of writing or removing one markdown part of an agent's folder.

```ts
export interface AgentPartWrittenReply {
  agent: string;
  part: string;
  path: string;
  level: LayerLevel;
  removed: boolean;
}
```

### `AgentRef`

One agent of a run: its handle, its definition, the agent that started it, its job, the character it plays, the standing session it is (or for a turn's lead its definition's name), and its definition's lane and tier.

```ts
export interface AgentRef {
  id: string;
  definition: string;
  parent?: string;
  job?: string;
  plays?: string;
  /** The standing session it is (character:c-12, gm), or for a turn's lead its definition's name: the address it is spoken to by. Absent for a one-off helper, a job's agent of a definition that does not stand, and a talk's agent. */
  key?: string;
  /** Its definition's lane, as its header names it. */
  agentLane?: string;
  /** Its definition's tier, as its header names it. */
  tier?: string;
}
```

### `AgentsHandedReply`

What every definition in force for a chat (or for none) is handed before it does anything, in tokens, for the Agents page's table: its opening block, its fixed list whole, what of the list is held against `most` (the user's `tools.fixedTokens`: the list less the tools that write the reply, `toolMark`), their sum, and for a lead whose session in the chat is open what its kept block and list come to. `most` is null where no definition is in force.

```ts
export interface AgentsHandedReply {
  chat: string | null;
  most: number | null;
  agents: { agent: string; opening: number; tools: number; held: number; total: number; kept?: { opening: number; tools: number } }[];
}
```

### `AgentShown`

A definition in force for a chat, as RPH lists it: its file and level, the farther files it replaces, whether it is switched off, its profile, effort and limits as its header says them, how its tools are offered, its fixed tools and the families its search does not reach, the instruction files it reads, what it is given at a run's start and what it is given for each purpose a start may name, the definition its reply goes to a writer through, its tier and lane as its header names them, whether its agents are standing sessions of the chat and whom they may speak to, and what it runs on.

```ts
export interface AgentShown {
  name: string;
  description: string;
  path: string;
  level: LayerLevel;
  replaces: { level: LayerLevel; path: string }[];
  off: boolean;
  parts?: DefinitionPartView[];
  sources?: DefinitionKeySource[];
  model?: string;
  effort?: Effort;
  limits?: DefinitionLimitsView;
  toolsAs?: ToolsAs;
  tools: string[];
  reads: string[];
  given: string[];
  purposes?: { [key: string]: string[] };
  starts?: string[];
  writer?: string;
  tier?: string;
  lane?: string;
  /** Its header's standing: its agents are standing sessions of the chat, keyed by what they play. */
  standing?: true;
  /** Its header's speaks: the sessions and windows its agents may speak to; absent, every session and every window it is a member of. */
  speaks?: string[];
  outOfReach: string[];
  runsOn: DefinitionRun;
}
```

### `AgentSkillsReply`

How each skill in force stands before each definition's agents in a chat (or for none: the shipped and global levels a new chat takes), for the Agents page's grid: each skill with its description, the level of its file, its whole text's size in tokens at the chat's characters to a token (what `always` adds to every call of an agent), and its brief's size where it has a `brief:` (what `brief` adds to every call); each definition with whether it can load skills (it holds `skill_load` or `tool_use`); and a cell for each definition and skill, as RPH reads it.

```ts
export interface AgentSkillsReply {
  chat: string | null;
  skills: { name: string; description: string; level: LayerLevel; tokens: number; briefTokens?: number }[];
  definitions: { name: string; loads: boolean }[];
  cells: DefinitionSkill[];
}
```

### `AgentsReply`

Every definition in force for a chat, or for none: the shipped and global levels as a new chat takes them, and whether this is before the first turn after an update.

```ts
export interface AgentsReply {
  chat: string | null;
  agents: AgentShown[];
  beforeFirstTurnAfterUpdate?: boolean;
}
```

### `AgentToolsReply`

What an agent's requests carry as its fixed list for a chat, as declared (each tool's name and description), the whole's size in tokens against the most the user allows (`tools.fixedTokens`; a list over it is marked, nothing is refused), and every tool the registry holds.

```ts
export interface AgentToolsReply {
  agent: string;
  declared: { name: string; description: string }[];
  tokens: number;
  most: number;
  registered: RegisteredTool[];
}
```

### `AgentUse`

One agent of a run and what it used: what its calls add up to, what it was handed each time it was started, its calls in the order their requests went out, and what it did to its own window.

```ts
export interface AgentUse {
  /** RPH's own id for the run it worked in; a job's run is the job's id. */
  run: string;
  /** Its handle. */
  agent: string;
  definition: string;
  /** The character it plays; null for an agent that plays none. */
  plays: string | null;
  spent: CallsSpent;
  /** What it was handed, each time it was started (its own work, a message that continues it): when, and each item with its size and who chose it. None for an agent of a turn played before RPH told them. */
  sent: { at: number; items: SentItem[] }[];
  calls: CallShown[];
  /** What it did to its own window, in order, read from the trace its folder keeps: none where it did nothing to it, or the folder no longer keeps its trace. */
  window: WindowChange[];
}
```

### `AgentWay`

How an agent is run: session, helper, fork, job, job-helper, reader, or talk.

```ts
export type AgentWay = "session" | "helper" | "fork" | "job" | "job-helper" | "reader" | "talk";
```

### `AgentWorkflowsReply`

Every workflow in force for a chat, or for none: the shipped and global levels a new chat takes.

```ts
export interface AgentWorkflowsReply {
  chat: string | null;
  workflows: WorkflowView[];
}
```

### `ApplyAllItem`

One waiting update, moved-settings carry, or whole-file split handled or left by "Bring all up to date".

```ts
export interface ApplyAllItem {
  kind: "update" | "settings" | "split";
  path: string;
  level: "global" | "character" | "chat";
  chat: string | null;
  did?: string;
  reason?: string;
}
```

### `ApplyNowAsk`

The chat whose open session starts its opening block afresh.

```ts
export interface ApplyNowAsk {
  chat: string;
}
```

### `ApplyNowReply`

What "Apply now" did: the session whose opening block was made afresh at the press, which the next run of each agent takes, or none when no session is open, and what that means in words.

```ts
export interface ApplyNowReply {
  session: string | null;
  note: string;
}
```

### `ApprovalAnswerBody`

His word on a question: go ahead, or not, with a reason the agent is given.

```ts
export interface ApprovalAnswerBody {
  go: boolean;
  reason?: string;
  press?: SteerPress;
}
```

### `ApprovalAnswerReply`

Whether his word reached a question that was waiting.

```ts
export interface ApprovalAnswerReply {
  receipt?: CommandReceipt;
  answered: boolean;
  state: "answered" | "settled" | "unknown";
}
```

### `Arrived`

Whether RPE took the word in hand, and what it does, in words.

```ts
export interface Arrived {
  /** Whether RPE took the word in hand: it runs as its installed copy and a hash was stated, so it checks the build after this answer. */
  taken: boolean;
  /** What RPE does, or why it takes nothing. */
  words: string;
}
```

### `BackupAsk`

Where the archive goes: a file that must not exist yet, its folder there; the backups folder under a name from the time where left out.

```ts
export interface BackupAsk {
  /** The archive's absolute path. */
  out?: string;
}
```

### `BackupMadeReply`

A backup made: its name and where it is, its size, how many files of the tree it holds beside the database, its sha256, and what it left out, each with its cause: a session's store another process held alone, and the links in the tree.

```ts
export interface BackupMadeReply {
  name: string;
  path: string;
  bytes: number;
  files: number;
  sha256: string;
  skipped: BackupSkip[];
}
```

### `BackupPlan`

What a backup made now would hold, said before it is made: the name it would have, the database's size as its file stands now, how many files of the tree and how many bytes they take, and what it leaves out, each with its cause: a session's store another process holds alone now, and the links in the tree.

```ts
export interface BackupPlan {
  name: string;
  database: number;
  files: number;
  bytes: number;
  skipped: BackupSkip[];
}
```

### `BackupShown`

A file of the backups folder: its name, its kind (a copy of the database taken before a new version's migrations, an archive `rpe backup` made, or the migration's backup of today's data), its size and when it was made.

```ts
export interface BackupShown {
  name: string;
  kind: "copy" | "migration" | "archive";
  bytes: number;
  at: number;
}
```

### `BackupSkip`

What a backup leaves out: a link in the tree (cause link: a backup holds what is in the folder, not what a link points to), or a session's store another process holds alone (cause held: nothing else can read it while it does), with the session it is the store of. Its path is its name in the archive.

```ts
export interface BackupSkip {
  path: string;
  cause: "link" | "held";
  /** The session whose store it is. */
  session?: string;
}
```

### `BackupsReply`

The backups folder's files, newest first, and where the folder is.

```ts
export interface BackupsReply {
  folder: string;
  items: BackupShown[];
}
```

### `BaseAsk`

The owner redraws documents of a character's base: each document given is written as the next version of its part, outside any turn; the others stand as they are.

```ts
export interface BaseAsk {
  seed?: string;
  soul?: string;
  inner_voice?: string;
  background?: string;
  appearance?: string;
  lines?: string;
}
```

### `BaseDocument`

The base's documents: seed, soul, inner voice, background, appearance (how they look) and lines (lines of their own, how they speak).

```ts
export type BaseDocument = "seed" | "soul" | "inner_voice" | "background" | "appearance" | "lines";
```

### `BaseNow`

The base as it stands, each document in its newest version, with the accepted growth laid over it (growth is layered over the base wherever the base is shown).

```ts
export interface BaseNow {
  parts: { part: BaseDocument; version: number; text: string }[];
  growth: GrowthOverBase[];
}
```

### `BaseVersionRow`

A version of a part of the base; `standing` marks the one in force (it stands outside turns: a swipe changes none of it).

```ts
export interface BaseVersionRow {
  part: BaseDocument;
  version: number;
  text: string;
  /** The newest version of its part: the one in force. */
  standing: boolean;
  /** The turn it was written in; null when written outside one. */
  turn: TurnId | null;
  by: string | null;
  created: number;
}
```

### `BeatMode`

A beat's fill mark from its first line in the outline window.

```ts
export type BeatMode = "told" | "asked" | "campfire" | "tabletop" | "ruled";
```

### `BetweenChange`

One change along the path between two turns: its id, the turn it is of, or that it stands just before (empty for one placed after the newest turn, at the head), and that turn's number; whether it was placed before that turn (a job's, or his own edit) rather than the turn's own; whether it is his own edit; its lane, operation and words, who made it, its value, whether it applies at the later of the two, and the parts of its level it wrote (what the value's history is asked by).

```ts
export interface BetweenChange {
  id: string;
  turn: string;
  n: number;
  placed: boolean;
  his: boolean;
  lane: "story" | "engine";
  op: string;
  words: string;
  by: string | null;
  value: JsonValue;
  applied: boolean;
  parts: string[];
}
```

### `BookEntries`

A book's entries in its order: each with its title, whether it is switched off, its length, the revision a write must name, LRE's fields, its secret marks and what starts like one that can't be read.

```ts
export type BookEntries = JsonValue;
```

### `BootstrapAnswerAsk`

His word to a bootstrap job that waits for it: go on, asking again after `more` tokens (its token limit again when left out), or end with what it has.

```ts
export type BootstrapAnswerAsk = { go: "on"; more?: number } | { go: "end" };
```

### `BootstrapBatchAsk`

The chats to start the bootstrap job for, one after another: a list of chat ids, or "migrated" for every chat the last migration carried; his choice of what to relive, and his token limit for each job.

```ts
export interface BootstrapBatchAsk {
  chats: "migrated" | string[];
  /** His choice of what to relive: one of the words the bootstrap skill's header offers (`relive:`); left out or null, the skill decides. Another word is refused with the words it takes. */
  relive?: string | null;
  /** His own token limit for this job, a whole number above 0, at which it asks him whether to go on; left out, the setting `bootstrap.askAtTokens` in force for the chat. */
  tokenLimit?: number;
}
```

### `BootstrapBatchReply`

What came of starting the job for several chats, one after another: each chat started, with its job's view, and each refused, with why.

```ts
export interface BootstrapBatchReply {
  started: { chat: string; job: JobView }[];
  refused: { chat: string; why: string }[];
}
```

### `BootstrapChatReply`

A chat's bootstrap: the six facts, the start as it stands, the chat's bootstrap jobs under way (newest first), and the question of each that waits for his word.

```ts
export interface BootstrapChatReply {
  chat: string;
  facts: DoneEnoughShown;
  start: BootstrapStartShown;
  underWay: BootstrapJobShown[];
  questions: BootstrapQuestion[];
}
```

### `BootstrapJobShown`

A bootstrap job of a chat: what it was given (his relive word, the token limit at which it asks), and its view as RPH gives it (null: RPH no longer holds it).

```ts
export interface BootstrapJobShown {
  id: string;
  relive: string | null;
  tokenLimit: number;
  view: JobView | null;
}
```

### `BootstrapQuestion`

A bootstrap job held at its token limit, waiting for his word: the point it reached and the tokens counted when it did, what it spent and how a cached token counts, what its agent last wrote, the six facts as they stand now, and how many more tokens a go-on gives by default.

```ts
export interface BootstrapQuestion {
  job: string;
  at: number;
  tokens: number;
  usage: Usage;
  cachedWeight: number;
  wrote: string | null;
  facts: DoneEnoughShown;
  more: number;
}
```

### `BootstrapStartAsk`

What starts a chat's bootstrap job: his choice of what to relive, and his own token limit for it, where he made them.

```ts
export interface BootstrapStartAsk {
  /** His choice of what to relive: one of the words the bootstrap skill's header offers (`relive:`); left out or null, the skill decides. Another word is refused with the words it takes. */
  relive?: string | null;
  /** His own token limit for this job, a whole number above 0, at which it asks him whether to go on; left out, the setting `bootstrap.askAtTokens` in force for the chat. */
  tokenLimit?: number;
}
```

### `BootstrapStartShown`

The start as it stands for the chat, before any press: whether the bootstrap skill is in force; the relive words its header offers (none while it is off); what each means, as the skill's Reliving section says it (only the words it has a line for), and what a start with no word means there (null: no such line); the token limit at which a job asks him whether to go on, counted as tokens sent and written by every agent of the job with a cached token at `cachedWeight`; and each cap that ends a bootstrap job's run, as in force for the chat (null: none).

```ts
export interface BootstrapStartShown {
  skill: boolean;
  relive: string[];
  /** Each relive word the skill's Reliving section has a line for, with that line as written. */
  means: { word: string; line: string }[];
  /** The skill's Reliving line for a start with no word; null where it has none. */
  noChoice: string | null;
  tokenLimit: number;
  cachedWeight: number;
  caps: ({ key: string; value: number | null })[];
}
```

### `BuildFurtherListReply`

The chat's places that could be built further and its active `worldState.buildFurther` setting.

```ts
export interface BuildFurtherListReply {
  mode: "weighed" | "all" | "asked";
  places: BuildFurtherPlaceShown[];
}
```

### `BuildFurtherPlaceShown`

One place that could be built further on the World page ('Could be built further'), with its parent and whether a build-further job is ready, held for an active turn, or running.

```ts
export interface BuildFurtherPlaceShown {
  ref: string;
  id: string;
  name: string;
  parent: string | null;
  parentName: string | null;
  status: "ready" | "held" | "running";
  heldForTurn: string | null;
  job: string | null;
}
```

### `BuildJob`

A job Build ran or runs: its id, its kind, its world, where it stands, how far it is, the words it ended with, its result so far or at the end, the input it was given and when it last changed.

```ts
export interface BuildJob {
  /** The job's id. */
  jobId: string;
  /** What the job does. */
  kind: "import_lore" | "refine" | "describe_map" | "propose_routines" | "playtest" | "check_world" | "index_text";
  /** The world it works on. */
  worldId: string;
  /** Where it stands; interrupted is a job that was running when RPE stopped. */
  status: "running" | "done" | "failed" | "cancelled" | "interrupted";
  /** How far it is, 0 to 1. */
  progress: number;
  /** What it says: why it failed, or what it left out. */
  message?: string;
  /** What it found: proposals to review, or a Playtest's turns with the lint. */
  result?: JsonValue;
  /** The input it was given, as kept. */
  input: JsonValue;
  /** Epoch ms of its last change. */
  at: number;
}
```

### `BuildJobChanged`

A job of Build changed once it is kept: its id, kind, world, status, how far it is, the words it carries, and its result (what it found so far, or at the end).

```ts
export interface BuildJobChanged {
  /** The job's id. */
  jobId: string;
  /** What the job does. */
  kind: string;
  /** The world it works on. */
  worldId: string;
  /** Where it stands. */
  status: "running" | "done" | "failed" | "cancelled" | "interrupted";
  /** How far it is, 0 to 1. */
  progress: number;
  /** What it says. */
  message?: string;
  /** What it found. */
  result?: JsonValue;
}
```

### `BuildsReply`

When RPE started (epoch milliseconds), and the builds that meet at it.

```ts
export interface BuildsReply {
  name: "rpe";
  version: string;
  started: number;
  builds: BuildsStatus;
}
```

### `BuildsStatus`

The builds that meet at RPE, as its builds route and "Update now" give them.

```ts
export interface BuildsStatus {
  identities?: { running: { state: "verified"; id: string; identity: { version: string; type: "alpha" | "beta" | "rc" | "stable"; build: string; commit: string; series: string; release: string; harness: { version: string; type: "alpha" | "beta" | "rc" | "stable"; build: string; commit: string; series: string; release: string; tag: string } }; key: string } | { state: "unknown" | "unverified"; id: string | null }; disk: { state: "verified"; id: string; identity: { version: string; type: "alpha" | "beta" | "rc" | "stable"; build: string; commit: string; series: string; release: string; harness: { version: string; type: "alpha" | "beta" | "rc" | "stable"; build: string; commit: string; series: string; release: string; tag: string } }; key: string } | { state: "unknown" | "unverified"; id: string | null }; extension: { state: "verified"; id: string; identity: { version: string; type: "alpha" | "beta" | "rc" | "stable"; build: string; commit: string; series: string; release: string; harness: { version: string; type: "alpha" | "beta" | "rc" | "stable"; build: string; commit: string; series: string; release: string; tag: string } }; key: string } | { state: "unknown" | "unverified"; id: string | null }; waiting: { state: "verified"; id: string; identity: { version: string; type: "alpha" | "beta" | "rc" | "stable"; build: string; commit: string; series: string; release: string; harness: { version: string; type: "alpha" | "beta" | "rc" | "stable"; build: string; commit: string; series: string; release: string; tag: string } }; key: string } | { state: "unknown" | "unverified"; id: string | null } };
  /** The build this process runs. */
  running: string;
  /** The build of the app file on disk; null where there is no file, or it gives none. */
  disk: string | null;
  /** Why the file on disk gave no build: it is not there, does not start, or says something else. */
  broken: string | null;
  /** The extension's build as it said at its last registration; null before it has. */
  extension: string | null;
  /** Every build known is the running one, and the file on disk starts. */
  agree: boolean;
  restart: RestartState;
  /** The newest update this process heard of; null before any. */
  update: UpdateProgress | null;
  /** All of it in a sentence or two, as `rpe status` prints it. */
  words: string;
}
```

### `Busy`

The turns and jobs running now.

```ts
export interface Busy {
  /** How many turns and jobs run now. */
  busy: number;
}
```

### `CallBreakPoint`

Where in a model call it broke: before any answer came, while it thought, while it wrote a tool call, while it wrote text none of which was shown, or after some of the reply was shown.

```ts
export type CallBreakPoint = "before" | "thinking" | "tool-call" | "text" | "shown";
```

### `CallCache`

What a model call asked of its provider's cache, and what came of it: the lifetime asked, where the request placed its marks, whether it ran cold and why, expected and missed cached tokens, miss cost, and the first differing part.

```ts
export interface CallCache {
  asked: "none" | "short" | "long";
  marks?: ({ at: "system" | "tools" | "messages"; index: number; lifetime: "short" | "long" })[];
  cold?: true;
  cause?: "lapsed" | "changed";
  expected?: number;
  missed?: number;
  missCost?: number;
  differs?: { part: RequestPartKind; name?: string };
}
```

### `CallFailureKind`

What broke a model call that failed. Made again as the settings say: connection (refused, reset, cut, or the stream ended early), timeout (timed out, or went silent too long), overloaded (the provider is busy or asks to slow down), server (a fault of the provider's server), other. Never made again: credit, key, invalid, too-long, unmade (never sent). refused (the provider refused the request under its own policy) is made again as its own settings say, then goes on on the connection named for refused calls, where one is. restarted: the host stopped while the call was in flight.

```ts
export type CallFailureKind = "connection" | "timeout" | "overloaded" | "server" | "other" | "credit" | "key" | "invalid" | "too-long" | "unmade" | "refused" | "restarted";
```

### `CallPermission`

The permission a write or external tool's call ran under: the lane its tier puts it under (external for a tool of the external tier), the user's setting for that lane, and under Confirm the user's word on the call.

```ts
export interface CallPermission {
  lane: string;
  setting: "auto" | "confirm" | "never";
  answer?: { go: true } | { go: false; reason?: string };
}
```

### `CallRefusal`

Why a tool call never ran: a limit spent before it started, past the most tool calls one answer of its agent may make, the thing it calls out to not switched on for the user, its lane set to Never, the user's no with his reason, a rule that held it, a permission or rule that could not be asked, a hook of his that blocked it with its reason, or a right closed to the calling agent.

```ts
export type CallRefusal = { by: "limit"; hit: LimitHit } | { by: "answer"; max: number } | { by: "switch"; thing: { kind: "hook" | "rule-command" | "command-tool" | "mcp-server" | "http-tool" | "mcp-sign-in" | "connection" | "code-mode"; name: string; target: string }; state: "on" | "waiting" | "off" } | { by: "never"; lane: string } | { by: "declined"; lane: string; reason?: string } | { by: "hold"; rule: string } | { by: "unasked"; error: string } | { by: "hook"; hook: string; reason: string } | { by: "right"; right: string };
```

### `CallShown`

One model call as its row keeps it: what it was for, on what, when, its tokens, its request by part, and what it asked of the provider's cache.

```ts
export interface CallShown {
  /** Its number as its agent counted it, from 1; a save before a compaction counts from 1 again under the agent's own handle. */
  n: number;
  /** What it was for; null for a call kept before RPH named it. */
  operation: AgentOperation | null;
  /** The purpose its agent was started for, where one was known. */
  purpose: string | null;
  model: string;
  connection: string;
  /** The model layer's name for the API its connection's provider speaks. */
  api: string | null;
  effort: Effort | null;
  /** When its request went out, in milliseconds since 1970. */
  started: number;
  /** When its answer ended; for a call a stop or a limit cut off, when its agent ended. */
  ended: number;
  /** Milliseconds since its agent's last request ended; null on the agent's first. */
  sinceLast: number | null;
  /** Tokens sent, those read from and written to the cache among them. */
  input: number;
  cacheRead: number;
  cacheWrite: number;
  /** Tokens written, reasoning among them. */
  output: number;
  reasoning: number | null;
  /** Tokens of pictures drawn among `output`. */
  imageOutput: number;
  /** What this call cost in US dollars; null when unpriced or kept before money was recorded (`costKnown: false`). */
  cost: UsageCost | null;
  /** False when kept before RPE recorded money (`4.97`); true otherwise (even if the model was unpriced). */
  costKnown: boolean;
  /** Provider-scaled request parts with per-part cache and dollar share (`call_ended.parts`); null when unrecorded. */
  partsSpent: PartSpend[] | null;
  /** Dollar share attributed to the model's answer (`call_ended.answerCost`); null when unrecorded. */
  answerCost: number | null;
  /** True when stopped before finishing cleanly, so cost/tokens are 'at least'. */
  cutShort: boolean;
  /** Harness estimate when provider reported no usage. */
  estimated: { calls: number; input: number; output: number } | null;
  /** What it weighs: its tokens as one figure, by the weights of its connection as the settings stood when this was read. */
  weighted: number;
  /** Its request by part; null for a call of a turn played before RPH told them, whose row carries its totals alone. */
  parts: RequestPart[] | null;
  /** What it asked of its provider's cache and what came of it; null where its record gave none. */
  cache: CallCache | null;
  /** Why it stopped, in the provider's word; for a call a stop or a limit cut off, how its agent ended. */
  stop: string;
  error: string | null;
}
```

### `CallsSpent`

What a set of model calls spent together: calls, tokens (with reasoning and image output), the weighted figure, and the dollar cost breakdown.

```ts
export interface CallsSpent {
  calls: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWriteLong: number;
  output: number;
  reasoning: number;
  imageOutput: number;
  /** The weighted figure, a whole number: each token sent fresh counted 1, and each read from the cache, written to it (at its long lifetime, or not) and written by the model counted by its weight, each call by the weights of its connection as the settings stood when this was read. Tokens weighed, never money. */
  weighted: number;
  cost: CostBreakdown;
}
```

### `CardChange`

One change of a turn on its card: its id, its operation, the change in words (as the GM view words it), whether it applied, who decided it, where it came from, how sure it is, its value as written, its reports as codes and each in the engine's answers' words, its undo (the operations undoing it would record, what would be left as report codes and, each part one sentence, in the play answers' words: its kind, what it was done to and why it stays; and one sentence of what the undo does) and the changes that already undid it.

```ts
export interface CardChange {
  id: string;
  op: string;
  words: string;
  applied: boolean;
  by: string | null;
  source: string | null;
  standing: string | null;
  value: JsonValue;
  reports: ReportShown[];
  reportWords: string[];
  undo: { ops: string[]; left: ReportShown[]; leftWords: string[]; words: string };
  undoneBy: string[];
}
```

### `CardQuestion`

A call held for his word under a lane set to Confirm: its id, the agent, the tool, the lane and the arguments, when it was asked, where it stands (waiting, answered, or taken down when the turn stopped), and his answer once given.

```ts
export interface CardQuestion {
  id: string;
  agent: string;
  tool: string;
  lane: string;
  args: JsonValue;
  asked: number;
  state: "waiting" | "answered" | "taken_down";
  answer: { go: boolean; reason?: string } | null;
}
```

### `CarriedBootstrap`

A chat the last migration carried, with how its bootstrap stands (none: no job yet; queued, held, running, asking: its newest job; ended: its newest job ended, how and with what on the job), its newest bootstrap job, that job's question when it waits for his word, and the start as it stands for the chat.

```ts
export interface CarriedBootstrap {
  chat: string;
  state: "none" | "queued" | "held" | "running" | "asking" | "ended";
  job: BootstrapJobShown | null;
  question: BootstrapQuestion | null;
  start: BootstrapStartShown;
}
```

### `CarriedKnowledgeRow`

A statement of what the character knows that the older minds pack of an earlier build holds, and that marking its notes (`minds`) filed carries into an entry of its own: no entry yet, so no id, and nothing to change or strike.

```ts
export interface CarriedKnowledgeRow {
  /** Always true: recorded by an earlier build, not yet an entry. */
  carried: boolean;
  /** Its fields as the entry will hold them: its words (`text`), how it was learned, who told it, whether it is believed and how surely, whom it is kept from, what it is about. */
  fields: { [key: string]: JsonValue };
  /** Story time it was learned, as the engine shows a time; null where none is kept or the chat shows none. */
  date: string | null;
}
```

### `CarriedText`

One text an old engine's record of a reply names, kept word for word beside its turn: the part of the record that names it, where it was in today's user storage, and its words (null where today's clean-up had removed it).

```ts
export interface CarriedText {
  part: string;
  path: string;
  text: string | null;
}
```

### `CarriedTurnReply`

What an old engine recorded on a reply the migration carried, for the reply's Turn page: the engine that played the chat, each part of the record by name, every text it names, why the reply stood with no turn played, and each line where it says something against its turn.

```ts
export interface CarriedTurnReply {
  turn: TurnId;
  chat: string;
  message: string;
  swipe: number;
  /** The engine that played the chat as today's build had it; null where it was not read. */
  engine: "classic" | "agents" | "harness" | null;
  /** The record's parts that hold what an old engine recorded (session, agents, memoryNext, finalEdits, finalParts, prompts, diag, harness), by name, as they were. */
  fields: { name: string; value: JsonValue }[];
  texts: CarriedText[];
  /** Why the reply stood with no turn played (stopped, failed, restarted); null where a turn was played. */
  unplayed: string | null;
  /** Each line where the reply says something against what its turn decided. */
  departures: string[];
}
```

### `CarriedTurnsReply`

A page of a migrated chat's carried turns, in the order the run imported them: each tied to its message and swipe, with the engine that played it, why it stood unplayed, how many departures and texts it holds. `more` says whether turns follow.

```ts
export interface CarriedTurnsReply {
  turns: ({ turn: TurnId; message: string; swipe: number; engine: "classic" | "agents" | "harness" | null; unplayed: string | null; departures: number; texts: number })[];
  total: number;
  more: boolean;
}
```

### `CarryDiffView`

One difference recorded when the install carry compared what each agent ran on before and after carrying per-agent config settings into agent folders.

```ts
export interface CarryDiffView {
  id: number;
  chat: string | null;
  at: number;
  agent: string;
  scenario: string;
  key: string;
  before: JsonValue;
  now: JsonValue;
  seen: boolean;
}
```

### `CarryMode`

How much of a scene's earlier turns its next turn carries: what the Author did in them (continuing), its record of each (records), or only the summary the scene opened with (nothing).

```ts
export type CarryMode = "continuing" | "records" | "nothing";
```

### `CarryReportReply`

Every difference the install carry's comparison recorded for the chat (and the shared global level), for the Agents page and the first message after an update.

```ts
export interface CarryReportReply {
  chat: string | null;
  diffs: CarryDiffView[];
}
```

### `CarryReportSeenBody`

Marks the carry comparison report's differences as seen for the chat (or global when omitted).

```ts
export interface CarryReportSeenBody {
  chat?: string | null;
}
```

### `CastEditedReply`

What the owner's edit of a character did: whether anything changed, the character as the cast lists it now, and what it could not do or left as it was, in the cast's words. The edit is his own change, which the Author is told of in the next briefing.

```ts
export interface CastEditedReply {
  /** False when the character already stood so. */
  changed: boolean;
  character: CastMemberRow;
  notes: string[];
}
```

### `CastingAsk`

The owner sets how large a part a character plays. `as` names the casting; `pin` true pins it, so it stands over the Author's (a casting of his own from then on, until he takes the pin away); false sets it as his casting alone, which the Author may change next turn, and takes any pin away. `as` null with `pin` false takes the pin away and leaves the casting as it is. `line` is the line of the character's part, where he gives one. `group` names the group whose ensemble plays it (null takes it out of its group); `parked` true parks it, false lets it play again; left out, each stands as it is.

```ts
export interface CastingAsk {
  as: CastRole | null;
  pin: boolean;
  line?: string | null;
  group?: string | null;
  parked?: boolean;
}
```

### `CastingRow`

A casting in force: the player's pin, else the Author's; with the Author's line for the character, where it wrote one; the group whose ensemble plays it, where it has one; and `parked` where it is parked.

```ts
export interface CastingRow {
  as: CastRole;
  /** The player pinned it; it stands over the Author's. */
  pinned: boolean;
  line: string | null;
  /** The group it belongs to, by name, whose ensemble's session plays it (`ensemble:<the name's key>`); left out where it has none. */
  group?: string;
  /** True where it is parked: a principal resting, whose session nothing wakes; left out where it is not. */
  parked?: boolean;
}
```

### `CastKnownAsk`

Starts the keeper's Go over what is known job (`for: known`), one person at a time, for the characters named or everyone.

```ts
export interface CastKnownAsk {
  characters?: string[];
  all?: boolean;
}
```

### `CastKnownReply`

The keeper job started for Go over what is known, the characters it covers, and any names the cast did not hold.

```ts
export interface CastKnownReply {
  job: JobView;
  characters: string[];
  refused: { character: string; why: string }[];
}
```

### `CastMemberRow`

A character as the cast lists it: its casting (null: none yet), where its record came from (carried by a migration, played on RPE), its counts, and what waits for its own agent.

```ts
export interface CastMemberRow {
  id: string;
  name: string;
  /** The chat it was first cast in: this chat, or one this chat was branched from. */
  chat: string;
  obsoleteParked?: boolean;
  /** Its casting at the reading; null when it has none there (in the cast, not yet cast). */
  casting: CastingRow | null;
  /** Where its record on the path came from: writes on turns a migration's import wrote (carried), and writes on turns RPE played. */
  from: { carried: boolean; played: boolean };
  /** The world's person it is, by the entity's id; null where none is known. */
  person: string | null;
  counts: EntryCounts;
  waits: CastWaits;
}
```

### `CastPrepareReply`

The understudy preparation job (`for: prepare`), or why nothing was started (e.g. `cast.understudy` is `off` or the session has already lived part of the story).

```ts
export interface CastPrepareReply {
  started: boolean;
  job: JobView | null;
  character: { id: string; name: string } | null;
  why: string | null;
}
```

### `CastPressesReply`

Previews for the three Cast page presses (Weigh what is carried, Go over what is known, Prepare the understudy) and the chat's Cast press jobs listed with the work owed.

```ts
export interface CastPressesReply {
  weigh: { jobs: number; targets: string[]; preview: string };
  known: { characters: string[]; preview: string };
  prepare: { shown: boolean; understudy: "off" | "mind" | "spirit" | "free"; hasLived: boolean; character: { id: string; name: string } | null; preview: string };
  jobs: JobRow[];
}
```

### `CastReply`

Every character the chat knows, with what each holds on the path read; `turn` null: at the chat's newest.

```ts
export interface CastReply {
  chat: string;
  /** The turn read at; null: the chat's newest. */
  turn: TurnId | null;
  /** In the order they were made: this chat's, and those of the chats it was branched from. */
  characters: CastMemberRow[];
}
```

### `CastRewordAsk`

One current mind entry or memory and its replacement text.

```ts
export interface CastRewordAsk {
  id: string;
  rev: string;
  text: string;
}
```

### `CastRewordReply`

Whether the owner changed the words.

```ts
export interface CastRewordReply {
  changed: boolean;
}
```

### `CastRole`

How large a part a character plays.

```ts
export type CastRole = "principal" | "supporting" | "extra";
```

### `CastSession`

A character's session as its sheet shows it: the session that plays it and its definition's tier and lane, where it stands, its window against its model's (null: it has not run), what waits for it, its last stretch (null: none yet), its settings (the profile it runs on in this chat, null for the chat's; trust for `line` and off-screen play from its sheet; its group and parking from its casting), and the profiles it may run on, by name.

```ts
export interface CastSession {
  /** The session that plays it: `character:<id>`, or `ensemble:<key>` for a supporting character of a group. */
  key: string;
  /** The agent definition the session is of. */
  definition: string;
  /** Its definition's tier; null where its header names none. */
  tier: string | null;
  /** Its definition's lane; null where its header names none. */
  lane: string | null;
  state: CastSessionState;
  /** The tokens of its own work at its last stretch's last request. */
  window: { tokens: number; of: number | null } | null;
  /** Words said to it that no stretch has taken yet, and payloads among what waits. */
  inbox: { words: number; payloads: number };
  /** Its newest stretch on the chat's line that has ended. */
  last: { stretch: string; turn: string; job: string | null; status: StretchStatus; began: number; ended: number | null; calls: number; tokensIn: number; tokensOut: number; text: string; error: string | null } | null;
  settings: { profile: string | null; line: boolean; offscreen: OffscreenMode | null; group: string | null; parked: boolean };
  /** Every profile the settings hold, by name. */
  profiles: string[];
}
```

### `CastSessionProfileAsk`

The profile a character's session runs on in this chat, by name; null: none of its own here, so it runs on the chat's.

```ts
export interface CastSessionProfileAsk {
  profile: string | null;
}
```

### `CastSessionState`

Where a character's session stands: open with nothing to do (idle), at work (working), waiting on an answer it asked for (waiting), listening in a window (listening), paused by the owner (paused), its character parked so that it is not woken (resting), or not opened yet: it opens at the first words said to it (not opened).

```ts
export type CastSessionState = "idle" | "working" | "waiting" | "listening" | "paused" | "resting" | "not opened";
```

### `CastStrikeAsk`

An entry of the character's record, by id, struck (true) or its strike taken back (false); with a strike, why, where the player says.

```ts
export interface CastStrikeAsk {
  id: string;
  struck: boolean;
  why?: string | null;
}
```

### `CastStrikeReply`

What a strike, or taking one back, did: whether anything was recorded, the entry now, the knowledge struck with it, the secrets let go; for a strike taken back, the knowledge standing again with it and the secrets held again; and what it could not do, in the cast's words.

```ts
export interface CastStrikeReply {
  /** Whether anything was recorded: false when the entry already stood so. */
  changed: boolean;
  /** The entry as it stands now, at the chat's newest turn. */
  entry: EntryRow;
  /** The knowledge a struck perception gave, struck with it, by id. */
  alsoStruck: string[];
  /** The secrets whose holding the strike took back, by their fact's id. */
  letGo: string[];
  /** A perception's strike taken back: the knowledge its strike struck with it, standing again with it, by id. */
  alsoStood: string[];
  /** A strike taken back: the secrets the knowledge standing again gives, held again, by their fact's id. */
  heldAgain: string[];
  /** What it could not do, and what it left as it was (knowledge struck apart, and the secret it gave), in the cast's words. */
  notes: string[];
}
```

### `CastWaits`

What waits for a character's own agent at the reading: how many of its perceptions of turns RPE played it has not taken in and no job of its own agent has in hand (as the cast's facts count them), how large they are as the chat counts tokens and how many batches its agent would take them in as by the setting cast.takeInTokens (both absent where no count is at hand), the reply of the oldest one's turn (null: none waits, or that turn's reply is not on the path), the turns RPE played since that turn (the one read included), and its last dream (null: it never dreamt), with that turn's reply and its date in story time where the chat's clock shows one.

```ts
export interface CastWaits {
  perceptions: number;
  tokens?: number;
  batches?: number;
  since: number | null;
  turns: number;
  dreamt: { message: number | null; date: string | null } | null;
  /** The names of its carried files not yet filed (the minds notes among them while filing them would carry or close anything). */
  files: string[];
  /** What is on its mind: how many things, their size in tokens as the chat counts them (absent where no count is at hand), whether the setting cast.mindTokens hands all of it to its own agent whole, and whether it has grown: past that, and since its record was last put in order. */
  mind: { count: number; tokens?: number; whole: boolean; grown: boolean };
  /** Whether a session plays it, which putting its record in order needs: its own as a principal's or a supporting character's in no group, or its group's as a member's. */
  played: boolean;
  /** Whether a session of its own plays it (a principal's, or a supporting character's in no group): what it has perceived is taken in by that session, which its page's take-in press starts. A group's member is taken in with its group. */
  own: boolean;
  /** Whether a session plays it and something on its record waits to be put in order (a perception not taken in, a carried file not filed, a mind grown past cast.mindTokens since its record was last put in order): those the press over all starts a job for. */
  inOrder: boolean;
}
```

### `CastWeighAsk`

Starts Weigh what is carried jobs (`for: weigh`): for each character named, or with `all` true (or no names) every character a session plays; members of one ensemble group go over theirs in one job.

```ts
export interface CastWeighAsk {
  characters?: string[];
  all?: boolean;
}
```

### `CharacterListName`

The lists of a character's record the answer bounds.

```ts
export type CharacterListName = "growth" | "mind" | "memories" | "relationships" | "knowledge" | "history" | "perceptions" | "files" | "notes";
```

### `CharacterReply`

Everything on one character's record, by kind; `turn` null: at the chat's newest. Each list is bounded by cast.queryItems and read further back with `part` and `skip`.

```ts
export interface CharacterReply {
  chat: string;
  turn: TurnId | null;
  /** The most items of one list this answer gives (the setting cast.queryItems). */
  listed: number;
  character: CastMemberRow;
  /** Each source bound to it, read live: its title now and how it stands against the base. */
  sources: SourceBindingRow[];
  /** Every version of every part of the base, oldest first. */
  base: BaseVersionRow[];
  now: BaseNow;
  /** The Author's castings of it on the path, oldest first. */
  castings: EntryWriteRow[];
  /** While a principal is away: its whereabouts and intention as the Author recorded them (the entry's fields); null otherwise. */
  away: EntryRow | null;
  /** Its game side by reference to the world's person it is: where it is, what it holds, what it owns elsewhere, its values; null where the store holds no such person. */
  game: { [key: string]: JsonValue } | null;
  growth: EntryItems;
  /** What is on its mind; the carried mind files are under `files`. */
  mind: EntryItems;
  memories: MemoryItems;
  relationships: EntryItems;
  knowledge: KnowledgeItems;
  history: EntryItems;
  perceptions: PerceptionItems;
  files: MindFileItems;
  /** The notes kept on it, by the owner or an agent: each note's `text` and what it is `about`. */
  notes: EntryItems;
}
```

### `ChatDatabaseKept`

A chat's database (rph.sqlite) with its write-ahead log and shared-memory sizes.

```ts
export interface ChatDatabaseKept {
  path: string;
  bytes: number;
  wal: number;
  shm: number;
}
```

### `ChatExportReply`

A chat's head as one document: the chat and the world it plays (null where it plays none), the revision in force, the engine that folded it, the run's seed, the clock in minutes since the world's epoch, the world as played (its document) and the engine's state as plain JSON.

```ts
export interface ChatExportReply {
  chat: string;
  world: string | null;
  revision: string;
  engine: string;
  seed: string;
  clock: number;
  worldDoc: JsonValue;
  state: JsonValue;
}
```

### `ChatImportOutcome`

What came of a chat the last run looked at, in the run's own words.

```ts
export type ChatImportOutcome = "imported" | "replaced" | "played on RPE: left alone" | "a chat made from it was played on RPE: left alone" | "gone from Lumiverse: removed" | "gone from Lumiverse, played on RPE: left alone" | "gone from Lumiverse, a chat made from it was played on RPE: left alone" | "not imported" | "not asked for";
```

### `ChatKeepingReply`

What a chat keeps beyond its turns: its database, any earlier per-session databases and what became of them, its standing sessions, its scenes' and its own shared windows, and its turns' windows by their count and size.

```ts
export interface ChatKeepingReply {
  database: ChatDatabaseKept | null;
  earlierStores: EarlierStoreKept[];
  standing: StandingKept[];
  windows: WindowKept[];
  turnWindows: { count: number; bytes: number };
}
```

### `ChatMessageShown`

A message of a chat as Lumiverse holds it: its place (`index_in_chat`, with a gap where one was deleted), who said it, the text the prompt is built from, the swipe it shows, whether it is hidden, and Lumiverse's revision of it.

```ts
export interface ChatMessageShown {
  /** Lumiverse's id of the message. */
  id: string;
  /** Its chat's id. */
  chat: string;
  /** Lumiverse's `index_in_chat`: a gap where a message was deleted. */
  index: number;
  /** Who said it. */
  role: "user" | "assistant" | "system";
  /** The name it was said under. */
  name: string;
  /** The text the prompt is built from. */
  text: string;
  /** The swipe it shows. */
  swipe: number;
  /** How many swipes it has. */
  swipes: number;
  /** Hidden from the prompt. */
  hidden: boolean;
  /** When it was sent, epoch milliseconds. */
  sentAt: number;
  /** Lumiverse's revision of it: an edit raises it. */
  revision: number;
}
```

### `ChatMessagesReply`

The messages of a chat asked for, in the chat's order.

```ts
export interface ChatMessagesReply {
  messages: ChatMessageShown[];
}
```

### `ChatRow`

A chat RPE plays, as the web shell lists them.

```ts
export interface ChatRow {
  id: string;
  /** The chat's name in Lumiverse. */
  name: string;
  /** When its newest turn on RPE began; null for a chat RPE holds and has not played yet (one a migration imported, one a world was attached to, one a page named before its first turn). */
  lastTurnAt: number | null;
  /** Whether a turn of it runs now. */
  running: boolean;
  /** Whether RPE has played a turn of it. */
  played: boolean;
  /** Whether it plays a world in RPE's store, attached from its start or taken from its next turn, as the chat's state reads it. */
  world: boolean;
}
```

### `ChatsReply`

The chats of the user RPE belongs to, the most recently played first, then those its store holds that it has not played.

```ts
export interface ChatsReply {
  chats: ChatRow[];
}
```

### `ChatStorageRow`

What a chat's folder takes in all, and by area: its notes, its lasting workspace, its turn folders (its turns' shared windows with them), its sessions' own files, its standing sessions' own files, its scenes' and its own shared windows, and the rest of its files.

```ts
export interface ChatStorageRow {
  chat: string;
  /** Its folder below the tree's `chats/`. */
  folder: string;
  bytes: number;
  areas: { notes: number; workspace: number; turns: number; sessions: number; standing: number; windows: number; files: number };
  /** When RPE heard that Lumiverse deleted the chat, epoch milliseconds; its sessions' files are gone, and its other files, its standing sessions and its shared windows stay until he prunes them. */
  deleted?: number | null;
  /** What the chat's rows take of the database, by the length of its rows in every table that carries the chat. */
  rows?: number;
  /** When the sizes were last checked against the disk, epoch milliseconds; null for a chat not measured yet, whose sizes are then none and come at the next read. */
  measured?: number | null;
}
```

### `ChatUpgraded`

What the move came to: the revision the chat plays from its next turn, the id its Undo takes (null where it already plays that revision), whether it took effect, and whether a turn runs now.

```ts
export interface ChatUpgraded {
  /** The revision from the next turn. */
  revision: string;
  /** The id its Undo takes. */
  edit: string | null;
  /** It took effect where it was recorded. */
  applied: boolean;
  /** A turn runs now. */
  waiting: boolean;
}
```

### `ChatUpgradeUndone`

Whether the Upgrade was taken back, and why not where it was not.

```ts
export interface ChatUpgradeUndone {
  /** Something was recorded. */
  undone: boolean;
  /** Why not, in words; empty where it was. */
  words: string;
}
```

### `ChatWindowReply`

What the chat's history window is now, for its marker: whether it is on, the first history message it keeps on the chat's current path, the message just above that, how many messages lie above it, and how many of those the story does not cover yet.

```ts
export interface ChatWindowReply {
  /** The window is on for this chat. */
  on: boolean;
  /** Lumiverse's id of the first history message the prompt holds: the first the window keeps, with the step and the hold as the chat's settings set them, or past it, where the chat's setting lets agents read hidden messages, the first one after it not hidden; null where nothing lies before it, or the window is off. */
  first: string | null;
  /** Lumiverse's id of the history message just above `first`, the one the marker stands under; null where nothing is above it. */
  before: string | null;
  /** History messages above the window. */
  above: number;
  /** Of those, how many the story record does not cover yet; a hidden message counts, among those above, only where the chat's setting lets agents read hidden messages. */
  uncovered: number;
  /** Messages of the chat RPE hid in Lumiverse past its `history.hide` threshold, wherever they lie; they count among those above whatever the chat's setting on hidden messages. */
  hiddenByRpe: number;
}
```

### `CheckBooksReply`

The Clerk job started from the World page's Check the books (`for: "books"`, tied to no turn), the parties checked, and the current book findings (charges drawn on another party's account and parties who paid with no accounts).

```ts
export interface CheckBooksReply {
  job: JobRow;
  parties: string[];
  findings: { wrongAccountCharges: ({ id: string; account: string; accountName: string; owner: string | null; ownerName: string | null; payer: string; payerName: string; at: number; amount: string; memo: string })[]; outsidePayers: { party: string; partyName: string; at: number; amount: string; memo: string }[] };
}
```

### `CheckStoppedShown`

A generation RPE's extension stopped because it could not tell whose chat it was: neither RPE's registration nor the connection's own record could be read.

```ts
export interface CheckStoppedShown {
  /** When, epoch milliseconds by the extension's clock. */
  at: number;
  chat: string;
  /** The generation; null where Lumiverse had not announced it. */
  generation: string | null;
  connection: string;
  /** How the read of RPE's registration from the extension's storage failed. */
  registration: string;
  /** How the read of the connection's own record in Lumiverse failed. */
  mark: string;
}
```

### `ClassifyFailure`

Why a rule's question was not answered by the classifier named for rules' questions.

```ts
export type ClassifyFailure = { code: "part" } | { code: "classifies_none"; connection: string; provider: string } | { code: "unknown_model"; connection: string; model: string; apis: string[]; api?: string } | { code: "connection_gone" | "connection_waits" | "secrets_unread" | "no_key" | "no_signin" | "signin_unrenewed" | "signin_store" | "redirected" | "writes_none"; connection: string } | { code: "too_long"; connection: string; model: string; window: number; tokens: number } | { code: "too_big"; connection: string; max: number; value: number } | { code: "failed"; connection: string; model: string; kind: CallFailureKind; status?: number; said?: string; tries: number } | { code: "no_answer"; connection: string; model: string; tries: number; probability?: number } | { code: "stopped" };
```

### `CommandReceipt`

The recorded outcome of an owner control.

```ts
export interface CommandReceipt {
  op: string;
  requested: "answerJob" | "cancelJob" | "stopTalk" | "closeTalk" | "letGoItems" | "handoff" | "pauseLane" | "letGoLane" | "stopLane" | "pauseSession" | "letGoSession" | "stopSession" | "pause" | "letGo" | "pauseTurn" | "letGoTurn" | "stopTurn" | "pauseJob" | "letGoJob" | "say" | "tell" | "answer" | "retry" | "runOn" | "approval" | "forgetStanding";
  argsDigest: string;
  observed: string;
  generation: string;
  target: string;
  affected: string[];
  survivors: string[];
  state: "requested" | "pending" | "effective" | "refused" | "uncertain";
  reason?: string;
  event?: string;
  effectiveAt?: number;
}
```

### `CommandStatus`

How RPE stands as its own command line is told: the keys in force, the switches and the builds in words.

```ts
export interface CommandStatus {
  /** Each key in force: the provider key by its last four characters (null for one taken from today's connection, whose were never known), when it was made and, for the web token, when it ends; never a key's text. */
  keys: ({ kind: "provider" | "extension" | "web"; last4: string | null; made: number; ends: number | null; taken: boolean })[];
  /** Every user's own switches, each name's newest definition. */
  switches: SwitchEntry[];
  /** The builds that meet at RPE in a sentence or two; null where the server does not say. */
  builds: string | null;
}
```

### `CompactAsk`

The chat whose database is compacted.

```ts
export interface CompactAsk {
  /** The chat whose database is compacted. */
  chat: string;
}
```

### `CompactionShown`

A compaction of a session: its summary, the turn whose work it was, what it stands for, why it was made, its size before and after in tokens, and whether it still stands; one he undid is marked.

```ts
export interface CompactionShown {
  id: string;
  turn: string;
  summary: string;
  at: number;
  of: "turns" | "run";
  turns: string[];
  reason?: "would-not-fit" | "background" | "refused" | "asked" | "fold";
  before?: number;
  after?: number;
  stands: boolean;
  undone?: true;
}
```

### `CompactReply`

Result of compacting a chat's database (VACUUM): bytes before and after, or why compaction was refused (working or none).

```ts
export type CompactReply = { bytes: { before: number; after: number } } | { refused: "working"; sessions: string[]; jobs: string[] } | { refused: "none" };
```

### `ConnectionAuth`

How a connection signs its calls: with its own key, with the sign-in to its provider, or with nothing.

```ts
export type ConnectionAuth = "key" | "signin" | "none";
```

### `ConnectionInput`

A connection to save, whole: with the id of one that exists it replaces that one, and a field left out (or null) is cleared; headers left out keep the stored ones.

```ts
export interface ConnectionInput {
  id?: string;
  name: string;
  provider: string;
  auth: ConnectionAuth;
  baseUrl?: string | null;
  api?: string | null;
  settings?: { [key: string]: string } | null;
  model?: string | null;
  effort?: Effort | null;
  /** Exactly these headers, a text setting a value and null keeping the stored one; null takes them all away. */
  headers?: { [key: string]: string | null } | null;
  serialTools?: boolean | null;
  messageThreads?: boolean | null;
  retries?: number | null;
  /** The user's limits for its models, by model id; null clears them. */
  limits?: { [key: string]: ModelLimitsEntry } | null;
}
```

### `ConnectionModelsAsk`

A connection draft (provider, optional saved connection id, auth, address, API, key) whose offered models to list.

```ts
export interface ConnectionModelsAsk {
  provider: string;
  connection?: string | null;
  auth?: ConnectionAuth;
  baseUrl?: string | null;
  api?: string | null;
  key?: string | null;
  /** Kind of models to list; chat when left out. */
  of?: "chat" | "picture" | "classifier" | "embedding";
}
```

### `ConnectionModelsReply`

The models offered for a connection (chat, picture, classifier or embedding).

```ts
export interface ConnectionModelsReply {
  connection: string;
  models: ModelChoice[];
}
```

### `ConnectionPick`

One of RPE's connections, by its id, picked for the work one of his own agents does, where today's choice named a connection that lives in Lumiverse.

```ts
export interface ConnectionPick {
  agent: string;
  connection: string;
}
```

### `ConnectionPicked`

Each of the agent's files whose `model:` now names the connection picked: the attached one, and the one in force where it is switched on.

```ts
export interface ConnectionPicked {
  written: string[];
}
```

### `ConnectionShown`

A connection as the routes show it: whether a key is set and nothing of the key; its model's limits as RPH uses them, null where nobody knows them; why they could not be read, where they could not; and its newest tag check, whether it keeps the reply's tags and the reply form it got.

```ts
export interface ConnectionShown {
  id: string;
  name: string;
  /** The provider kind the layer offers (anthropic, deepseek, openai-compatible, …). */
  provider: string;
  auth: ConnectionAuth;
  /** Where its calls go instead of the provider's own address. */
  baseUrl?: string;
  /** The API a compatible server speaks, where it may speak more than one. */
  api?: string;
  /** Non-secret values its provider asks beside its key, by name. */
  settings?: { [key: string]: string };
  /** Its model, for an agent whose definition names none. */
  model?: string;
  /** Its own effort, for an agent that names none. */
  effort?: Effort;
  /** It takes one tool call per answer. */
  serialTools?: true;
  /** Message threads are on. */
  messageThreads?: true;
  /** How many times a failed call on it is made again, whenever in the call it failed (a request passed through with no turn: only before any answer came); calls.retries when absent. */
  retries?: number;
  /** What the user entered as each model's limits, by model id. */
  limits?: { [key: string]: ModelLimitsEntry };
  /** What the connection's server reported as each model's limits, by model id. */
  reported?: { [key: string]: ModelLimitsEntry };
  /** Its headers by name, and whether each has a value; never a value. */
  headers?: { name: string; set: boolean }[];
  default: boolean;
  /** For a connection that signs in: whether the sign-in holds. */
  signedIn?: boolean;
  key: { set: boolean; waiting?: boolean } | null;
  limitsInForce: ModelLimits | null;
  /** Why its model's limits could not be read; null where they were read, each of them known or not. */
  limitsProblem?: string | null;
  /** Its newest tag check; null where none was run on it. */
  tagCheck?: TagCheck | null;
}
```

### `ConnectionsShown`

The connections as shown, the default, and the providers offered.

```ts
export interface ConnectionsShown {
  connections: ConnectionShown[];
  default: string | null;
  providers: ProviderOffer[];
}
```

### `ConnectionTested`

A connection's test: how long it took, and the model that answered or the provider's words; and that model's limits where RPH knows them, or why they could not be read.

```ts
export type ConnectionTested = { ok: true; ms: number; model: string; limits: ModelLimits | null; limitsProblem?: string | null } | { ok: false; ms: number; error: string; limits: ModelLimits | null };
```

### `ConsentGrant`

Something the lead allowed to be invented (plan §10.5): who allowed it, for whom, how (its own write, or its answer to a sub-agent), what, within what bounds, and the gap check it rests on.

```ts
export interface ConsentGrant {
  id: string;
  by: AgentRef;
  to?: AgentRef;
  via: { kind: "write"; tool: string; callId: string } | { kind: "answer"; callId: string };
  topic: string;
  bounds?: string;
  /** The gap check it rests on; absent when none was cited. */
  gapCheck?: string;
}
```

### `CostBreakdown`

Dollar cost summary in US dollars across calls: total, uncached and cached sums, component breakdown, provider-billed vs price-reckoned sums, and unpriced, pre-build and cut-short call counts.

```ts
export interface CostBreakdown {
  total: number | null;
  uncached: number | null;
  cached: number | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  billed: { calls: number; total: number };
  reckoned: { calls: number; total: number };
  pricedCalls: number;
  unpricedCalls: number;
  preBuildCalls: number;
  cutShortCalls: number;
}
```

### `DefinitionKeySource`

Where a key of an agent's definition is set: its key, file, level, line, value, and any whole file that holds it back.

```ts
export interface DefinitionKeySource {
  key: string;
  path: string;
  level: LayerLevel;
  line?: number;
  value?: JsonValue;
  heldBy?: string;
}
```

### `DefinitionLimitsView`

An agent's limits as a definition's header and the settings write them: `time` and `callTime` in seconds. Each absent is no limit of its own.

```ts
export interface DefinitionLimitsView {
  calls?: number;
  tokensIn?: number;
  tokensOut?: number;
  time?: number;
  callTokensIn?: number;
  callTokensOut?: number;
  callTime?: number;
  toolRounds?: number;
  toolsPerAnswer?: number;
  toolsAtOnce?: number;
  messages?: number;
}
```

### `DefinitionPartView`

One part of an agent's prompt as its stack holds it: its part name, file, level, SHA-256, and any whole file that holds it back.

```ts
export interface DefinitionPartView {
  part: string;
  path: string;
  level: LayerLevel;
  hash: string;
  heldBy?: string;
}
```

### `DefinitionRun`

What a definition runs on, resolved among the user's connections for the chat it is listed for, each of the three field by field: the connection (its own setting, else the profile in force's nearest row that names one, else its header's `model:`, else his default), the model on it (its own setting, else the profile's, else the connection's own), and the effort it thinks at (its own setting, else the profile's, else the setting for its connection, else its definition's, else its connection's own); the level its model is really sent for that effort (where it differs from the one set: the nearest level its model takes, up or down, or off where its model does not think; null where its provider's own default stands or no connection resolves); the limits it is held to (its header's, each one the settings set standing over it; absent where none holds); where each of the three comes from; and the profile in force for the chat (null where none is named, or the name is no profile).

```ts
export interface DefinitionRun {
  connection: { id: string; name: string } | null;
  model: string | null;
  effort: Effort | null;
  sent: Effort | null;
  limits?: DefinitionLimitsView;
  from: { connection: RunSource; model: RunSource; effort: RunSource };
  profile: string | null;
}
```

### `DefinitionSkill`

How one skill stands before one definition's agents, as a run reads it: its mode; what says so, the first that names it (the setting `agents.<definition>.skills`'s entry for it at a level, the definition's `skills:` entry for it, the setting's `*`, the header's `*`; else the default, `listed`), with the entry (the skill's name or `*`) and the file that decides it; the rules in force for the definition that put the skill before it when they fire; and, for a definition that holds `workflow`, the phases of workflows in force that give it whole.

```ts
export interface DefinitionSkill {
  definition: string;
  skill: string;
  mode: SkillMode;
  from: { by: "setting"; entry: string; level: LayerLevel; path: string; line?: number } | { by: "header"; entry: string; level: LayerLevel; path: string; line?: number } | { by: "default" };
  rules: ({ name: string; path: string; level: LayerLevel; trigger: "always" | "pattern" | "question" | "moment" | "command" | "interval" })[];
  phases: { workflow: string; phase: string; path: string; level: LayerLevel }[];
}
```

### `DeliverPromisesReply`

The Clerk `for: "deliver"` job(s) started for one or all outstanding Promises on the World page.

```ts
export interface DeliverPromisesReply {
  jobs: JobRow[];
  promises: { ref: string; id: string; name: string }[];
}
```

### `DiffRow`

One line of a difference between two texts: in both, only in the second, or only in the first.

```ts
export interface DiffRow {
  op: "same" | "added" | "removed";
  text: string;
}
```

### `DoneEnoughShown`

The six facts of "done enough", in the order the bootstrap skill names them: the lore index, the history the window leaves out, the cast, the story model, the horizon, and each principal's base and memories.

```ts
export interface DoneEnoughShown {
  lore: { known: true; entries: number; indexed: number; stale: number } | FactNotKnown;
  history: { known: true; messages: number; leftOut: number; covered: number; stretches: number; summarized: number; nearestUncovered: MessageStretch | null; nearestUnsummarized: MessageStretch | null } | FactNotKnown;
  cast: { known: true; listed: number; cast: number; uncast: string[] } | FactNotKnown;
  story: { known: true; premise: number; chapters: number; scenes: number; beats: number; threads: number; openThreads: number; arcs: number; principals: number; principalsWithArc: number; player: number } | FactNotKnown;
  horizon: { known: true; entries: number; named: number; clock: boolean; time: HorizonPartShown; place: HorizonPartShown; onStage: HorizonPartShown; holdings: HorizonPartShown } | FactNotKnown;
  principals: { known: true; principals: { id: string; name: string; base: string[]; memories: number; own: number; ownFromPerceptions: number }[] } | FactNotKnown;
}
```

### `DueReply`

What a turn's time brought due, soonest first, as many as the chat's engine.maxDueItems lists, and how many more fell due (null: more did, uncounted).

```ts
export interface DueReply {
  turn: TurnId;
  /** The turn's span as the world prints its two ends; null where no time passed. */
  span: { from: string; to: string } | null;
  items: DueShown[];
  more: number | null;
}
```

### `DueShown`

One thing a turn's time brought due: what kind it is in a person's words, what it is (whose it is by name, what, and where), when it fell due as the world prints it, the level it concerns (null where none), and each change of the turn that concerns it, one to a line in the words the GM view uses for a change (none while there were none).

```ts
export interface DueShown {
  label: string;
  words: string;
  when: string;
  at: string | null;
  changes: string[];
}
```

### `EarlierStoreKept`

An earlier per-session database (sessions/<id>/rph.sqlite) and what RPH says became of carrying it into the chat's database.

```ts
export interface EarlierStoreKept {
  /** The root session id whose database it was. */
  session: string;
  sessions: string[];
  keys: string[];
  path: string;
  bytes: number;
  state: { carried: number; inPart?: SeatUnkept; namedChat?: string } | { uncarried: SeatUnkept } | { forgotten: number } | { duplicate: { of: string; written: number } };
}
```

### `EditOpAsk`

One field of the World page's edit: a value or a fact at a level (world, place:<id>, entity:<id>), set or removed, with how exact and how sure he says a fact is.

```ts
export interface EditOpAsk {
  op: "set" | "remove";
  at: string;
  key: string;
  as: "value" | "fact";
  value?: string;
  precision?: "exact" | "approximate" | "vague" | "unknown";
  standing?: "established" | "proposed" | "assumed";
}
```

### `Effect`

When a change to a setting is in force: at its next use, from the next turn, or from RPE's next start.

```ts
export type Effect = "use" | "turn" | "start";
```

### `Effort`

How hard a model reasons on a call.

```ts
export type Effort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
```

### `EngineBookRemoved`

What the press removed: the book, the chats it was taken out of, whether the book itself was deleted, and what could not be done.

```ts
export interface EngineBookRemoved {
  book: string;
  /** The chats the book was taken out of. */
  detached: string[];
  /** The book was deleted; false where Lumiverse had it no longer, or the removal stopped. */
  removed: boolean;
  /** Why the removal stopped part way, in Lumiverse's words; null where it went through. */
  failed: string | null;
}
```

### `EngineBookShown`

A book today's build made for its worlds, as the press beside it would remove it: its entries, and every chat it is attached to, by name.

```ts
export interface EngineBookShown {
  book: string;
  name: string;
  /** How many entries the book holds, all removed with it. */
  entries: number;
  /** The chats it is attached to: the press takes it out of each, and changes nothing else of them. */
  chats: { chat: string; name: string }[];
}
```

### `EntryCount`

How many entries of a kind a character holds on the path read: standing, and struck.

```ts
export interface EntryCount {
  held: number;
  struck: number;
}
```

### `EntryCounts`

Each kind's counts; the carried mind files with how many of those standing are marked filed.

```ts
export interface EntryCounts {
  growth: EntryCount;
  mind: EntryCount;
  memories: EntryCount;
  relationships: EntryCount;
  knowledge: EntryCount;
  history: EntryCount;
  perceptions: EntryCount;
  files: { held: number; struck: number; filed: number };
}
```

### `EntryItems`

A list of entries, bounded: the newest the setting cast.queryItems allows after passing over `skip`, with what was left out on either side.

```ts
export interface EntryItems {
  items: EntryRow[];
  /** How many the record holds in all. */
  total: number;
  /** How many older ones are left out before what is given. */
  before: number;
  /** How many newer ones are left out after it. */
  after: number;
}
```

### `EntryPart`

The parts of a character's record kept as rows tied to turns, the casting aside.

```ts
export type EntryPart = "growth" | "mind" | "relationship" | "knowledge" | "history" | "perception" | "memory" | "away" | "edit" | "dream" | "note";
```

### `EntryRow`

An entry of a character's record as it stands on the path read: its fields, story time of its first write, its first write, whether it is struck, and every write of it.

```ts
export interface EntryRow {
  rev?: string;
  id: string;
  part: EntryPart;
  /** Every field its writes set, the latest of each: its words among them, as they were written. */
  fields: { [key: string]: JsonValue };
  /** Story time of its first write, as the engine shows a time; null where the chat keeps none. */
  date: string | null;
  /** Its first write: the turn; null where the player wrote it, his own change of no turn, placed after the newest reply. */
  turn: TurnId | null;
  /** That turn's reply on the path. */
  message: number | null;
  /** Whether a migration's import wrote that turn. */
  imported: boolean;
  /** Who wrote it. */
  by: string | null;
  struck: boolean;
  /** Every write of it on the path, oldest first. */
  writes: EntryWriteRow[];
}
```

### `EntryWriteRow`

One write of an entry, as the record keeps it: its turn, that turn's reply on the path (null: on none), whether a migration wrote that turn, who wrote it, and what it said.

```ts
export interface EntryWriteRow {
  /** The turn that wrote it; null for the player's own change, of no turn, placed after the newest reply. */
  turn: TurnId | null;
  /** The number of that turn's reply on the chat's path, from 0; null while the turn is on no path (open, or left behind). */
  message: number | null;
  /** That turn was written by a migration's import, not played on RPE. */
  imported: boolean;
  /** Who wrote it: an agent's definition (`author`, a character's own), `player`, or the migration. */
  by: string | null;
  /** What it said: the fields it set, `drop` among them. */
  wrote: { [key: string]: JsonValue };
}
```

### `ExtensionStatusReply`

How RPE's extension in Lumiverse last said it stands with RPE: whether it holds RPE's registration, why it does not, and the permissions it says it lacks.

```ts
export interface ExtensionStatusReply {
  /** Independent chat event and drawer relay connections. A lost session needs sign-in. */
  sockets?: { events: string; relay: string };
  /** Whether the extension holds RPE's registration, and so marks the replies RPE plays. */
  registered: boolean;
  /** Why it does not, in words a user is shown; null when it does. */
  why: string | null;
  /** The permissions it says it lacks, and why it needs each; null until it has said. */
  missing: MissingPermissionShown[] | null;
  /** The generations it stopped because it could not tell whose chat they were: the latest, and how many since RPE started; null when none. */
  stopped: { last: CheckStoppedShown; count: number } | null;
}
```

### `ExternalEntry`

One thing a scope's files name that runs a command or calls out: a rule's command, a command or HTTP tool, an MCP server, a sign-in origin it calls, a hook, or code mode.

```ts
export interface ExternalEntry {
  kind: "hook" | "rule-command" | "command-tool" | "mcp-server" | "http-tool" | "mcp-sign-in" | "code-mode";
  name: string;
  runs: string;
  path: string;
  level: LayerLevel;
  state: "on" | "waiting" | "off";
  problem?: string;
  signIn?: ServerSignInState;
}
```

### `ExternalShown`

Everything the user's files name that runs a command or calls out, with where each MCP server's sign-in stands.

```ts
export interface ExternalShown {
  /** Each external entry listed by RPH for the scope. */
  entries: ExternalEntry[];
}
```

### `FactNotKnown`

A fact of "done enough" that could not be read, and why, as a code: `unreadable`, its records could not be read (RPE's log has what failed).

```ts
export interface FactNotKnown {
  known: false;
  why: "unreadable";
}
```

### `FactPrecision`

How exact a value or a fact is.

```ts
export type FactPrecision = "exact" | "approximate" | "vague" | "unknown";
```

### `FactShown`

A fact a rule's trigger can name, RPH's or RPE's: what it counts, its groups and fields, its value in the open chat where RPE counts it (null with no chat, or for one of RPH's), and the rules whose text names it.

```ts
export interface FactShown {
  name: string;
  counts: string;
  by?: string[];
  fields?: string[];
  from: "rph" | "host";
  clash?: true;
  value: { count: number; names?: string[]; by?: { [key: string]: number }; namesBy?: { [key: string]: string[] }; rowGroups?: { [key: string]: string[][] }; fields?: { [key: string]: JsonValue } } | null;
  rules: string[];
}
```

### `FactSource`

Where a value or a fact came from.

```ts
export type FactSource = "prose" | "lore" | "author" | "gm" | "character" | "player" | "import" | "default" | "improvised";
```

### `FactsReply`

The facts a trigger can name.

```ts
export interface FactsReply {
  facts: FactShown[];
}
```

### `FactStanding`

How sure a value or a fact is.

```ts
export type FactStanding = "established" | "proposed" | "assumed";
```

### `FileMoveAsk`

A file or folder of the user's to rename, move or copy: its path in the chat's view, and the path it goes to, which nothing stands at; a chat's level names the chat.

```ts
export interface FileMoveAsk {
  chat?: string | null;
  from: string;
  to: string;
}
```

### `FileMovedReply`

Where a file or folder went: its path, the file as the listing now shows it (none for a folder), and the kind of guidance it now is when it went into a folder of one.

```ts
export interface FileMovedReply {
  path: string;
  file: TreeFileRow | null;
  /** The kind of guidance the place is a folder of: a file moved into `rules/` is a rule; null for any other. */
  guidance: GuidanceKind | null;
}
```

### `FilePinAsk`

A file pinned for an agent, or the pin taken away, in the `stack.pins` list of a level's config: the global level's, or a chat's, which names the chat.

```ts
export interface FilePinAsk {
  level: "global" | "chat";
  chat?: string | null;
  /** The agent, by its definition's name. */
  agent: string;
  pinned: boolean;
}
```

### `FilePins`

Every pin the levels' configs hold for a chat, the file and the agent each names, with whether the file is in the chat's view now and whether a definition names the agent: a pin of a file that is gone or of an agent no definition names is listed as such, never dropped.

```ts
export interface FilePins {
  pins: ({ file: string; agent: string; level: LayerLevel; fileFound: boolean; agentNamed: boolean | null })[];
}
```

### `FileReply`

One file of a turn's folder, by its path below the folder, as text.

```ts
export interface FileReply {
  name: string;
  text: string;
}
```

### `FileSplitAsk`

Splits a whole-file agent definition from an earlier build into its own folder at its level, or previews it without writing.

```ts
export interface FileSplitAsk {
  chat?: string | null;
  path: string;
  level?: "global" | "character" | "chat";
  expect?: string;
  carry?: string[];
  carryOverridden?: boolean;
  preview?: boolean;
}
```

### `FileSplitReply`

The split preview and, when applied (not preview), what was written and removed.

```ts
export interface FileSplitReply {
  preview: WholeFileSplitPreview;
  result: WholeFileSplitResult | null;
}
```

### `FileSplitsReply`

Every whole-file definition from an earlier build at a user's level, with what splitting each would carry and leave.

```ts
export interface FileSplitsReply {
  splits: WholeFileSplitPreview[];
}
```

### `FileSwitchAsk`

A file's name switched off or on again in the `stack.off` list of a level's config: the global level's, or a chat's, which names the chat.

```ts
export interface FileSwitchAsk {
  level: "global" | "chat";
  chat?: string | null;
  off: boolean;
  /** For a hooks file: the hook of it switched, by its name. */
  hook?: string;
}
```

### `FileUpdate`

One of the user's own files that stands behind the shipped file of its name: a copy made from a shipped text that updates have changed since, or taken away, so that what they brought is not in it. Which shipped text it was made from is told by its lines: the nearest of every text the shipped file has held.

```ts
export interface FileUpdate {
  /** A chat whose view names the file by `path`, to send with it; null for a file of every chat. */
  chat: string | null;
  /** Every chat whose view holds the file: none for a file of every chat, one for a chat's own, each chat of the character for a character's. */
  chats: string[];
  /** Its path in that chat's view, as the file routes take it. */
  path: string;
  level: "global" | "character" | "chat";
  /** The folder of the character (or group) its level is or sits in, as the tree names it; null for a file of every chat. */
  character: string | null;
  /** For a chat's own file, the chat's folder as the tree names it; null otherwise. */
  folder: string | null;
  /** The shipped file of its name; null where an update took it away. */
  shipped: string | null;
  /** The SHA-256 of the user's file now: send it as an apply's `expect`. */
  hash: string;
  /** When the latest update that changed the shipped file, or took it away, came, epoch milliseconds. */
  at: number;
  /** When the update came that first changed the shipped file from the text this copy was made from. */
  since: number;
  /** How many updates changed the shipped file since that text. */
  updates: number;
  /** An update took the shipped file away: there is nothing to merge, and taking the shipped file is taking this one away too. */
  gone: boolean;
  /** An update brought the shipped file new under the name of this file, made before it came: there is no shipped text it was made from and nothing to merge; compare the two, take the shipped file, or keep this one. */
  arrived: boolean;
  /** The copy is byte for byte the shipped file as it was before the update of `since`: nothing in it is the user's. */
  untouched: boolean;
  /** Whether the copy is enough of a shipped text to have been made from it (the setting `files.updateAlike`); where it is not, no merge is offered. */
  base: boolean;
  /** Lines the updates added to the shipped file since the text this copy was made from. */
  added: number;
  /** Lines the updates took out of it. */
  removed: number;
  /** What merging the updates' changes into the copy would come to; null where no merge is offered (`base` false, or `gone`). For a moved file, what merging them into the copy at its new name comes to: the shipped text it was made from, the copy, and the shipped file at the new name. */
  merge: { clean: boolean; conflicts: number; same: boolean } | null;
  /** When the user settled it (took the update into it, or chose to keep it as it is), where no update changed the shipped file since; null while it waits. */
  settled: number | null;
  /** Where an update took the shipped file away and the shippers' moves lists move it to a new name: the new place, and what carrying the copy there would take with it. Carrying writes the merge at the new place, carries his config's names, and takes the copy away where it stood, its text kept as an earlier version. */
  moved?: { to: string; shipped: string; taken: boolean; placed: boolean; configs: ({ level: LayerLevel; key: "stack.off" | "stack.pins"; entry: string; to: string })[]; readBy: string[]; blocked: string | null };
  /** Where the shippers' moves lists split the shipped file into others: the shipped files its parts went to. Said, never carried. */
  splitInto?: string[];
  /** Asked for one file: what the updates changed of the shipped file, line by line, from the text the copy was made from to the shipped file now (for a moved file, to the shipped file at the new name). */
  lines?: DiffRow[];
  /** Asked for one file: the merged text, with the places left to settle marked; null where no merge is offered. */
  merged?: MergedText | null;
}
```

### `FileUpdateApplied`

What was done with an update that waited for a file of the user's, and how the file stands after it.

```ts
export interface FileUpdateApplied {
  path: string;
  level: "global" | "character" | "chat";
  /** A chat whose view names the file; null for a file of every chat. */
  chat: string | null;
  /** `merged`: the file was written with the update's changes brought into it. `shipped`: the file was taken away and the shipped one is in force (also where a merge came out the shipped file itself, or the copy was never changed; for a moved file, the shipped file at the new name, `to`). `kept`: the file stands as it was, and the update is settled for it. `written`: the text sent was written. `carried`: a moved file's copy was written at its new name (`to`) with the update's changes, its config names carried, and the copy taken away where it stood. `none`: the merge left places to settle, so nothing was written and `merged` holds the text with them marked. */
  did: "merged" | "shipped" | "kept" | "written" | "carried" | "none";
  /** The file's hash now (for `carried`, the file at the new name's); null where it was taken away. */
  hash: string | null;
  /** Whether an update took away the shipped file this one stood in place of: where it did, no file of the name is in force once this one is taken away. */
  gone: boolean;
  /** The earlier version that keeps the file's text as it was before this (its time, as the versions route names it), where this replaced or removed that text; null otherwise. */
  version: number | null;
  /** The file as the listing now shows it (for `carried`, the file at the new name); null where it was taken away. */
  file: TreeFileRow | null;
  /** For `none`: the merged text with the places to settle marked; null otherwise. */
  merged: MergedText | null;
  /** For a moved file carried or taken away: where the file in force now is, the user's at the new name (`carried`) or the shipped one there (`shipped`). */
  to?: string;
  /** For a moved file carried or taken away: how many entries of the user's config at its level that named the old item now name the new one. For a config's settings carried: how many were. */
  names?: number;
  /** For a moved file carried or taken away: the config whose names of the old file were carried to the new one, where any were. */
  config?: string;
}
```

### `FileUpdateApplyAsk`

One of the user's own files that stands behind the shipped file of its name, and what to do with the update that waits for it.

```ts
export interface FileUpdateApplyAsk {
  /** The chat whose view names the file; none for a file of every chat. */
  chat?: string | null;
  /** The file's path in that view, as the list gives it; with `carry`, a config's path to carry its settings that name moved files. */
  path: string;
  /** The level the user's own file is at, where `path` names another level's file of its name; left out, the file at `path` itself. */
  level?: "global" | "character" | "chat";
  how: FileUpdateHow;
  /** The `hash` the list gave for the file. Nothing is written or removed unless the file is still as it was then: if it has changed since (or is gone), the answer is 409 with `hash`, the file's hash now (null where it is gone). Left out, the file as this call reads it. */
  expect?: string;
  /** With `text`: the whole text to write, the merge as he settled it. With `carry`: the whole text to write at the new name, as he settled it; left out, the merge. */
  text?: string;
}
```

### `FileUpdateHow`

What is done with an update that waits for a file of the user's: `merge` brings its changes into his file, `shipped` takes his file away so the shipped one is taken, `keep` leaves his as it is, `text` writes a text he settled by hand, `carry` takes a moved file's copy to its new name with the update's changes merged in.

```ts
export type FileUpdateHow = "merge" | "shipped" | "keep" | "text" | "carry";
```

### `FileUpdatesApplyAllAsk`

Applies every clean waiting file update and every clean whole-file split (or previews them without writing).

```ts
export interface FileUpdatesApplyAllAsk {
  chat?: string | null;
  preview?: boolean;
}
```

### `FileUpdatesApplyAllReply`

What "Bring all up to date" applied (or would apply) cleanly, and what was left for manual choice.

```ts
export interface FileUpdatesApplyAllReply {
  preview: boolean;
  applied: ApplyAllItem[];
  remaining: ApplyAllItem[];
}
```

### `FileUpdatesReply`

The user's own files that stand behind the shipped files of their names, those he settled among them, how many wait, what he settled since the last update, and what of the shippers' moves lists is offered nothing.

```ts
export interface FileUpdatesReply {
  /** How many of them wait: are not settled. */
  waiting: number;
  files: FileUpdate[];
  /** Every file whose update he settled since the last update that changed a shipped file, oldest first, whether or not it still stands behind; none where one file alone was asked for. */
  done: SettledFile[];
  /** Each config of the user's, at his global level and the levels read, whose settings name shipped files that moved, waiting to be carried to the new names; with `path` naming a config, that one. */
  settings: MovedSettings[];
  /** Each entry of the shippers' moves lists (`@shipped/moves/*.yml`) that is offered nothing, with why: a copy of the file it names is listed as its shipped file being taken away, with nothing to carry it to. */
  moveProblems: MoveProblem[];
}
```

### `FileVersionRow`

One earlier version of a file of the user's: when it was kept, its size and its hash.

```ts
export interface FileVersionRow {
  /** When it was kept, epoch milliseconds: the time of the save (or the delete) that replaced it. It names the version of this file, and `at` asks for it whole. */
  at: number;
  /** Its size in bytes. */
  bytes: number;
  /** Its SHA-256, lower-case hex, as a read of a file gives it. */
  hash: string;
}
```

### `FileVersionsReply`

A file's earlier versions, the newest first, each with its time, size and hash; and, when one is asked for by its time, that version whole.

```ts
export interface FileVersionsReply {
  /** The file's path in the chat's view. */
  path: string;
  /** Whether the file is not there now: it was deleted, and its versions were kept. */
  gone: boolean;
  versions: FileVersionRow[];
  /** The version `at` asked for, whole; null when none was asked for. */
  version: FileVersionText | null;
}
```

### `FileVersionText`

One earlier version of a file, whole.

```ts
export interface FileVersionText {
  at: number;
  bytes: number;
  hash: string;
  /** The file's text as it was. */
  text: string;
}
```

### `FileWriteAsk`

The whole text of a file, written as the user at a level (for a file of another level, the user's own file of its name there); a chat's level names the chat.

```ts
export interface FileWriteAsk {
  level: LayerLevel;
  chat?: string | null;
  text: string;
  /** The `hash` a read of the file gave. The write is made only if the file is still as that read found it; if it has changed since (or is gone), nothing is written and the answer is 409 with `hash`, the file's hash now (null where it is gone). Left out, the file is written whatever it holds. */
  expect?: string;
}
```

### `FileWrittenReply`

What writing a file or switching its name answers: the file as the listing now shows it.

```ts
export interface FileWrittenReply {
  file: TreeFileRow | null;
}
```

### `FindStopped`

Why the file host stopped before it had looked everywhere, each way it did with its counts: at the cap on hits with more there, past files too large to search, at lines cut to a length, or out of time.

```ts
export interface FindStopped {
  /** The hits reached `max`, the host's own cap, and more were there. */
  limit?: { max: number };
  /** A search passed over `files` files larger than `bytes` bytes. */
  large?: { files: number; bytes: number };
  /** A search cut `lines` of the lines it gave to `chars` characters each. */
  cut?: { lines: number; chars: number };
  /** It ran out of the `ms` milliseconds it was given. */
  time?: { ms: number };
}
```

### `FiringShown`

A rule that fired in the chat, as kept: the firing whole, with its id, when, and the turn or the job of his it was told in (run and talk: not kept, so null).

```ts
export interface FiringShown {
  firing: RuleFiring;
  id: string;
  at: number;
  turn: string | null;
  run: string | null;
  job: string | null;
  talk: string | null;
}
```

### `FiringsReply`

A page of a chat's firings, newest first, and the cursor of the next page (null: none).

```ts
export interface FiringsReply {
  items: FiringShown[];
  next: string | null;
}
```

### `FoldDifference`

Where RPE's fold of a chat differs from today's: at a swipe (its message and number) or at the chat's head; the values that differ, by path; and whether today's state there is kept as the turn's start.

```ts
export interface FoldDifference {
  at: { message: string; swipe: number } | "head";
  turn: TurnId;
  values: string[];
  kept: boolean;
}
```

### `FolderAsk`

A folder of the user's to make, by its path in the chat's view; a chat's level names the chat.

```ts
export interface FolderAsk {
  chat?: string | null;
  path: string;
}
```

### `FolderEntry`

One entry of a turn's folder: its path below the folder, its size (a folder's is what its files hold), and whether it is a folder.

```ts
export interface FolderEntry {
  name: string;
  bytes: number;
  folder: boolean;
}
```

### `FolderReply`

The whole of a turn's folder, every level down; none for a turn that has no folder. Where the file host stopped short of the whole folder, what it found, and how it stopped.

```ts
export interface FolderReply {
  files: FolderEntry[];
  /** How the file host stopped short of the whole folder; absent when it listed it all. */
  stopped?: FindStopped;
}
```

### `GapCheck`

A gap check run (plan §10.5): who ran it, on what, by which names and words, each place it searched with what came back there, and where its evidence was saved.

```ts
export interface GapCheck {
  id: string;
  by: AgentRef;
  topic: string;
  terms: string[];
  searched: ({ where: string; hits: ({ ref: string; title: string; snippet: string; how: "words" | "meaning" })[] })[];
  saved?: string;
}
```

### `GeneralRunShown`

A run of an agent in a way or for a purpose its files have no section for: it ran on its general keys.

```ts
export interface GeneralRunShown {
  agent: string;
  ways: AgentWay[];
  purpose?: string;
  missingWays: AgentWay[];
  missingPurpose?: string;
  at: number;
}
```

### `GivenName`

A name a definition's `given:`, or one of its purposes, lists: what kind of thing it is, who finds it (RPH its own kinds, RPE its views), whether RPE gives it at the chat's newest turn (null for RPH's, found at the run), and its size there in tokens, at the chat's characters to a token (null for RPH's and for a name nothing provides).

```ts
export interface GivenName {
  name: string;
  kind: "file" | "chat" | "lore" | "prompt" | "world" | "story" | "cast" | "turn" | "index" | "ruleset" | "map" | "view";
  by: "rph" | "rpe";
  found: boolean | null;
  tokens: number | null;
}
```

### `GivenReply`

What each agent definition in force for a chat is given by name, for a start that names no purpose (`given`) and for each purpose a start may name (`purposes`: each with what the definition hands a start for it in place of `given`), read at the chat's newest turn (null: it has none yet) with each name's size there, and the names of RPE's that nothing provides.

```ts
export interface GivenReply {
  chat: string;
  turn: string | null;
  definitions: { name: string; off: boolean; given: GivenName[]; purposes: { name: string; given: GivenName[] }[]; missing: string[] }[];
}
```

### `GoingBackShown`

Going back as it stands, and his word: the steps with the configured branch and what the swap recorded, the permissions by name, what today's build put in Lumiverse, and, only once he has said he will not go back, each engine book with a press.

```ts
export interface GoingBackShown {
  /** The branch the previous build is kept on (`migration.previousBranch`). */
  branch: string;
  /** The steps of going back, as rpe down prints them. */
  steps: string[];
  /** The permissions the previous build asks for, by name. */
  permissions: string[];
  /** When he said he will not go back; null where he has not. */
  said: string | null;
  /** What today's build put in Lumiverse, counted, as the last real run found it; null before any run. */
  lumiverse: JsonValue | null;
  /** The engine books in Lumiverse now, each with a press: null until he has said he will not go back. */
  books: EngineBookShown[] | null;
  /** Why no engine book is listed where he has said it: RPE is not set up for a Lumiverse, or Lumiverse could not be read. */
  booksWhy: string | null;
}
```

### `GoOnAsk`

How a stopped turn goes on, each left out as it stood: the connection (by its name or id) and the model and effort of the lead's calls from here on, a point's call to go back to (what tools wrote after it stands), more of the turn's limits, and optional words to steer the Author when it resumes.

```ts
export interface GoOnAsk {
  connection?: string;
  model?: string;
  effort?: Effort;
  from?: number;
  more?: TurnMore;
  say?: string;
}
```

### `GoOnReply`

What a press to go on with a stopped turn did: the generation Lumiverse began for it, how the reply was asked for (continue the message that holds what went out, regenerate it, or a reply after the player's message) and whether the reply shown is kept and written after (keep) or written whole again (drop); or why nothing began: nothing of the turn can be gone on with, it left the chat's path, a run of the chat goes on, a press of the chat waits already, no such point, or Lumiverse would not begin the reply (with its words).

```ts
export type GoOnReply = { started: { generation: string; as: "continue" | "regenerate" | "new"; shown: "keep" | "drop" } } | { refused: "none" | "left" | "running" | "asked" } | { refused: "point"; call: number } | { refused: "not-started"; words: string };
```

### `GrowthOverBase`

A change a reflection proposed and the Author accepted, laid over the base: its words, what caused it, and its date in story time.

```ts
export interface GrowthOverBase {
  id: string;
  text: string;
  cause: string | null;
  date: string | null;
}
```

### `GuidanceKind`

A kind of guidance a folder of the tree holds: the agents' definitions, skills, rules, hooks, prompt parts, tools, workflows or profiles.

```ts
export type GuidanceKind = "agents" | "skills" | "rules" | "hooks" | "prompts" | "tools" | "workflows" | "profiles";
```

### `HaltCause`

Why a turn's run ended without finishing its work: a failure after its tries (a provider's refusal among them), a stop, one of the turn's limits, a restart that cut it off.

```ts
export type HaltCause = "failed" | "stopped" | "limit" | "restart";
```

### `HaltedReply`

The chat's turns that stopped before they finished and can be gone on with, the newest first; one where the route names it.

```ts
export interface HaltedReply {
  halted: HaltedTurn[];
}
```

### `HaltedTurn`

A turn that stopped before it finished and whose work can be gone on with, as RPH keeps it: the turn, the message its reply went to (null where Lumiverse kept none), why it stopped, the error as it was given (for a refusal, broke.failure is refused, detail the provider's words), the limit it reached, when, the lead's calls in the work, what all its runs spent and their time, the reply shown before it stopped, its lead's definition, connection, model and effort, its points, whether its work is whole (false: rebuilt without the lead's thinking), and the Assistant's job that tried it first.

```ts
export interface HaltedTurn {
  turn: string;
  message: string | null;
  cause: HaltCause;
  error?: { code: "no-reply" | "limit" | "provider" | "stopped" | "failed" | "no-definition" | "no-tags" | "hook" | "resume" | "closed"; resume?: ResumeRefusal; hook?: string; limit?: LimitHit; detail?: string; agent?: string; text?: string; broke?: { failure: CallFailureKind; tries: number; category?: string; connection?: string } };
  limit?: LimitHit;
  at: number;
  calls: number;
  usage: Usage;
  ms: number;
  shown: string;
  lead: { definition: string; connection: string; model: string; effort?: Effort };
  points: ResumePoint[];
  whole: boolean;
  parked: boolean;
  tried: string | null;
}
```

### `Handed`

What an agent is handed before it does anything, as a run starting now would hand it, counted as RPH counts a call at the chat's characters to a token: each part of its opening block in order (a part the briefing is handed for a situation listed with its situations and not counted), the block whole as a call's `openingTokens` counts it; each tool of its fixed list and the list whole as a call's `toolTokens` counts it, against the most the user allows (`tools.fixedTokens`); their sum; and for a lead whose session in the chat is open, what its kept block and list come to, which its runs send until Apply now or a new session.

```ts
export interface Handed {
  agent: string;
  opening: { parts: ({ kind: StackPartKind; part: string; path: string; level: LayerLevel; where: "opening" | "briefing"; situations?: string[]; chars: number; tokens: number })[]; chars: number; tokens: number };
  tools: { list: { name: string; family: string; chars: number; tokens: number }[]; chars: number; tokens: number; most: number };
  total: number;
  kept?: { opening: number; tools: number };
}
```

### `HeldWindowItemShown`

One item held in a standing session's window, with its name, kind, description, token size, and state.

```ts
export interface HeldWindowItemShown {
  name: string;
  kind: string;
  what: string;
  tokens: number;
  state: "carried" | "let_go" | "at_hand";
  line?: number;
  note?: string;
}
```

### `HiddenAt`

A message RPE hid in Lumiverse: its id, and its number on the chat's path now (null where the path does not hold it, or RPE is not set up to read it).

```ts
export interface HiddenAt {
  id: string;
  index: number | null;
}
```

### `HistoryHidden`

How RPE's hide of a chat's old messages in Lumiverse stands: what it holds as hidden, the first and last of them along the path, what he showed again himself, the setting in force, whether a hide or an unhide goes on, and the last failure while no later one ended well.

```ts
export interface HistoryHidden {
  /** Messages RPE hid and holds as its own. */
  count: number;
  /** The first of them along the chat's path; null for none. */
  first: HiddenAt | null;
  /** The last of them along the chat's path; null for none. */
  last: HiddenAt | null;
  /** Messages RPE hid that he showed again himself: never hidden again. */
  released: number;
  /** The chat's `history.hide.by` is not off. */
  on: boolean;
  /** The chat's `history.hide.by`: off, messages or tokens. */
  by: "off" | "messages" | "tokens";
  /** The chat's `history.hide.keep`: messages kept shown since the latest, by messages. */
  keep: number;
  /** The chat's `history.hide.keepTokens`: tokens kept shown since the latest, by tokens. */
  keepTokens: number;
  /** The chat's `history.hide.coveredOnly`: only messages the story record covers are hidden. */
  coveredOnly: boolean;
  /** A hide or an unhide of the chat goes on now. */
  running: boolean;
  /** The last hide or unhide that failed, while no later one ended well; null for none. */
  failed: { at: number; words: string } | null;
}
```

### `HistoryUnhidden`

What Unhide all did: how many messages RPE showed again in Lumiverse, in how many calls.

```ts
export interface HistoryUnhidden {
  /** Messages shown again. */
  shown: number;
  /** Calls made of Lumiverse's bulk-hide. */
  calls: number;
}
```

### `HoldReason`

One reason work is on hold.

```ts
export type HoldReason = "run" | "turn" | "session" | "lane" | "user" | "job" | "settlement";
```

### `HookEvent`

A moment a hook of his runs at, as his hooks file writes it.

```ts
export type HookEvent = "turn-start" | "before-tool" | "after-tool" | "before-release" | "after-release" | "run-end" | "session-close" | "before-compaction" | "job-start" | "job-end";
```

### `HorizonEntryRow`

An entry of the Author's horizon, as the store keeps it: as the Author wrote it, with the level of the world it names now (none: words that name nothing).

```ts
export interface HorizonEntryRow {
  at: string;
  ref: string | null;
  name: string | null;
  /** How deep the world state shows it: a whole number of levels, or `full`. */
  depth: number | "full";
}
```

### `HorizonPartShown`

One part of the horizon's seed: whether it is recorded, and how many of its values stand established, assumed or proposed by the change that set each, and how many carry no standing.

```ts
export interface HorizonPartShown {
  recorded: boolean;
  established: number;
  assumed: number;
  proposed: number;
  none: number;
}
```

### `HousekeepingAsk`

Run or preview Housekeeping now for the chat: by hand (default, zero model calls) or by each session (for: tidy).

```ts
export interface HousekeepingAsk {
  how?: "hand" | "ask";
  preview?: boolean;
}
```

### `HousekeepingPlanRow`

What Housekeeping now sees and would do for one standing session.

```ts
export interface HousekeepingPlanRow {
  key: string;
  displayName: string;
  characterId?: string;
  isUnderstudy?: boolean;
  role: "person" | "head" | "author";
  tokens: number;
  tellTokens: number | null;
  largest: { name: string; what: string; tokens: number }[];
  handItems: string[];
  handPieces: string[];
  handTokens: number;
  handMode: "let_go" | "handoff" | "none";
  askCalls: number;
  askTokens: number;
}
```

### `HousekeepingPreviewReply`

Preview of Housekeeping now across every standing session of a chat, ordered people first, then heads, the Author last.

```ts
export interface HousekeepingPreviewReply {
  totalSessions: number;
  totalTokens: number;
  afterUpdate: boolean;
  askEstimate: { calls: number; tokens: number };
  sessions: HousekeepingPlanRow[];
}
```

### `HousekeepingReply`

Preview or execution result of Housekeeping now for a chat.

```ts
export interface HousekeepingReply {
  how: "hand" | "ask";
  preview: boolean;
  afterUpdate: boolean;
  totalSessions: number;
  totalTokens: number;
  askEstimate?: { calls: number; tokens: number };
  sessions?: HousekeepingPlanRow[];
  results?: HousekeepingResultRow[];
}
```

### `HousekeepingResultRow`

Outcome of Housekeeping now for one standing session.

```ts
export interface HousekeepingResultRow {
  key: string;
  displayName: string;
  role: "person" | "head" | "author";
  action: "let_go" | "handoff" | "tidy" | "none";
  names?: string[];
  tokens?: number;
  became?: "at-work" | "inbox" | "woken" | "window" | null;
  purpose?: "tidy";
}
```

### `ImprovisedActionAsk`

The player's action on an improvised item: accept (clear the improvised mark), mend (update its fields and accept), or strike (remove/drop it from state).

```ts
export interface ImprovisedActionAsk {
  /** Which action to take on the improvised item. */
  action: "accept" | "mend" | "strike";
  /** Mended name (for an entity, place, or quest). */
  name?: string;
  /** Mended description (for an entity or place). */
  description?: string;
  /** Mended text or single-field replacement (from the chat chip or Turn page). */
  text?: string;
  /** Mended value (for a world fact). */
  value?: string;
  /** Additional mended fields to apply to the item. */
  fields?: { [key: string]: JsonValue };
}
```

### `ImprovisedActionReply`

Outcome of Accept, Mend, or Strike on an improvised item.

```ts
export interface ImprovisedActionReply {
  id: number;
  action: "accept" | "mend" | "strike";
  status: "accepted" | "mended" | "struck";
  what: string;
}
```

### `InstallFact`

One of the install's facts, which the command line sets and no page writes: its key in config.json, what it is, its value, and where it was given (config.json, the environment, or where the install put the data folder).

```ts
export interface InstallFact {
  key: string;
  name: string;
  value: JsonValue;
  from: "config.json" | "environment" | "install";
}
```

### `JobChange`

One change a job recorded: its id, its lane and operation, its value, who decided it, where it came from, how sure it is, what it cites, whether it applied, its reports, the tool whose call made it (for a change an Assistant's tool made in the job; null for an engine write), the changes of his that undid it, the other changes that go with it (of the edit or the unit it was made in, which one Undo takes back whole), whether it is taken back already (by its own Undo or with those), and what undoing it would do now: the operations it would record (none: an Undo would take nothing back) and what would be left, as report codes and, each part one sentence, in the play answers' words, its kind, what it was done to and why it stays (a change applied and not taken back; for any other, nothing).

```ts
export interface JobChange {
  id: string;
  lane: string;
  op: string;
  value: JsonValue;
  by: string | null;
  source: string | null;
  standing: string | null;
  precision: string | null;
  cite: JsonValue;
  applied: boolean;
  reports: ReportShown[];
  tool: string | null;
  undoneBy: string[];
  together: string[];
  undone: boolean;
  undo: { ops: string[]; left: ReportShown[]; leftWords: string[] };
}
```

### `JobChangesReply`

What a job recorded, change by change in the order recorded, and the evidence it was told as it went (its gap checks, consents and rules fired).

```ts
export interface JobChangesReply {
  job: string;
  changes: JobChange[];
  told: TurnTold;
}
```

### `JobLimits`

Limits of one job's own run, each holding only where it is tighter than the setting's: model calls, tokens sent, tokens written, tokens together as the day's job tokens are counted, seconds, and the tokens at which the job is held and the owner asked whether to go on.

```ts
export interface JobLimits {
  calls?: number;
  tokensIn?: number;
  tokensOut?: number;
  tokens?: number;
  time?: number;
  askAt?: number;
}
```

### `JobLimitsAsk`

Limits a start or a carry-on gives one job, each a whole number above 0: model calls, tokens sent, tokens written, tokens together as the day's job tokens are counted, seconds, and the tokens at which it is held and he is asked whether to go on.

```ts
export interface JobLimitsAsk {
  calls?: number;
  tokensIn?: number;
  tokensOut?: number;
  tokens?: number;
  time?: number;
  askAt?: number;
}
```

### `JobLimitShown`

A limit in force for jobs: its setting's key, its value (null: none), and the use it is held against: the jobs running now for the jobs at once, the jobs started over the window for the jobs in a day (with the window and the limit as the harness counts them), else the tokens used over the last 24 hours; null where it counts no use.

```ts
export interface JobLimitShown {
  key: string;
  value: JsonValue;
  used: number | null;
  /** For the jobs in a day: the window the count is over, in milliseconds back from now. */
  window?: number;
}
```

### `JobRefusal`

Why a job was not started or a control did not apply: jobs switched off; the day's count or tokens reached; a limit that is no whole number above 0; no such agent or no model for it; no such job; a job not in a state the control applies to, or not stopped at one of its own limits; his job-start hook, with its reason; a tag check of none of his connections, or whose part is missing or not as it needs; a point the job's work does not hold; or a lead whose start is larger than its model's window less the room kept for the answer, with both sizes in tokens.

```ts
export type JobRefusal = { refused: "off" } | { refused: "day-count"; max: number; value: number; connection?: string } | { refused: "day-tokens"; max: number; value: number } | { refused: "limit"; limit: "calls" | "tokensIn" | "tokensOut" | "tokens" | "time" | "askAt"; value: number } | { refused: "agent"; agent: string } | { refused: "no-job"; id: string } | { refused: "state"; id: string; state: JobState; applies: JobState[] } | { refused: "not-at-limit"; id: string } | { refused: "hook"; hook: string; reason: string } | { refused: "connection"; connection: string } | { refused: "part"; part: "tag-check" | "reply-contract" } | { refused: "point"; id: string; call: number } | { refused: "too-large"; agent: string; start: number; room: number };
```

### `JobReply`

A job as it stands after the call.

```ts
export interface JobReply {
  job: JobView;
}
```

### `JobResumable`

A job's points to go back to, and whether its work is whole.

```ts
export interface JobResumable {
  points: ResumePoint[];
  whole: boolean;
}
```

### `JobRow`

A job as a list shows it: its id, its agent, the first line of what it was asked (cut at the characters the Jobs list shows), where it stands, its scope (its chat and the turn that started it), who started it, when it started and ended, what it spent, the limit it ended at, who ended it, the attachments its start named and the limits of its own its start gave. The whole job is read by its id.

```ts
export interface JobRow {
  id: string;
  agent: string;
  brief: string;
  state: JobState;
  scope: RunScope;
  startedBy: AgentRef | "user";
  started: number;
  ended?: number;
  usage: Usage;
  limit?: LimitHit;
  stoppedBy?: JobStopper;
  attach?: string[];
  limits?: JobLimits;
}
```

### `JobShownReply`

One job: its record, its run's trace as the live view shows a turn's, what its run spent by agent (null before it spent anything or after the record was let go), how full each of its agents' windows is while it runs, and live wait/retry/task state from the harness's watches.

```ts
export interface JobShownReply {
  job: JobView;
  trace: TraceRecord[];
  usage: RunUsage | null;
  windows: { agent: AgentRef; gauge: WindowGauge }[];
  waiting?: RunWait;
  waits?: WaitView[];
  live?: LiveWatchSummary;
  tasks?: TaskGraphNodeSummary[];
}
```

### `JobStartAsk`

A job he starts: the agent definition it runs as, what it is to do, what it is given by name, and limits of its own.

```ts
export interface JobStartAsk {
  definition: string;
  brief: string;
  /** What it is given by name, as an agent's attachments are named. */
  given?: string[];
  /** The purpose it is started for, one its definition names under `purposes:`: its agent is handed that list in place of what the definition gives every start. One the definition does not have hands it what every start is given. */
  for?: string;
  /** Names of what it would be handed that this start leaves out. */
  leave?: string[];
  /** Limits of its own: each holds in place of the setting's for this job. */
  limits?: JobLimitsAsk;
}
```

### `JobState`

Where a job stands.

```ts
export type JobState = "queued" | "held" | "running" | "asking" | "done" | "failed" | "cancelled" | "off-path" | "interrupted";
```

### `JobStopper`

Who ended a job before its agent was done: an agent, by its job_cancel, with the run it worked in; the owner, by his own press; or RPH itself, and why: a limit reached, the turn that started it left the path, RPE stopping, or a restart that found it cut off.

```ts
export type JobStopper = { by: "agent"; agent: AgentRef; run: string } | { by: "user" } | { by: "engine"; reason: "limit" | "off-path" | "stopping" | "restart" };
```

### `JobSwitchesReply`

His two switches over all his jobs (switched off: none starts; held: those running wait at their next call and none starts), and the limits in force for jobs with the day's use.

```ts
export interface JobSwitchesReply {
  off: boolean;
  held: boolean;
  limits: JobLimitShown[];
}
```

### `JobToldReply`

What a job he started was told as it went.

```ts
export interface JobToldReply {
  job: string;
  told: TurnTold;
}
```

### `JobUse`

A job a turn's runs started and what it used: its row as a list of jobs shows it, with what it spent as RPH counts it (null where RPE no longer keeps its record), what the rows of its calls add up to, and its agents with their calls.

```ts
export interface JobUse {
  id: string;
  job: JobRow | null;
  spent: CallsSpent;
  agents: AgentUse[];
}
```

### `JobView`

A job: its agent, what it was asked, where it stands, its scope, who started it, when, what it spent, its report, the limit it ended at, who ended it, what its start named and gave, the character its agent plays, what it was not given, what it wrote, the job it repeats, where it asks, and what the owner gave it beyond its limits.

```ts
export interface JobView {
  id: string;
  agent: string;
  brief: string;
  state: JobState;
  target?: { job: string; generation: string; rev: string; run: string | null };
  scope: RunScope;
  startedBy: AgentRef | "user";
  /** The session it was started in. */
  startedIn?: string;
  started: number;
  ended?: number;
  usage: Usage;
  /** What its limits had counted when it was last kept. */
  counted?: Usage;
  report?: string;
  limit?: LimitHit;
  /** For a job ended before its agent was done (cancelled, at a limit, off the path, interrupted): who ended it. */
  stoppedBy?: JobStopper;
  /** The attachments its start named, by name. */
  attach?: string[];
  /** The purpose its start named, which chose what its definition handed it. */
  for?: string;
  /** The names of its definition's list for that purpose that its start left out. */
  leave?: string[];
  /** The character its agent plays, as its start named it. */
  plays?: string;
  /** The standing session its agent ran as, where its definition stands: the job's run is that session's stretch. */
  key?: string;
  /** True where this job is work owed, tied to its turn. */
  owed?: true;
  /** The limits of its own its start gave. */
  limits?: JobLimits;
  /** The names in attach nobody could find. */
  missing?: string[];
  /** Each write it made, its sub-agents' included, in order. */
  wrote?: JobWrite[];
  /** For a job the owner started again: the job it repeats. */
  repeats?: string;
  /** For a job that asks: the ask point it reached, and the tokens it had spent when it did. */
  asks?: { at: number; tokens: number; target?: { job: string; generation: string; rev: string; run: string; question: string; questionRev: string } };
  /** What the owner gave it beyond its limits by carrying it on, added up over every time he did. */
  more?: JobLimits;
  /** For a tag check: the connection it measures, by id. */
  check?: { connection: string };
  /** What its start said becomes of it after a restart that cuts it off: never taken up again, listed as interrupted. */
  afterRestart?: "interrupted";
  /** For a job a restart cut off that could not be gone on with because its session's database could not be opened: why. */
  unkept?: SeatUnkept;
}
```

### `JobWrite`

A write a job made: the tool, the lane it writes to where it names one, and the first line of the tool's own answer.

```ts
export interface JobWrite {
  tool: string;
  lane?: string;
  line: string;
}
```

### `JoinedAnswer`

What a route that takes a turn's id answers, with status 409, for a turn that was joined to another: the turn asked for and the turn it joined, which is the one to ask for.

```ts
export interface JoinedAnswer {
  joined: { turn: TurnId; joined: TurnId };
}
```

### `Journal`

The player's journal: each quest he may see, at the chat's newest turn or as it stood at one of its turns. A quest set to show him nothing is absent: no row, no count.

```ts
export interface Journal {
  chat: string;
  /** The turn read at; null: the chat's newest. */
  turn: TurnId | null;
  /** How many of the quests he may see are open. */
  open: number;
  quests: JournalQuestRow[];
}
```

### `JournalQuestRow`

A quest the player may see, as his journal shows it: whole, with what it is and its stakes, or only its name and the stages the Author showed him.

```ts
export interface JournalQuestRow {
  id: string;
  kind: "quest" | "secret" | "puzzle" | "agenda";
  name: string;
  /** The world defines the quest: its labels and conditions are as the world wrote them. */
  world: boolean;
  /** What it is. */
  objective: string | null;
  /** Why it matters. */
  why: string | null;
  stakes: string | null;
  rewards: string | null;
  stages: QuestStageRow[];
  /** Who it involves, as tree refs. */
  who: string[];
  /** Where it takes place, as tree refs. */
  where: string[];
  /** What it involves, as tree refs. */
  things: string[];
  /** How it closed; null while it is open. A quest of the world's standing on an end stage the story never closed is closed as that stage ended it. */
  closed: QuestClosedRow | null;
  /** The player sees the whole quest; false: only its name and the stages named. */
  whole: boolean;
  /** The thread of the story it belongs to, for a quest seen whole; never given for one seen by stages. */
  thread: string | null;
}
```

### `KeptCount`

A thing RPE or its harness keeps in memory: its name, how many, and the characters of text they hold where that is counted.

```ts
export interface KeptCount {
  name: string;
  count: number;
  chars: number | null;
}
```

### `KeptFor`

How long a kind is kept: for good, until the chat is deleted or he prunes it, as long as its chat with no prune of its own (`chat-only`: it goes only with what is left of a deleted chat), or by a setting, which gives its key and what it is now (null: none, all kept; for a switch, on or off).

```ts
export type KeptFor = { by: "never" } | { by: "chat" } | { by: "chat-only" } | { by: "setting"; setting: string; value: number | boolean | null };
```

### `KeyAsk`

A new key of a kind, shown once; with `key`, the text of a key the caller made, which Lumiverse had to hold before RPE did.

```ts
export interface KeyAsk {
  /** Which key. */
  kind: "provider" | "web";
  /** The key's own text, in the form its kind's keys have. */
  key?: string;
}
```

### `KeyMade`

A key as it was made: shown this once, and kept only as its hash.

```ts
export interface KeyMade {
  /** Which key. */
  kind: "provider" | "web";
  /** The key itself. */
  key: string;
  /** When it was made, epoch milliseconds. */
  made: number;
  /** When it runs out, epoch milliseconds; null: it has no end. */
  ends: number | null;
}
```

### `KnowledgeItems`

What the character knows: its entries, bounded as the entries are, then the statements an earlier build holds that are not entries yet (`carried`), each listed after them.

```ts
export interface KnowledgeItems {
  items: EntryRow[];
  /** How many the record holds in all. */
  total: number;
  /** How many older ones are left out before what is given. */
  before: number;
  /** How many newer ones are left out after it. */
  after: number;
  /** The statements carried from an earlier build that have no entry yet, in the order of their facts. */
  carried: CarriedKnowledgeRow[];
}
```

### `LaneShown`

What a lane of a turn did: how many of its changes took effect, and the lines a person reads of them (the engine's worded as his character knows them; the story's, each beat the turn wrote).

```ts
export interface LaneShown {
  lane: "story" | "engine";
  count: number;
  lines: string[];
}
```

### `LayerLevel`

A level of the agents' tree: what ships, the user's own, a character's, a chat's.

```ts
export type LayerLevel = "shipped" | "global" | "character" | "chat";
```

### `LeaveBuildFurtherReply`

Result of pressing Leave it on a place in 'Could be built further': the place is dismissed from the list.

```ts
export interface LeaveBuildFurtherReply {
  left: boolean;
  place: { ref: string; id: string; name: string };
}
```

### `LedgerBeat`

One beat (or `end`) of a turn's outline, read from the window `turn.outlineWindow` names: its part name, first line as written, beat mark, weighty flag, people keys only, lock/version, hour and spot.

```ts
export interface LedgerBeat {
  part: string;
  order: number;
  firstLine: string;
  mode: BeatMode | null;
  weighty: boolean;
  people: string[];
  locked: boolean;
  version: number;
  hour: string | null;
  spot: string | null;
}
```

### `LedgerFault`

One engine fault line recorded via `friction` (`4.01-means.md` §4.11, task 4.70 (c)).

```ts
export interface LedgerFault {
  id?: string;
  surface: string;
  needed: string;
  instead?: string;
  doneInPlace: string;
  by: string;
  at?: number;
}
```

### `LedgerHour`

A beat's hour read from `turn.hoursWindow` or recorded on the ledger.

```ts
export interface LedgerHour {
  beat: string;
  hour: string;
  window: string | null;
}
```

### `LedgerImprovised`

One improvised change recorded during a turn, with who made it, what stood near, its box, its kind, and its review status (4.67).

```ts
export interface LedgerImprovised {
  id: number;
  op: string;
  lane: string;
  what: string;
  who: string;
  near: string | null;
  box: string | null;
  kind?: "detail" | "things" | "past" | "lore" | "commitments" | "facts" | null;
  status?: "open" | "accepted" | "mended" | "struck";
}
```

### `LedgerLandedOtherwise`

What a person was told had landed otherwise than they played it (seam for 4.72).

```ts
export interface LedgerLandedOtherwise {
  who: string;
  characterId?: string;
  what: string;
}
```

### `LedgerMessage`

The message that opened a turn and how the host sent it.

```ts
export interface LedgerMessage {
  /** The player's message text; null where none was present. */
  text: string | null;
  /** The host's message id once tied; null before. */
  id: string | null;
  kind: TurnRunKind;
  /** Whether the host asked for the reply whole rather than streamed. */
  whole: boolean;
  /** Who sent the message (name or id), as the host tagged it. */
  speaker: string | null;
  /** The host message id targeted by a swipe, regenerate, or continue. */
  target: string | null;
  /** The swipe index targeted, where the host named one. */
  swipe: number | null;
  /** The workflow or depth choice asked alongside the message, if any. */
  workflow: string | null;
  /** Feedback typed in the host's regenerate dialog, where separated. */
  feedback: string | null;
  /** When the request reached RPE, in milliseconds since 1970. */
  received: number;
}
```

### `LedgerNameEntry`

Pre-resolved display name and optional Cast sheet link for a session or agent key appearing on the ledger.

```ts
export interface LedgerNameEntry {
  displayName: string;
  characterId?: string;
  isUnderstudy?: boolean;
}
```

### `LedgerObjection`

A person's objection to what was settled for them (`cast.objections`, task 4.73 (d)).

```ts
export interface LedgerObjection {
  id?: string;
  who: string;
  characterId?: string;
  words: string;
  status?: "open" | "kept" | "revised";
  mode?: "kept" | "ask" | "revise";
}
```

### `LedgerOutline`

The turn's outline read from the shared window `turn.outlineWindow` names.

```ts
export interface LedgerOutline {
  window: string;
  present: boolean;
  locked: boolean;
  beats: LedgerBeat[];
}
```

### `LedgerOverwrittenLater`

A write that replaced a value a later turn had set (seam for 4.72).

```ts
export interface LedgerOverwrittenLater {
  who: string;
  turn: string;
  what: string;
}
```

### `LedgerOwedClosure`

The piece that closed an owed item, with the turn that piece belongs to.

```ts
export interface LedgerOwedClosure {
  piece: string;
  run: string;
  agent: string;
  turn: string;
  at: number;
}
```

### `LedgerOwedItem`

One item owed after a reply goes out, resolved against the chat's current path: an item closed by a turn that later leaves the path becomes open again.

```ts
export interface LedgerOwedItem {
  item: string;
  lane: string;
  person: string | null;
  status: "open" | "begun" | "closed";
  closedBy: LedgerOwedClosure | null;
}
```

### `LedgerPiece`

One piece of work tagged with a turn: whose, woken by whom, state, who waits on it, deduplicated calls/tokens/spend/estimates, and time. Never carries trace records.

```ts
export interface LedgerPiece {
  id: string;
  run: string;
  agent: string;
  definition: string;
  key: string | null;
  plays: string | null;
  operation: AgentOperation | null;
  purpose: string | null;
  job: string | null;
  owed: boolean;
  wokenBy: string | null;
  window: string | null;
  state: LedgerPieceState;
  waitingOn: string[];
  waitedOnBy: string[];
  usage: Usage;
  cutShort: number;
  started: number;
  ended: number | null;
  ms: number;
  error: string | null;
}
```

### `LedgerPieceState`

Where a piece of work tagged with a turn stands.

```ts
export type LedgerPieceState = "working" | "waiting" | "done" | "failed" | "stopped";
```

### `LedgerPromise`

A Promise made by a turn, read directly from the store record and held nowhere in the ledger.

```ts
export interface LedgerPromise {
  ref: string;
  name: string;
  kind: string;
  settled: string | null;
  owed: string[];
  delivered: boolean;
  at?: number;
  begun?: boolean;
  waitingConfirm?: boolean;
  error?: string;
}
```

### `LedgerReplyPart`

One part of a turn's reply: who wrote it, which beats it tells, when it went out, its length, the words its writer ended with, and what was played for the user's character.

```ts
export interface LedgerReplyPart {
  part: string;
  order: number;
  by: AgentRef | null;
  beats: string[];
  releasedAt: number | null;
  length: number;
  writerWords: string | null;
  playedForUser: string | null;
}
```

### `LedgerSaidToPerson`

One line said by a lane to a person during a turn.

```ts
export interface LedgerSaidToPerson {
  personKey: string;
  personName: string;
  characterId?: string;
  fromKey: string;
  fromName: string;
  text: string;
  at: number;
}
```

### `LedgerSpeech`

Words said between sessions (or into a shared window) during a turn.

```ts
export interface LedgerSpeech {
  from: string;
  to: string;
  window: boolean;
  text: string;
  wait: boolean;
  wake: boolean;
  at: number;
  run: string;
}
```

### `LedgerSpot`

A beat's or table's spot recorded on the ledger.

```ts
export interface LedgerSpot {
  kind: "beat" | "table";
  key: string;
  spot: string;
  beat: string | null;
}
```

### `LedgerTrial`

One named trial opened during a turn, with its owner, status (open, kept, or dropped), starting hour, purpose, whether it belongs to a table, and what it drew.

```ts
export interface LedgerTrial {
  name: string;
  who: string;
  status: "open" | "kept" | "dropped";
  at: string | null;
  for: string | null;
  table: boolean;
  draws: LedgerTrialDraw[];
}
```

### `LedgerTrialDraw`

One draw or chance outcome recorded inside a turn's trial, kept on the ledger whether the trial was kept or dropped.

```ts
export interface LedgerTrialDraw {
  op: string;
  what: string;
  result: string;
  at?: string;
}
```

### `LedgerTurnState`

A turn's lifecycle state on its ledger: open until its reply is released, replied while anything is owed, settled when nothing is owed.

```ts
export type LedgerTurnState = "open" | "replied" | "settled";
```

### `LetGoReply`

Whether the turn was kept to go on with and is let go now: an attempt that saved nothing is dropped with its changes, and one whose reply went out in part keeps that reply.

```ts
export interface LetGoReply {
  let: boolean;
}
```

### `LevelFact`

A plain statement recorded about a level, with how exact and how sure it is and where it came from; never merged into the level's values.

```ts
export interface LevelFact {
  id: string;
  about: string;
  key: string;
  value: string;
  precision: FactPrecision | null;
  standing: FactStanding | null;
  source: FactSource | null;
  by: string | null;
  turn: TurnId;
  n: number;
  replacedBy?: string;
  replacedAt?: number;
}
```

### `LevelKind`

What a level of the world's tree is: the world, a place, an entity, or one of the two levels the tree adds (the groups, and what is elsewhere).

```ts
export type LevelKind = "world" | "place" | "entity" | "groups" | "elsewhere";
```

### `LevelMark`

The change that last wrote a value: its turn, by id and by its number on the chat's path, and how exact, how sure and from where.

```ts
export interface LevelMark {
  turn: TurnId;
  n: number;
  precision: FactPrecision | null;
  standing: FactStanding | null;
  source: FactSource | null;
}
```

### `LevelNode`

A level of the world's tree as the world route shows it.

```ts
export interface LevelNode {
  ref: string;
  kind: LevelKind;
  /** Its name in the data; null for the groups and for what is elsewhere. */
  name: string | null;
  /** An entity's kind, by its label; null for any other level. */
  what: string | null;
  reflection: LevelReflection;
  values: LevelValue[];
  facts: LevelFact[];
  children: string[];
  parent: string | null;
  promise?: { for: string | null; settled: string[]; owed: string[]; turn: TurnId; n: number };
  /** Where an entity is gone to another reality the chat holds, having travelled there from the one the tree is of: that reality's name. Left out where it is not away. */
  away?: string;
}
```

### `LevelReflection`

What is beneath a level, made from recorded values.

```ts
export interface LevelReflection {
  people: number;
  things: number;
  places: number;
  groups: number;
  records: number;
  notable: string[];
  open: number;
  /** What falls due beneath it in the time ahead: how many (null: more than one, uncounted), the minutes until the soonest, and its kind; null when nothing does, or the reading passed no due source. */
  due: { n: number | null; after: number; kind: string } | null;
  /** The number of the last turn that changed something there. */
  changed: number | null;
  /** An agent's own line on the level. */
  note: string | null;
}
```

### `LevelValue`

One value of a level: its key, its value as text (null: none), where it comes from when it is not the level's own (a game system that keeps it, or the level above that sets it), and the change that last wrote it.

```ts
export interface LevelValue {
  key: string;
  value: string | null;
  from?: { system?: string; ref?: string; name?: string };
  mark?: LevelMark;
}
```

### `LimitHit`

A limit reached: which, over what, the limit and the count; whose, for a limit per agent; which connection, for a day's count of its jobs or its throttle; and, where the limit was not passed but too little was left under it for an answer, the least room an answer is given.

```ts
export interface LimitHit {
  limit: "calls" | "tokensIn" | "tokensOut" | "tokens" | "time" | "depth" | "agents" | "jobs" | "callTokensIn" | "callTokensOut" | "callTime" | "toolRounds" | "repeats" | "tokensPerMinute";
  per: "turn" | "agent" | "job" | "day" | "connection";
  max: number;
  value: number;
  agent?: AgentRef;
  connection?: string;
  /** Set where what was left under the limit, max less value (value counting the next call's prompt, for tokens), was under the least room an answer is given (limits.minAnswerTokens), so the next call was not made: that least room, in tokens. */
  floor?: number;
}
```

### `LiveAsk`

What a page sends on the live socket: to follow a chat's events from its next one, or to stop; in `chat`, a chat's id, or ~jobs for the user's jobs, ~user for his own events, or ~to: and an address RPE gave the caller.

```ts
export interface LiveAsk {
  op: "follow" | "unfollow";
  chat: string;
}
```

### `LiveBatch`

A chat's events in order, and the numbers of those the hub dropped before them for a page that fell behind: an events message without its type, as the relay hands it on.

```ts
export interface LiveBatch {
  chat: string;
  events: LiveEvent[];
  missed?: LiveMissed;
}
```

### `LiveEvent`

One event as the live socket sends it: of a chat (or of ~jobs, ~user, or an address), numbered from 1 for each, of one of the kinds the socket carries, with that kind's data; an event of a kind declared with a key carries it.

```ts
export type LiveEvent = { chat: string; seq: number; kind: "trace"; at: number; data: TraceRecord } | { chat: string; seq: number; kind: "delta"; at: number; data: TraceDelta } | { chat: string; seq: number; kind: "reply"; at: number; data: ReplyPiece } | { chat: string; seq: number; kind: "released"; at: number; data: ReplyReleased } | { chat: string; seq: number; kind: "state"; key: "state"; at: number; data: Record<string, never> } | { chat: string; seq: number; kind: "handler_failed"; at: number; data: { op: string; error: string; turn: string; change: number | null } } | { chat: string; seq: number; kind: "requests"; at: number; data: { waiting: number } } | { chat: string; seq: number; kind: "folder"; at: number; data: { turn: string; path: string } } | { chat: string; seq: number; kind: "job"; at: number; data: { job: JobRow } } | { chat: string; seq: number; kind: "empty_reply"; at: number; data: { turn: string; message: string; off: boolean } } | { chat: string; seq: number; kind: "turn_halted"; at: number; data: { turn: string; message: string | null; cause: "failed" | "stopped" | "limit" | "restart" } | { turn: string; gone: true } } | { chat: string; seq: number; kind: "talk"; at: number; data: { talk: string; say: "progress" | "thinking" | "content" | "finish" | "error"; text?: string; agent?: string; error?: JsonValue } } | { chat: string; seq: number; kind: "whole_files"; at: number; data: { waiting: boolean } } | { chat: string; seq: number; kind: "history_hide"; at: number; data: { state: "done" | "failed"; words?: string; hidden?: number; shown?: number } } | { chat: string; seq: number; kind: "world"; at: number; data: WorldChanged } | { chat: string; seq: number; kind: "build_job"; at: number; data: BuildJobChanged } | { chat: string; seq: number; kind: "extension"; at: number; data: ExtensionStatusReply };
```

### `LiveMessage`

What the live socket sends a page: that following a chat (or a name) began, with the number of its last event then; its events in order, with the numbers of those the hub dropped before them for a page that fell behind; or why it did not take what the page sent.

```ts
export type LiveMessage = { type: "following"; chat: string; seq: number } | { type: "events"; chat: string; events: LiveEvent[]; missed?: LiveMissed } | { type: "refused"; message: string };
```

### `LiveMissed`

Inclusive bounds of possible loss. Refresh the named stream or the whole follow when no stream is named.

```ts
export interface LiveMissed {
  from: number;
  to: number;
  run?: string;
  agent?: string;
  talk?: string;
  generation?: string;
}
```

### `LiveRunsReply`

Runs currently live or waiting (including `RunView.waiting` on carry/held), recorded waits across restarts, and current `watchLive` / `watchTaskGraph` summaries.

```ts
export interface LiveRunsReply {
  runs: RunView[];
  waits: WaitView[];
  live: LiveWatchSummary[];
  tasks: TaskGraphNodeSummary[];
}
```

### `LiveSessions`

The chat's standing sessions, in the order the harness lists them.

```ts
export interface LiveSessions {
  sessions: StandingShown[];
}
```

### `LiveTell`

His words to a standing session or into a shared window: to as an agent's say writes it (@ and a session's key, or a window's name); wake false leaves them waiting without waking it (into a window, true wakes its members); urgent puts them before a session at work at its next request.

```ts
export interface LiveTell {
  to: string;
  words: string;
  press?: SteerPress;
  wake?: boolean;
  urgent?: boolean;
}
```

### `LiveTold`

What became of his words: at-work, heard at the session's next request; inbox, taken at its next stretch; woken, a stretch began for them; window, said into the window; null where to names no standing session and no window.

```ts
export interface LiveTold {
  receipt?: CommandReceipt;
  became: "at-work" | "inbox" | "woken" | "window" | null;
}
```

### `LiveWatchSummary`

Compact snapshot of a conversation's `pi.live` document from `harness.watches.watchLive`, including retry backoff, waiting/active tool slots, and newest run failure.

```ts
export interface LiveWatchSummary {
  run: string;
  retry?: { attempt: number; at: number; error: string };
  tools: ({ callId: string; name: string; status: "pending" | "running" | "sleeping" | "waiting" | "done" })[];
  failure?: { taskId: number; reason: string; detail?: string };
}
```

### `LocatedSlices`

Where RPH found each slice of the preset's map in a turn's prompt: each slice's marker, kind, places and length; the text that belongs to no slice; the notices of what changed since the turn before; and how much of the prompt's front stayed the same.

```ts
export interface LocatedSlices {
  preset: { id: string; name?: string; revision?: string } | null;
  slices: { marker: string; kind: SliceKind; at: { message: number; start: number; end: number }[]; length: number; hash: string }[];
  unclaimed: { message: number; start: number; end: number }[];
  notices: PromptNotice[];
  /** The length of the prompt's front that was the same as the turn before, and the marker of the slice that broke it; no marker when the whole prompt held. */
  front: { length: number; brokenBy?: string };
}
```

### `LoreActivation`

How Lumiverse activated an entry: always on, by one of its keys, by meaning, or still in force from an earlier turn.

```ts
export type LoreActivation = "constant" | "keyword" | "vector" | "sticky";
```

### `LoreApproved`

A proposal as it now stands, and the write its approval made.

```ts
export interface LoreApproved {
  /** The proposal, approved. */
  proposal: LoreProposal;
  /** The one write the approval made. */
  write: LoreWrite;
}
```

### `LoreBooks`

The user's books as his choice of the books the lore reads lists them.

```ts
export interface LoreBooks {
  /** Every book of his, the engine's own left out. */
  books: ({ id: string; name: string; attached: boolean; character: boolean; added: number | null })[];
}
```

### `LoreEntryFields`

An entry's fields RPE writes: its text, its title and its keys.

```ts
export interface LoreEntryFields {
  /** The entry's text. */
  content: string;
  /** Its title. */
  comment: string;
  /** Its keys. */
  keys: string[];
}
```

### `LoreIndexJob`

The indexing job the owner started.

```ts
export interface LoreIndexJob {
  /** Its id in the jobs. */
  job: string;
  /** Its state as RPH keeps it. */
  state: string;
}
```

### `LoreIndexRow`

An entry of a chat's lore with what the database holds of it and what the index says of it: the user's own lines where he wrote them, else the latest indexing run's, an earlier revision's marked stale.

```ts
export interface LoreIndexRow {
  /** The id the lore map gives the entry: `e-` or `w-` and its number. */
  id: string;
  /** Its title. */
  title: string;
  /** Its book's name, or its world's. */
  source: string;
  /** Its book's id in Lumiverse; null for a world entry. */
  book: string | null;
  /** The keys that activate it. */
  keys: string[];
  /** Characters in its text. */
  size: number;
  /** How it comes into the prompt by itself; none for one that never does. */
  activation: ("constant" | "keyword" | "vector")[];
  /** Its revision: Lumiverse's for a book entry, a hash of its words for a world entry. */
  revision: string;
  /** What kind of thing it is, where a run or the user has said. */
  kind: string | null;
  /** One line saying what it is, where a run or the user has said. */
  line: string | null;
  /** What it defines. */
  defines: { what: string; aspect: string }[];
  /** Related entries, by id. */
  related: string[];
  /** The fields beside those that the indexer's file asks an index line to hold, by name. */
  fields: { [key: string]: string | string[] };
  /** Whether a run has written lines for the entry as it stands now. */
  indexed: boolean;
  /** Whether the lines shown were written for an earlier revision of it. */
  stale: boolean;
  /** Which of the lines are the user's own. */
  edited: ("kind" | "line" | "defines" | "related")[];
  /** What the entry is bound to: each binding in force, the owner's over an indexing run's, and the world's own pins of it, each to a record by its id. */
  links: ({ record: string; linked: boolean; aspect: string; by: "run" | "casting" | "bootstrap" | "owner" | "pin" })[];
}
```

### `LoreIndexStatus`

Where a chat's lore indexing stands, and what it runs on: how many entries the chat's lore holds, how many no run has indexed as they stand now, and the model the indexer's definition runs on.

```ts
export interface LoreIndexStatus {
  /** Entries in the chat's lore. */
  entries: number;
  /** Entries no run has written lines for as they stand now: those never indexed, and those indexed at an earlier revision. */
  unindexed: number;
  /** Of those, the entries a run indexed at an earlier revision and that have changed since: their lines still show, marked as out of date, until a run redoes them. */
  stale: number;
  /** The kinds the chat's entries are given now, each once: the page offers them as choices beside the shipped indexer's own. */
  kinds: string[];
  /** The definition indexing runs as. */
  agent: string;
  /** The connection the definition runs on: the one it names, else his default; null where none is there. */
  connection: { id: string; name: string } | null;
  /** That connection's model; null where none resolves. */
  model: string | null;
}
```

### `LoreOverlays`

The overlays on a chat's path: the Author's notes that the story has moved past part of an entry, each tied to the turn that wrote it.

```ts
export interface LoreOverlays {
  /** In the path's order, and within a turn in the order they were written. */
  overlays: ({ id: number; entry: string; title: string | null; note: string; turn: number; turnId: string; by: string | null; agent: string | null })[];
}
```

### `LoreProjectionRefreshed`

What applying the setting did: the book as it now stands and whether it was rewritten, or, with the setting off, the book that was taken away.

```ts
export interface LoreProjectionRefreshed {
  /** Whether the chat's setting has it on. */
  on: boolean;
  /** Lumiverse's id of the chat's book after the press; null where there is none. */
  book: string | null;
  /** Whether the book was rewritten (false where it already held what the path says). */
  written: boolean;
  /** The book taken away because the setting is off; null where none was. */
  removed: string | null;
}
```

### `LoreProjectionState`

Whether a chat has the projection book on, and the book RPE made for it where it has.

```ts
export interface LoreProjectionState {
  /** Whether the chat's setting `lore.projection` has it on. */
  on: boolean;
  /** Lumiverse's id of the chat's book; null where none is made. */
  book: string | null;
}
```

### `LoreProposal`

What an agent drafted for his lore: a new entry (the book, title and keys it drafted) or an edit to an entry of his books or his world (the passage as it stands and what would replace it), the turn it came from, and where it stands.

```ts
export interface LoreProposal {
  /** Its number. */
  id: number;
  /** The chat it was drafted in. */
  chat: string;
  /** The turn it was drafted in; null for one of no turn. */
  turn: string | null;
  /** The definition of the agent that drafted it. */
  agent: string;
  /** The entry it edits, by the id the agent named it; null for a new entry. */
  target: string | null;
  /** The text proposed: a new entry's, or what replaces the passage (the whole entry's text where no passage is named). */
  text: string;
  /** For an edit: the passage as it stands, which `text` replaces. */
  was: string | null;
  /** For a new entry: the book the agent drafted it for. */
  book: string | null;
  /** For a new entry: the title the agent drafted. */
  title: string | null;
  /** For a new entry: the keys the agent drafted. */
  keys: string[] | null;
  /** For an entry of his world: the world's id. */
  world: string | null;
  /** Why the agent drafted it. */
  reason: string;
  /** Where it stands: open, approved, rejected, or refused because the entry changed meanwhile. */
  status: "open" | "approved" | "rejected" | "refused";
  /** For a refused one: why. The entry changed after the draft, is gone, or a draft of his own of the world stands uncommitted. */
  refused: "changed" | "missing" | "draft" | null;
  /** When it was drafted, in milliseconds since 1970. */
  created: number;
  /** When it was decided; null while open. */
  decided: number | null;
  /** The write an approval made. */
  write: number | null;
}
```

### `LorePutBack`

The write that put an entry back, and the write it undid as it now stands.

```ts
export interface LorePutBack {
  /** The put-back. */
  write: LoreWrite;
  /** The write it undid, now marked put back. */
  of: LoreWrite;
}
```

### `LoreRejected`

A proposal as it now stands.

```ts
export interface LoreRejected {
  /** The proposal. */
  proposal: LoreProposal;
}
```

### `LoreWrite`

A write RPE made to his lore, with the entry before and after, so it can be put back.

```ts
export interface LoreWrite {
  /** Its number. */
  id: number;
  /** The proposal it settled; null for a write of his own through Build. */
  proposal: number | null;
  /** An edit of an entry, a new entry, or a put-back of an earlier write. */
  kind: "edit" | "create" | "put_back";
  /** Lumiverse's id of the entry, or for an entry of his world its key there. */
  entry: string;
  /** Its book's id in Lumiverse; empty for an entry of his world. */
  book: string;
  /** For an entry of his world: the world's id. */
  world: string | null;
  /** The entry's fields before the write; null where there was no entry. */
  before: LoreEntryFields | null;
  /** The entry's fields after the write; null where it left none. */
  after: LoreEntryFields | null;
  /** For a put-back: the write it undid. */
  of: number | null;
  /** The write that put this one back, once one has. */
  putBack: number | null;
  /** When it was made, in milliseconds since 1970. */
  at: number;
}
```

### `LumiverseSave`

What the command line keeps of RPE's Lumiverse: its sign-in in the secrets file (null forgets it), and values of the config's `lumiverse` block.

```ts
export interface LumiverseSave {
  /** The sign-in to keep; null forgets the one kept; left out, it is not touched. */
  signIn?: { username: string; user: string; token: string; savedAt: number } | null;
  /** Values of the config's `lumiverse` block (url, user, database, connections, models); null takes one out. */
  set?: { [key: string]: string | string[] | null };
  /** Where RPE listens, as the swap takes it from today's runtime. */
  listens?: { address: string; port: number };
}
```

### `MapGridReply`

One grid in full, as the chat plays it: both layers as data. What is drawn (its rows of symbols with the squares the chat changed laid over, its legend, where it comes from), what moves (everyone and everything on a square, those at the place with none and where they are kept, each door's state), the squares and symbols the chat changed, and the scale and time step.

```ts
export interface MapGridReply {
  place: string;
  name: string;
  grid: string;
  map: string | null;
  from: "world" | "laid" | "changed";
  width: number;
  height: number;
  scale: JsonValue;
  rows: string[];
  legend: { [key: string]: JsonValue };
  doors: ({ square: number[]; state: "open" | "closed" | "locked" })[];
  pieces: MapPieceShown[];
  unplaced: { id: string; name: string; kind: string; zone?: string; words?: string }[];
  edits: { squares: number; legend: string[] };
}
```

### `MapKept`

What keeping a chat's map in the world came to: what was copied into the world's draft, what was left (the id and why), and the draft's version after it, with whether anything was written.

```ts
export interface MapKept {
  kept: { maps: string[]; places: string[]; paths: string[]; settings: boolean };
  skipped: ({ id: string; code: "not_changed" | "in_draft_already" | "no_map" })[];
  draft: { version: number; written: boolean };
}
```

### `MapListed`

A grid of a chat as the Places page lists it: the place it is the grid of and its name, the grid's id, the map that draws it (none for a grid authored without one), where it comes from (the world's own, laid in play, or the world's own changed in play), its size in squares and how wide a square is.

```ts
export interface MapListed {
  place: string;
  name: string;
  grid: string;
  map: string | null;
  from: "world" | "laid" | "changed";
  width: number;
  height: number;
  feet: number;
  unit: "feet" | "metres";
}
```

### `MapPieceShown`

Someone or something on a grid: its id, name and kind, its square (the top left of its footprint), its footprint when it covers more than one square, what it blocks, what it lies on or in, and its life state when it is not alive.

```ts
export interface MapPieceShown {
  id: string;
  name: string;
  kind: string;
  square: number[];
  size?: number[];
  blocks?: { way?: boolean; view?: boolean };
  on?: string;
  within?: boolean;
  state?: string;
}
```

### `MapsReply`

The grids of a chat, by place.

```ts
export interface MapsReply {
  maps: MapListed[];
}
```

### `MapWrote`

What an edit of his on a map came to: the id its Undo takes (null when it changed nothing), and what the grid found that does not add up, which was done all the same.

```ts
export interface MapWrote {
  undo: string | null;
  advised: JsonValue[];
}
```

### `MeasureDecision`

One decision the script plants in the scene, with the check of whether the scene honoured it: what was planted and in which turn, the question put to the judging connection and the turn it tested, the excerpt of the reply and of the Author's records it judged, whether it found the decision honoured, and the judge's own answer.

```ts
export interface MeasureDecision {
  name: string;
  planted: number;
  check: string;
  tested: number;
  evidence: string;
  honoured: boolean;
  answer: string;
}
```

### `MeasureFigures`

What a stretch of turns cost, as the measurement counts it from RPE's own record of each turn: tokens in, out and cached, the time to the reply's end and to the run's end (ms), and the model calls made.

```ts
export interface MeasureFigures {
  tokensIn: number;
  tokensOut: number;
  cached: number;
  replyMs: number;
  runMs: number;
  calls: number;
}
```

### `MeasurementKept`

A report kept: the id RPE gave it and when it received it (ms).

```ts
export interface MeasurementKept {
  id: string;
  at: number;
}
```

### `MeasurementRead`

A kept report whole, as it was sent, with its id and when RPE received it.

```ts
export interface MeasurementRead {
  id: string;
  at: number;
  report: MeasurementReport;
}
```

### `MeasurementReport`

A run of the session measurement: when it ran, the Author's connection and model, the judging connection and model, the script's hash, the three carry modes as played, and the recommendation of whoever ran it (blank until they write it; a report with none is kept and the page marks it as waiting for one).

```ts
export interface MeasurementReport {
  ran: number;
  connection: string;
  model: string;
  judge: { connection: string; model: string };
  script: string;
  modes: MeasureMode[];
  recommendation: string;
}
```

### `MeasurementRow`

A kept report in the list: its id, when RPE received it, when it ran, the connection and model it ran on, the judging connection, and whether its recommendation is written.

```ts
export interface MeasurementRow {
  id: string;
  at: number;
  ran: number;
  connection: string;
  model: string;
  judge: string;
  recommended: boolean;
}
```

### `MeasureMode`

The script played in one carry mode: each turn's figures, their totals and medians, each planted decision with its check, and the look-ups made (calls of read tools) and the ones that repeated an earlier turn's, each named.

```ts
export interface MeasureMode {
  mode: CarryMode;
  turns: MeasureTurn[];
  totals: MeasureFigures;
  medians: MeasureFigures;
  decisions: MeasureDecision[];
  lookups: { total: number; repeated: MeasureRepeat[] };
}
```

### `MeasureRepeat`

A look-up an agent made again: the tool and its arguments as they were made, the turn that repeated it and the turn that made it first.

```ts
export interface MeasureRepeat {
  tool: string;
  args: string;
  turn: number;
  first: number;
}
```

### `MeasureTurn`

One turn of the measurement's script as played in a mode: its number in the script, and what it cost.

```ts
export interface MeasureTurn {
  n: number;
  figures: MeasureFigures;
}
```

### `MemoryBand`

A memory's tier: top of mind, short term, long term.

```ts
export type MemoryBand = "top" | "short" | "long";
```

### `MemoryFigures`

The process's own memory figures, in bytes: its resident size, the engine's heap, what the heap's objects own outside it, and what the allocator holds.

```ts
export interface MemoryFigures {
  /** The process's resident size now: what it holds in the machine's memory. */
  holds: number;
  /** The engine's heap: what its objects take, and the heap's whole size with its free room. */
  heap: { used: number; total: number };
  /** What the heap's objects own outside it: the text of long strings and the bytes of buffers. */
  outside: number;
  /** Of what is outside the heap, the bytes of buffers. */
  buffers: number;
  /** What the allocator outside the heap holds from the system, freed memory it has not given back yet among it. */
  allocator: number;
}
```

### `MemoryFreed`

The process's figures before and after a full collection, and how long it took in milliseconds.

```ts
export interface MemoryFreed {
  before: MemoryFigures;
  after: MemoryFigures;
  ms: number;
}
```

### `MemoryItems`

A list of memories, bounded as the entries are.

```ts
export interface MemoryItems {
  items: MemoryRow[];
  /** How many the record holds in all. */
  total: number;
  /** How many older ones are left out before what is given. */
  before: number;
  /** How many newer ones are left out after it. */
  after: number;
}
```

### `MemoryRow`

A memory, with its tier, strength (0 to 1) and whether it has faded to its gist, at story time at the reading (none while struck).

```ts
export interface MemoryRow {
  rev?: string;
  id: string;
  part: EntryPart;
  /** Every field its writes set, the latest of each: its words among them, as they were written. */
  fields: { [key: string]: JsonValue };
  /** Story time of its first write, as the engine shows a time; null where the chat keeps none. */
  date: string | null;
  /** Its first write: the turn; null where the player wrote it, his own change of no turn, placed after the newest reply. */
  turn: TurnId | null;
  /** That turn's reply on the path. */
  message: number | null;
  /** Whether a migration's import wrote that turn. */
  imported: boolean;
  /** Who wrote it. */
  by: string | null;
  struck: boolean;
  /** Every write of it on the path, oldest first. */
  writes: EntryWriteRow[];
  tier: MemoryBand | null;
  strength: number | null;
  faint: boolean;
}
```

### `MergeConflict`

One place a merge of an update into a file of the user's left for him to settle: where it is in the merged text, and his lines and the update's as they stand between its marks.

```ts
export interface MergeConflict {
  /** The line of its opening mark (`<<<<<<<`) in the merged text, from 1. */
  line: number;
  /** Whether it is in the file's header or in its text. */
  part: "header" | "body";
  /** For a key of the header: its name, a key inside a key as `skills.voice`. */
  key?: string;
  /** His lines, as they stand between the opening mark and the middle one (`=======`). */
  mine: string[];
  /** The update's lines, as they stand between the middle mark and the closing one (`>>>>>>>`). */
  theirs: string[];
}
```

### `MergedText`

What merging an update's changes into a file of the user's comes to: the merged text, and the places left for him to settle, each marked in it.

```ts
export interface MergedText {
  /** The merged text; a place left to settle holds his lines, then the update's, between marks. */
  text: string;
  conflicts: MergeConflict[];
}
```

### `MessageStretch`

Messages from `from` to `to`, both kept, as the chat numbers them from 0.

```ts
export interface MessageStretch {
  from: number;
  to: number;
}
```

### `MigrationChatReply`

One chat of a report in full: as listed, what today's readers found of it (a document the migration kept as JSON), and what the last real run that imported it carried of it.

```ts
export interface MigrationChatReply {
  chat: MigrationChatShown;
  read: JsonValue | null;
  carried: JsonValue | null;
}
```

### `MigrationChatShown`

One chat of a report: its name in Lumiverse (null where Lumiverse's database can't be read), what today's readers found of it, what the real run did with it and why, its own turns imported, the messages it shares with the chat it was made from, its check (matched at the head and at how many swipes, where its swipes were placed, how many differences), and, where the report found it off RPE, where it stands now (the same read as the list at the head of the page; null where the report did not find it off RPE).

```ts
export interface MigrationChatShown {
  chat: string;
  name: string | null;
  engine: "classic" | "agents" | "harness" | null;
  turns: number;
  replies: number;
  journal: "read" | "none" | "unreadable" | "malformed" | "from another run of this chat" | "not opened" | null;
  waiting: { questions: number; staged: number; chips: number; reviewCards: number; rollback: boolean } | null;
  outcome: ChatImportOutcome | null;
  why: string | null;
  imported: number;
  shares: { chat: string; messages: number } | null;
  check: { matched: { head: boolean; swipes: number; of: number }; placed: { own: number; shown: number; lost: number }; differences: number } | null;
  offRpe: OffRpeShown | null;
}
```

### `MigrationChatsReply`

A page of a report's chats, in the order the report holds them.

```ts
export interface MigrationChatsReply {
  items: MigrationChatShown[];
  next: string | null;
}
```

### `MigrationDifferencesReply`

A page of where a chat's state differed from today's fold, in the order the run checked it.

```ts
export interface MigrationDifferencesReply {
  items: FoldDifference[];
  next: string | null;
}
```

### `MigrationFailureReply`

One chat's record of why a run could not carry it, as RPE's data folder keeps it, and the file it is in: when that run read the previous build's data, the stage, the error's own name, message and stack, the world and revision, the message it stood at (its id, its place in the chat, the swipe), the record of the ledger that broke by its place, its kind and its shape alone (never its content), and where that record is in the previous build's files.

```ts
export interface MigrationFailureReply {
  path: string;
  failure: { chat: string; at: string; stage: "read" | "fold" | "store" | "check"; error: { name: string; message: string; stack: string | null }; world: { id: string; revision: string } | null; message: { id: string; number: number; swipe: number } | null; record: { place: string; kind: string; shape: JsonValue } | null; file: { store: "lumiverse-database" | "user-storage" | "runtime-copy"; path: string; row: string | null; at: string; inside: string | null } | null };
}
```

### `MigrationFileReply`

A report whole, to be saved as a file: the name to save it under, the report (a document the migration made, as JSON: counts, paths and checksums, never content) and its printed text.

```ts
export interface MigrationFileReply {
  name: string;
  report: JsonValue;
  text: string;
}
```

### `MigrationItemShown`

One thing a report found: where it is, its path, its size and SHA-256, its row and fate (null: found, not classified), and the report's note on it.

```ts
export interface MigrationItemShown {
  where: "user storage" | "extension storage" | "runtime" | "Lumiverse database";
  path: string;
  bytes: number;
  sha256: string;
  row: string | null;
  fate: "carried" | "attached" | "archived" | null;
  note?: string;
}
```

### `MigrationItemsReply`

A page of the things a report found, in the order it found them.

```ts
export interface MigrationItemsReply {
  items: MigrationItemShown[];
  next: string | null;
}
```

### `MigrationReply`

The Migration page's summary: the last real run and the page's rehearsal in brief; the folders a rehearsal reads; the backup with its checksum and whether it is still there; what is waiting on the user; the swap's steps; going back's steps with the permissions the previous build asks for; and what today's build put in Lumiverse. Before any run as after.

```ts
export interface MigrationReply {
  /** Null before any real run. */
  run: MigrationSummaryShown | null;
  rehearsal: RehearsalShown;
  /** The folders a rehearsal from the page reads: the last run's, else Lumiverse's database's folder as RPE's config names it and today's runtime's own. */
  sources: { lumiverse: string | null; runtime: { configDir: string; dataDir: string } | null };
  /** The backup the last run took before it wrote anything. */
  backup: { path: string; bytes: number; sha256: string; present: boolean } | null;
  /** The chats a real run did not carry that hold records of the previous build, at the top of the page while each one's record of why is kept, and the chats the last real run carried that an earlier one could not; null where there is neither. */
  notCarried: NotCarriedShown | null;
  /** The chats still off RPE: a group of its own at the head of the page. */
  offRpe: OffRpeShown[];
  /** In the order the plan lists it: GUIDANCE.md first. */
  waiting: WaitingOnUser[];
  /** The rows he has given (`migration.rows`). */
  given: ({ path: string; fate: "archived" | "attached"; line: string })[];
  swap: string[];
  goingBack: { steps: string[]; permissions: string[] };
  /** What today's build put in Lumiverse, left as it is until the user says they will not go back. */
  lumiverse: JsonValue | null;
}
```

### `MigrationRowShown`

A row of the plan's table as a report counts it: what it holds, how it is found, its things' ends (found, carried, attached, archived, kept in the backup only), those with no place and why, their bytes and digest, what it counts inside other rows' things (a document the migration kept as JSON), and after a real run where its things now are.

```ts
export interface MigrationRowShown {
  row: string;
  what: string;
  found: "own" | "inside" | "not read";
  why?: string;
  count: { found: number; carried: number; attached: number; archived: number; backup: number };
  stranded: { count: number; why: string[] } | null;
  bytes: number;
  digest: string;
  inside: JsonValue | null;
  landed: string | null;
}
```

### `MigrationRowsReply`

A page of a report's rows, in the plan's order.

```ts
export interface MigrationRowsReply {
  items: MigrationRowShown[];
  next: string | null;
}
```

### `MigrationSummaryShown`

A migration report in brief: a rehearsal or the real run, when it read today's data, what you said there is no runtime of the previous build for and this user's found all the same (what was found, and what is therefore not carried), why the real run would not start on it (after a real run: what of it did not balance), how much of each part there is to page through, the disk it takes and the backup a real run took.

```ts
export interface MigrationSummaryShown {
  mode: "rehearsal" | "real run";
  at: string;
  disowned: string[];
  refusals: string[];
  counts: { rows: number; chats: number; items: number; notClassified: number; unreadable: number; differences: number; offRpe: number };
  disk: { backup: number; import: number; total: number; free: number | null };
  backup: { path: string; bytes: number; sha256: string } | null;
}
```

### `MigrationTextReply`

A report's printed text, as the rehearsal or the run printed it.

```ts
export interface MigrationTextReply {
  text: string;
}
```

### `MindFileItems`

A list of carried mind files, bounded as the entries are.

```ts
export interface MindFileItems {
  items: MindFileRow[];
  /** How many the record holds in all. */
  total: number;
  /** How many older ones are left out before what is given. */
  before: number;
  /** How many newer ones are left out after it. */
  after: number;
}
```

### `MindFileRow`

A mind file a migration carried, word for word (null: its row holds no text), with its filed mark.

```ts
export interface MindFileRow {
  rev?: string;
  id: string;
  part: EntryPart;
  /** Every field its writes set, the latest of each: its words among them, as they were written. */
  fields: { [key: string]: JsonValue };
  /** Story time of its first write, as the engine shows a time; null where the chat keeps none. */
  date: string | null;
  /** Its first write: the turn; null where the player wrote it, his own change of no turn, placed after the newest reply. */
  turn: TurnId | null;
  /** That turn's reply on the path. */
  message: number | null;
  /** Whether a migration's import wrote that turn. */
  imported: boolean;
  /** Who wrote it. */
  by: string | null;
  struck: boolean;
  /** Every write of it on the path, oldest first. */
  writes: EntryWriteRow[];
  file: string;
  /** The file's text as carried, every byte; null where its row holds none. */
  text: string | null;
  filed: boolean;
}
```

### `MissingPermissionShown`

A permission RPE's extension in Lumiverse lacks, and why it needs it.

```ts
export interface MissingPermissionShown {
  permission: string;
  why: string;
}
```

### `ModelChoice`

One model offered by a connection's provider, with supported efforts and longest reply when known.

```ts
export interface ModelChoice {
  id: string;
  name: string;
  efforts?: Effort[];
  /** Effective longest reply in output tokens. */
  maxReply?: number;
  maxReplySource?: "override" | "provider" | "catalog";
}
```

### `ModelCost`

A model's price in US dollars per million tokens, and where it came from.

```ts
export interface ModelCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  from: "user" | "pi" | "earlier" | "connection";
}
```

### `ModelFigure`

A figure of a model the Connections page asks for where nobody has given it.

```ts
export type ModelFigure = "contextWindow" | "maxTokens" | "pictures";
```

### `ModelLimit`

One limit of a model, in tokens, and where it came from.

```ts
export interface ModelLimit {
  tokens: number;
  from: "user" | "pi" | "earlier" | "connection";
}
```

### `ModelLimits`

A model's limits as RPH uses them, each found on its own: the user's entry, else pi's catalog, else an earlier catalog, else what the connection's server reported; null where nobody knows it; whether it takes audio and video; its price; and the figures nobody has given, in the order the page asks for them.

```ts
export interface ModelLimits {
  contextWindow: ModelLimit | null;
  maxTokens: ModelLimit | null;
  pictures: ModelPictures | null;
  audio: ModelMedia | null;
  video: ModelMedia | null;
  cost: ModelCost | null;
  asked: ModelFigure[];
}
```

### `ModelLimitsEntry`

A model's figures as entered or reported: its context window and its longest answer, in tokens, whether it takes pictures, audio and video, and its price.

```ts
export interface ModelLimitsEntry {
  contextWindow?: number;
  maxTokens?: number;
  pictures?: boolean;
  audio?: boolean;
  video?: boolean;
  cost?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
}
```

### `ModelMedia`

Whether a model takes audio, or video, and where that came from: pi's catalogue says neither, so the user's entry or the connection's server.

```ts
export interface ModelMedia {
  takes: boolean;
  from: "user" | "connection";
}
```

### `ModelPictures`

Whether a model takes pictures, and where that came from.

```ts
export interface ModelPictures {
  takes: boolean;
  from: "user" | "pi" | "earlier" | "connection";
}
```

### `MovedSettings`

One of the user's configs whose settings name shipped files the shippers' moves lists moved: until he carries them, those settings no longer reach the files under their new names. Carrying them (an apply of the config's path with `carry`) writes each new name in place of the old in one write, the config's old text kept as an earlier version.

```ts
export interface MovedSettings {
  /** A chat whose view names the config by `path`, to send with it; null for the global level's. */
  chat: string | null;
  /** Every chat whose view holds the config: none for the global level's, one for a chat's, each chat of the character for a character's. */
  chats: string[];
  /** The config's path in that chat's view. */
  path: string;
  level: "global" | "character" | "chat";
  /** The folder of the character (or group) its level is or sits in; null for the global level's. */
  character: string | null;
  /** For a chat's config, the chat's folder; null otherwise. */
  folder: string | null;
  /** The SHA-256 of the config now: send it as an apply's `expect`. */
  hash: string;
  /** Each setting of the config that names a moved file. */
  names: ({ key: "stack.off" | "stack.pins"; entry: string; to: string; from: string; moved: string })[];
}
```

### `MoveProblem`

An entry of the shippers' moves lists that is offered nothing, and why: the list does not read (`unread`), an entry is not of the list's shape (`malformed`), a `from` is named twice (`twice`), a chain of moves comes back on itself (`loop`), or the shipped level does not hold the file a move ends at (`missing`).

```ts
export interface MoveProblem {
  /** The list, by its path below the shipped level (`moves/rpe.yml`). */
  list: string;
  /** The entry's `from`; null for the list as a whole. */
  from: string | null;
  kind: "unread" | "malformed" | "twice" | "loop" | "missing";
  /** For `unread`, the parser's words; for `missing`, the file the move ends at; for `malformed` of the list's `moves` or `splits`, that key; null otherwise. */
  detail: string | null;
}
```

### `NextMessageAnswerAsk`

The player's answer to the next-message chip: wait for owed work to finish, or go on now (stopping active owed pieces at their next request), optionally saving the choice as turn.onNextMessage.

```ts
export interface NextMessageAnswerAsk {
  /** Whether to wait until owed work finishes or go on now. */
  choice: "wait" | "go on";
  /** When true, writes turn.onNextMessage at the chat level so this choice runs every time. */
  remember?: boolean;
}
```

### `NextMessageAnswerReply`

Whether the answer reached a waiting next-message gate.

```ts
export interface NextMessageAnswerReply {
  answered: boolean;
  state: "answered" | "none";
}
```

### `NextMessagePendingShown`

A chat's pending next-message gate while an earlier turn's owed work is still being recorded.

```ts
export interface NextMessagePendingShown {
  /** The gate's identifier. */
  id: string;
  /** Whether the gate is asking the player or holding the message until owed work finishes. */
  state: "asking" | "waiting";
  /** What is still owed, by lane. */
  owed: string[];
  /** How many unrecorded replies the record is behind. */
  behind: number;
  /** Turns with active owed work. */
  turns: TurnId[];
  /** When the gate opened, in milliseconds since 1970. */
  askedAt: number;
}
```

### `NextMessageReply`

The chat's current next-message gate, or null when no message is waiting on owed work.

```ts
export interface NextMessageReply {
  pending: NextMessagePendingShown | null;
}
```

### `NoGoingBackAsk`

His word that he will not go back, confirmed.

```ts
export interface NoGoingBackAsk {
  /** true: he confirmed he will not go back; kept once, and the first time stands. */
  sure: boolean;
}
```

### `NoGoingBackSaid`

When he said he will not go back.

```ts
export interface NoGoingBackSaid {
  said: string;
}
```

### `NotAppliedReply`

What no longer applies at the chat's head: the earlier reply that shows another swipe than its later turns were made on (null where none does), and each change that stopped applying.

```ts
export interface NotAppliedReply {
  reply: { turn: string; n: number } | null;
  items: NotAppliedShown[];
}
```

### `NotAppliedShown`

A change that no longer applies on the swipes now showing: its id, its turn and that turn's number, its operation, and the codes of why.

```ts
export interface NotAppliedShown {
  change: string;
  turn: string;
  n: number;
  op: string;
  words: string;
  reason: string;
}
```

### `NotCarriedShown`

The chats a real run did not carry that hold records of the previous build, while each one's record of why is kept, in the migration's own words (`.prompts/history-migration.md`): the head, with where the records are kept, and each chat by its id, with its line (its name and its character's as Lumiverse's database holds them, its id, and the cause: the stage, the message it stood at, the error's own words) and what of it RPE holds and what it does not, and what to do, and the file of its record (null where he removed it); and the chats the last real run carried that an earlier run could not, each with its line.

```ts
export interface NotCarriedShown {
  head: string;
  chats: ({ chat: string; line: string; lines: string[]; record: string | null })[];
  carried: { chat: string; line: string }[];
}
```

### `NoteAsk`

A note the owner keeps on a character: without `id` a new one, which needs `text`; with `id` that note changed (`text`, `about`; `about` null empties it), struck with `drop` true (and `why`), or its strike taken back with `drop` false. His own change, placed after the newest reply.

```ts
export interface NoteAsk {
  id?: string;
  text?: string;
  about?: string | null;
  drop?: boolean;
  why?: string;
}
```

### `NoteRow`

A note file of a chat: its path in the chat's view, its size now (0 for one no longer there), and how many times agents wrote it in turns.

```ts
export interface NoteRow {
  path: string;
  bytes: number;
  writes: number;
}
```

### `NotesReply`

A chat's largest notes, and those agents rewrote most.

```ts
export interface NotesReply {
  largest: NoteRow[];
  rewritten: NoteRow[];
}
```

### `NoteWritten`

What writing a note did: whether anything changed, the note's id and the note as it stands now (null: none was written), the character as the cast lists it, and what it could not do or left as it was, in the cast's words. Told to the Author in the next briefing.

```ts
export interface NoteWritten {
  /** False when the note already stood so. */
  changed: boolean;
  id: string | null;
  entry: EntryRow | null;
  character: CastMemberRow;
  notes: string[];
}
```

### `NotGiven`

Something a run's lead was not given, as a fact its briefing told: pictures its model does not take, or parts that are neither text nor a picture, with the messages of the prompt that held them; or a part of the briefing that could not be made, with why.

```ts
export type NotGiven = { what: "pictures" | "parts"; messages: number[]; count: number } | { what: "world-state" | "on-stage"; error: string };
```

### `ObjectionActionAsk`

The player's decision on a person's objection when `cast.objections` is `ask`: keep it as theirs (`keep`) or have that part written again (`revise`).

```ts
export interface ObjectionActionAsk {
  action: "keep" | "revise";
}
```

### `ObjectionActionReply`

The settled state of a person's objection after the player's decision.

```ts
export interface ObjectionActionReply {
  id: string;
  who: string;
  words: string;
  status: "open" | "kept" | "revised";
}
```

### `OffRpeShown`

A chat that was on today and was on none of RPE's connections when the run read it, as it stands now: the connection it is pinned to in Lumiverse (null: none, so it follows the one active for you) and its name; where none, the connection active for you now with its name and whether it is one of RPE's; whether RPE has played it; and whether it is on RPE now (pinned to one of RPE's connections, or pinned to none while the one active for you is one of RPE's). Your step, in Lumiverse: choose one of RPE's connections for it.

```ts
export interface OffRpeShown {
  chat: string;
  pinned: string | null;
  pinnedName: string | null;
  active: { id: string; name: string | null; rpe: boolean } | null;
  played: boolean;
  /** Whether it is done: its line is struck. */
  done: boolean;
}
```

### `OffscreenMode`

How a character is played off-screen: its own session plays it (played), the gm lane settles it in a few lines (told), the engine's step alone (engine), or not at all (off).

```ts
export type OffscreenMode = "played" | "told" | "engine" | "off";
```

### `OwnAnswer`

What a change to a chat's own values came to: whether it was recorded, the id its Undo takes (null where nothing was recorded), and the answer in words.

```ts
export interface OwnAnswer {
  applied: boolean;
  undo: string | null;
  words: string;
}
```

### `OwnAsk`

One change to what a chat plays by on its own: a realism level for everyone, one band's cap for a part of life, what something you add that the world doesn't have becomes, or when checks roll and when a failed try may be tried again (each as far as it is given); or the claims or the check rules given back to what the chat's world says.

```ts
export type OwnAsk = { kind: "level"; domain: "money" | "gear" | "vehicles" | "castlife" | "relationships" | "space" | "calendar" | "weather" | "sheets" | "d20"; to: number } | { kind: "cap"; band: "principal" | "supporting" | "background"; domain: "money" | "gear" | "vehicles" | "castlife" | "relationships" | "space" | "calendar" | "weather" | "sheets" | "d20"; to: number } | { kind: "claims"; mode?: "real" | "ask" | "hold"; capped?: boolean } | { kind: "claims-world" } | { kind: "checks"; when?: "every" | "risky" | "marked" | "never"; riskyAt?: number; trivialAt?: number | null; impossibleAt?: number | null; retry?: "free" | "changed" | "once"; retryAfter?: number } | { kind: "checks-world" };
```

### `OwnValues`

What a chat plays by on its own now: its realism (the preset its levels match, each part of life's level, each band's cap, the floors the world's ruleset sets, and the world's tiers in each band), what something you add that the world doesn't have becomes (and whether the chat set it), and when checks roll and when a failed try may be tried again (and whether the chat set it). A chat that plays no world answers `world: false` and nothing else: it has no values of its own and no world to follow.

```ts
export type OwnValues = { world: true; realism: { preset: "story" | "grounded" | "simulation" | "custom"; levels: { [key: string]: number }; caps: { [key: string]: { [key: string]: number } }; floors: { [key: string]: number }; tiers: { [key: string]: string[] } }; claims: { mode: "real" | "ask" | "hold"; capped: boolean; own: boolean }; checks: { when: "every" | "risky" | "marked" | "never"; riskyAt: number; trivialAt: number | null; impossibleAt: number | null; retry: "free" | "changed" | "once"; retryAfter: number; own: boolean } } | { world: false };
```

### `PageProof`

The proof of a page's nonce, keyed by the hash of its page token.

```ts
export interface PageProof {
  /** HMAC-SHA-256 of the nonce, keyed by the token's hash, as lowercase hex. */
  proof: string;
}
```

### `PanelHeldReply`

The tap held: it waits for his next message, in place of a panel's tap that waited; null where the same tap again took the one that waited back.

```ts
export interface PanelHeldReply {
  request: RequestShown | null;
}
```

### `PanelTapAsk`

A panel's tap for his next message: one of the world's actions (Walk here among them, or a Timelapse with its label and its "follow my routine" choice among its values), its values, and where it was made.

```ts
export interface PanelTapAsk {
  action: string;
  values: { [key: string]: JsonValue };
  from: "palette" | "map" | "panel";
}
```

### `PartPreviewReply`

A prompt part or a tool's description rendered as RPH renders it for the chat: which it is, every field it names, the values of its last use in the chat (null before it was ever used there), its text with them filled in (none where it does not read), the fields it put in that had no value, and why it does not read or what of it is shown as written, each with its line.

```ts
export interface PartPreviewReply {
  kind: "prompt" | "tool";
  name: string;
  values: JsonValue | null;
  fields: string[];
  text?: string;
  missing: string[];
  problems: { line?: number; message: string }[];
}
```

### `PartSpend`

One part of a model call's request as its provider counted it: total sent, read from cache, written to cache, and its share of the call's cost.

```ts
export interface PartSpend {
  part: RequestPartKind;
  name?: string;
  tokens: number;
  cacheRead: number;
  cacheWrite: number;
  cost?: number;
}
```

### `PausedAnswerAsk`

His answer to the question today's build left the chat paused on: keep or discard; `message`, the edited message it names (the first where left out).

```ts
export interface PausedAnswerAsk {
  choice: "keep" | "discard";
  message?: string;
}
```

### `PausedAnswered`

What his answer did: the answer kept; whether today's build holds it for a reply still under way in the chat (it lands at the run after that reply's window closes, as today's build lands it); each imported turn that took the held changes today's fold now applies there, with how many; and, per chat through them, what of the later turns no longer applies and the stretch its next briefing names.

```ts
export interface PausedAnswered {
  answer: { chat: string; message: string; choice: "keep" | "discard"; at: number };
  held: boolean;
  turns: { turn: TurnId; changes: number }[];
  landed: JsonValue;
}
```

### `PerceptionAsk`

A perception the player writes, corrects or strikes for a character: with `id` it corrects (or, with `drop`, strikes) that one; without, it writes a new one of the turn named (`turn`), else of the chat's newest. `knows` as an empty list says the character now knows nothing from it. His own change, placed after the newest reply.

```ts
export interface PerceptionAsk {
  id?: string;
  /** The turn the perception is of; left out, the chat's newest. */
  turn?: TurnId;
  reach?: "whole" | "part" | "told" | "none";
  moment?: string;
  content?: string;
  missed?: string;
  knows?: string[];
  told_by?: string;
  reliability?: string;
  drop?: boolean;
  why?: string;
}
```

### `PerceptionItems`

A list of perceptions, bounded as the entries are.

```ts
export interface PerceptionItems {
  items: PerceptionRow[];
  /** How many the record holds in all. */
  total: number;
  /** How many older ones are left out before what is given. */
  before: number;
  /** How many newer ones are left out after it. */
  after: number;
}
```

### `PerceptionRecordReply`

The perception record of a turn or a stretch of turns ending at it, oldest first: for each, who was on stage with how that was read, and which of them have a perception of it.

```ts
export interface PerceptionRecordReply {
  chat: string;
  turns: StageTurn[];
}
```

### `PerceptionRow`

A perception, with the turn it is of and that turn's reply.

```ts
export interface PerceptionRow {
  rev?: string;
  id: string;
  part: EntryPart;
  /** Every field its writes set, the latest of each: its words among them, as they were written. */
  fields: { [key: string]: JsonValue };
  /** Story time of its first write, as the engine shows a time; null where the chat keeps none. */
  date: string | null;
  /** Its first write: the turn; null where the player wrote it, his own change of no turn, placed after the newest reply. */
  turn: TurnId | null;
  /** That turn's reply on the path. */
  message: number | null;
  /** Whether a migration's import wrote that turn. */
  imported: boolean;
  /** Who wrote it. */
  by: string | null;
  struck: boolean;
  /** Every write of it on the path, oldest first. */
  writes: EntryWriteRow[];
  of: { turn: TurnId; message: number | null };
}
```

### `PerceptionWrittenReply`

What writing, correcting or striking a perception did: its id, the knowledge it gave, written now, the knowledge struck with it, the secrets let go, and what could not be done, in the cast's words.

```ts
export interface PerceptionWrittenReply {
  /** The perception's id; null where nothing was written. */
  id: string | null;
  /** The perception as it stands now at the chat's newest. */
  entry: PerceptionRow | null;
  /** The knowledge written with it, by id. */
  knowledge: string[];
  /** The knowledge struck with it, by id. */
  struck: string[];
  /** The secrets whose holding it let go. */
  letGo: string[];
  /** What it left out or could not do, in the cast's words. */
  notes: string[];
}
```

### `PersonAsk`

The owner says which of the world's people a character is, by the person's id or name; null takes the reference away.

```ts
export interface PersonAsk {
  person: string | null;
}
```

### `PictureTestReply`

Result of drawing a test picture on the configured picture connection and model: drawn details or why none came in RPE's own words.

```ts
export type PictureTestReply = { ok: true; status: "drawn"; connection: string; model: string; count: number; mimeType?: string } | { ok: false; status: "none"; error: string } | { ok: false; status: "failed"; code: "draws_none" | "unknown_model" | "takes_no_pictures" | "connection_gone" | "connection_waits" | "secrets_unread" | "no_key" | "no_signin" | "signin_unrenewed" | "signin_store" | "redirected" | "writes_none" | "too_big" | "failed" | "no_picture" | "stopped"; error: string };
```

### `PieceTraceReply`

One piece's trace records alone, read on demand by piece id.

```ts
export interface PieceTraceReply {
  piece: string;
  run: string;
  agent: string;
  trace: TraceRecord[];
  /** Total trace records for this piece before tail slicing (present when `tail` is requested). */
  total?: number;
  /** True when `tail` omitted earlier records of this piece. */
  truncated?: boolean;
}
```

### `PlaceBase`

What the place is and looks like, in the words that stand: the Author's or the player's own, or, until one is written, the world's. `world` says whose; `older`: an entry bound to the place changed, went or was bound since the base was drawn.

```ts
export interface PlaceBase {
  text: string | null;
  /** These are the world's own words for the place, at its revision; no base was written. */
  world: boolean;
  /** The revision of the world the words are the world's at; null for a written base. */
  revision: string | null;
  by: string | null;
  turn: TurnId | null;
  older: boolean;
}
```

### `PlaceBaseWritten`

A base the owner wrote: the change that holds it (a player's own change, which he can undo from the review card), the base as it now reads and the entries it was drawn against.

```ts
export interface PlaceBaseWritten {
  change: string;
  base: PlaceBase;
  sources: PlaceSourceRow[];
}
```

### `PlaceBeatRef`

The beat of the story that caused something: its id, its words and the number of the message it lies at (null while that is not on the chat's path).

```ts
export interface PlaceBeatRef {
  id: string;
  text: string | null;
  message: number | null;
}
```

### `PlaceEntry`

Who may enter: the audience the world or play set, and the place that sets it (the place itself, or one above it).

```ts
export interface PlaceEntry {
  audience: string;
  at: string;
  name: string;
  inherited: boolean;
}
```

### `PlaceFactRow`

A fact of the place as the record keeps it: its key and words, the turn that wrote it and that turn's number, the story time then (null where the chat shows no date), the beat that caused it, and how exact, how sure and from where.

```ts
export interface PlaceFactRow {
  id: string;
  key: string;
  value: string;
  turn: TurnId;
  n: number;
  /** Story time after that turn; null while the chat's clock shows no date. */
  time: string | null;
  beat: PlaceBeatRef | null;
  precision: "exact" | "approximate" | "vague" | "unknown" | null;
  standing: "established" | "proposed" | "assumed" | null;
  source: "prose" | "lore" | "author" | "gm" | "character" | "player" | "import" | "default" | "improvised" | null;
  by: string | null;
}
```

### `PlaceHereRow`

Someone or something at the place as the tree places it: its id and name, whether it is a person or a thing, what it is on or in, and where it stands (a square, a zone or words).

```ts
export interface PlaceHereRow {
  ref: string;
  name: string;
  kind: "person" | "thing";
  /** What it is in or on, where it is carried or lies on something. */
  holder: { ref: string; name: string; how: "in" | "on" } | null;
  square: number[] | null;
  zone: string | null;
  words: string | null;
}
```

### `PlaceKnownRow`

Someone who knows of the place: who, whether the world's own record says so or a character's knowledge names it, how it was learned and how well it is known.

```ts
export interface PlaceKnownRow {
  who: string;
  name: string;
  by: "world" | "knowledge";
  how: string | null;
  reach: string | null;
  precision: "exact" | "approximate" | "vague" | "unknown" | null;
  standing: "established" | "proposed" | "assumed" | null;
}
```

### `PlacePromise`

An outstanding Promise mark on a place: what it was made for, what is settled, what of the engine's standard is still owed, which turn made it, and the world_apply deliver call.

```ts
export interface PlacePromise {
  for: string | null;
  settled: string[];
  owed: string[];
  turn: TurnId;
  n: number;
  call: string;
}
```

### `PlaceRecord`

A place's record, at the chat's newest turn or as it stood at one of its turns, in its nine parts: its sources, its base, what the story changed there since, its features, who and what is here, its ways, its access and state, its history and who knows of it.

```ts
export interface PlaceRecord {
  place: string;
  ref: string;
  name: string;
  parent: { id: string; name: string } | null;
  kind: "place" | "room" | "spot" | "venue";
  /** The place draws a grid of its own. */
  grid: boolean;
  /** Play made it; the world does not have it. */
  made: boolean;
  /** The turn read at; null: the chat's newest. */
  turn: TurnId | null;
  sources: PlaceSourceRow[];
  base: PlaceBase;
  since: { items: PlaceFactRow[]; more: number };
  features: { facts: { items: PlaceFactRow[]; more: number }; fixtures: { name: string; at: number[]; size: number[] }[]; zones: { name: string; squares: number }[] };
  here: PlaceHereRow[];
  ways: { ways: PlaceWayRow[]; adjoining: ({ id: string; name: string; how: "beside" | "way" })[] };
  access: { entry: PlaceEntry | null; light: "lit" | "dark" | null; facts: { items: PlaceFactRow[]; more: number }; doors: ({ at: number[]; state: "open" | "closed" | "locked" })[] };
  history: { items: ({ beat: string; text: string | null; message: number | null; turn: TurnId })[]; more: number };
  known: PlaceKnownRow[];
  promise?: PlacePromise | null;
}
```

### `PlaceRow`

A place of the chat as it is played: its id and name, the place it is in, what kind it is, and whether it draws a grid.

```ts
export interface PlaceRow {
  place: string;
  name: string;
  parent: { id: string; name: string } | null;
  kind: "place" | "room" | "spot" | "venue";
  grid: boolean;
  made: boolean;
  promised?: boolean;
}
```

### `Places`

A page of the chat's places as it plays them, the world's own and those made in play, the places inside a place after it, in the order the world lists them.

```ts
export interface Places {
  items: PlaceRow[];
  next: string | null;
}
```

### `PlaceSourceRow`

A lore entry bound to the place, read live: its id, the aspect it defines, who bound it, its title and revision now (null where Lumiverse no longer holds it), the revision the base was drawn against, and whether the base is older than it.

```ts
export interface PlaceSourceRow {
  entry: string;
  aspect: string;
  by: string;
  title: string | null;
  revision: string | null;
  drawn: string | null;
  newer: boolean;
}
```

### `PlaceWayRow`

A way that joins the place to another: the place it leads to, each way of travel with its minutes and distance, whether it goes both ways, and for a way the chat laid or changed the turn that did it.

```ts
export interface PlaceWayRow {
  route: string;
  to: { id: string; name: string };
  modes: ({ mode: string; minutes: number; km: number | null })[];
  /** Both ways, only out of this place, or only into it. */
  dir: "both" | "out" | "in";
  turn: TurnId | null;
}
```

### `PlayAsk`

A tap that plays now: one of the world's actions with its values, where it was made, and any words typed with it (its line in the chat; with none, what was pressed); or the id of a request that waits (Send now).

```ts
export type PlayAsk = { action: string; values: { [key: string]: JsonValue }; from: "palette" | "map" | "panel" | "chip" | "send-now" | "command"; words?: string } | { request: string };
```

### `PlayedReply`

The tap played: the message its line went into the chat as, the generation Lumiverse started to answer it, and the request kept with it as played now.

```ts
export interface PlayedReply {
  message: string;
  generation: string;
  request: string;
}
```

### `PlayerAsk`

An open question for the player.

```ts
export interface PlayerAsk {
  agent: AgentRef;
  call: string;
  text: string;
  attach?: string[];
  at: number;
  id: string;
  run: string;
  work?: WorkRef;
  rev: string;
  state: "open";
}
```

### `ProfileChange`

A profile renamed (`to`: its new name, which holds no dot and no other profile has) or removed (`to`: null).

```ts
export interface ProfileChange {
  profile: string;
  to: string | null;
}
```

### `ProfileChanged`

The profile renamed or removed, and every level whose `profile` named it: renamed, each now names the new name; removed, each is taken back to no profile.

```ts
export interface ProfileChanged {
  profile: string;
  to: string | null;
  levels: ProfileNaming[];
}
```

### `ProfileNaming`

A level whose config file names a profile as the one in force: its level, and where it is in words (every chat, a character's chats, a chat).

```ts
export interface ProfileNaming {
  level: LayerLevel;
  where: string;
}
```

### `ProfileNamingReply`

Every level, of every character and every chat whether open or not, whose config file names the profile as the one in force.

```ts
export interface ProfileNamingReply {
  profile: string;
  levels: ProfileNaming[];
}
```

### `PromptClipped`

Lumiverse's own clipping inside RPE's window: how many of the window's messages the prompt does not hold, and why (its memory's summary stands for them, its message limit, or the preset's context size; null where it could not be told).

```ts
export interface PromptClipped {
  count: number;
  by: "memory" | "message-limit" | "context-size" | null;
}
```

### `PromptEditAsk`

One of his edits to the prompt map: rename a marker, merge slices under one, split one where given words begin, correct a line, change a kind.

```ts
export type PromptEditAsk = { edit: "rename"; marker: string; to: string } | { edit: "merge"; markers: string[]; as: string } | { edit: "split"; marker: string; at: string; second: string } | { edit: "line"; marker: string; line: string } | { edit: "kind"; marker: string; to: SliceKind };
```

### `PromptNotice`

What changed in the prompt's shape since the turn before, or that it is not mapped or could not be told apart.

```ts
export type PromptNotice = { kind: "changed"; marker: string } | { kind: "gone"; marker: string } | { kind: "unclaimed"; message: number; start: number; end: number } | { kind: "order"; markers: string[] } | { kind: "preset"; was: { id: string; name?: string; revision?: string } | null; now: { id: string; name?: string; revision?: string } | null } | { kind: "unmapped" } | { kind: "incomplete" };
```

### `PromptShown`

The prompt map of the chat's preset as found in one turn's prompt: its slices, the text no slice claims, the turn's notices and front, whether the prompt's text could be told apart, Lumiverse's clipping, the old engines' blocks the preset still holds, and how many earlier replies Lumiverse sent their thinking back with.

```ts
export interface PromptShown {
  turn: TurnId;
  preset: { id: string; name?: string; revision?: string } | null;
  /** How the map as it stands now cuts this prompt: the slices are the learned map's; false: the raw layout's, named by the chat application's blocks and by place. */
  mapped: boolean;
  /** How the prompt was known when the turn was played, as recorded then: false for a turn played before the preset had a map, whose notices say it was not mapped yet. It does not change when a map is learned later. */
  playedMapped: boolean;
  /** The prompt's text could be told apart; false: slices cannot be found in some of it. */
  complete: boolean;
  slices: PromptSliceShown[];
  unclaimed: { message: number; start: number; end: number; text: string }[];
  notices: PromptNotice[];
  /** The length of the prompt's front that was the same as the turn before, and the marker of the slice that broke it; no marker when the whole prompt held. */
  front: { length: number; brokenBy?: string };
  /** Null where the window's messages are all in the prompt. */
  clipped: PromptClipped | null;
  /** How many messages of the turn's prompt Lumiverse sent with an earlier reply's thinking beside them (`reasoning_content`), as its Reasoning settings' Keep in history, or the connection's own, keep it. RPE gives none of it to its agents; another connection the chat is switched to is sent it. */
  thinkingBack: number;
  /** The old engines' blocks the preset still holds: a block named `RPEngine · <step>` (its step), or an `{{outlet::lre_…}}` reference left in a block's text (the outlet), each with the block it stands in. */
  old: ({ kind: "block" | "outlet"; name: string; in: string })[];
}
```

### `PromptSliceShown`

A slice of the preset's map as found in a turn's prompt: its marker, kind, line and behaviour as the map has them, whether he edited it, its text and places there, how it was found, and what the chat application's breakdown said of it.

```ts
export interface PromptSliceShown {
  marker: string;
  kind: SliceKind;
  /** One line on what it is; absent where the map has none (a slice of the raw layout). */
  line?: string;
  /** How its text goes from turn to turn; absent as for `line`. */
  behaviour?: "fixed" | "scene" | "turn";
  /** He changed it on the Prompt page; a new mapping keeps it. */
  edited?: true;
  text: string;
  length: number;
  at: { message: number; start: number; end: number }[];
  /** How it was found: by a signature of its text, by the chat application's block name, or by its place among its neighbours. */
  found?: "signature" | "block" | "place";
  /** What the chat application's own breakdown said there: it agreed with the map's finder, or the finder was corrected to it. */
  breakdown?: "confirmed" | "corrected";
  /** The breakdown's block the slice was found by. */
  hint?: string;
}
```

### `PromptTurnShown`

One turn's notices and front, as the Prompt page lists them turn by turn: its number on the chat's path (null where it is not on it now), when its request came, and Lumiverse's clipping.

```ts
export interface PromptTurnShown {
  turn: TurnId;
  n: number | null;
  at: number;
  notices: PromptNotice[];
  /** The length of the prompt's front that was the same as the turn before, and the marker of the slice that broke it; no marker when the whole prompt held. */
  front: { length: number; brokenBy?: string };
  clipped: PromptClipped | null;
}
```

### `ProviderOffer`

A provider the Connections page offers, how its connections may sign their calls, the APIs it speaks, whether a connection of it must give its address, what it can do (embed, draw, classify, write), and any extra settings it asks beside a key.

```ts
export interface ProviderOffer {
  id: string;
  name: string;
  auth: ConnectionAuth[];
  apis: string[];
  needsBaseUrl: boolean;
  embeds: boolean;
  draws: boolean;
  classifies: boolean;
  writes: boolean;
  settings: ProviderSetting[];
}
```

### `ProviderSetting`

A non-secret value a provider asks beside a key.

```ts
export interface ProviderSetting {
  name: string;
  label: string;
  about?: string;
}
```

### `PruneAsk`

The chat whose old turn folders are pruned.

```ts
export interface PruneAsk {
  chat: string;
}
```

### `PrunedShown`

What pruning a chat's old turn folders took away: of how many folders, how many files, how many bytes.

```ts
export interface PrunedShown {
  folders: number;
  files: number;
  bytes: number;
}
```

### `PruneItem`

One place a prune takes from: a turn folder's snapshots, a closed session (its shared windows left where they are), a deleted chat's standing session or shared window (named apart, its files counted there, gone with the folder), the rest of a deleted chat's folder, a shared window he named, a chat's decided suggestions, old note versions, a deleted chat's rows or a living chat's derived rows, a workspace file, a job of no chat's session, an empty folder, or a backup; its path below the tree's folder (a backup's, its name), and the files (or rows) and bytes that go.

```ts
export interface PruneItem {
  kind: "turn-folder" | "session" | "earlier-store" | "standing-session" | "chat" | "window" | "suggestions" | "note-versions" | "chat-rows" | "derived-rows" | "workspace-file" | "job-session" | "empty-folder" | "backup";
  path: string;
  files: number;
  bytes: number;
}
```

### `PruneSpared`

A session spared during prune planning (for example because work is under way in its chat or an earlier store is uncarried).

```ts
export interface PruneSpared {
  session: string;
  why: "working" | "held" | "uncarried" | "unwritten";
  sessions: string[];
  jobs: string[];
}
```

### `PruneWhat`

What a prune takes: a chat's old turn folders (turns), its sessions' files whatever is kept (sessions; never a standing session nor a scene's shared window), carried earlier per-session databases (earlier-stores; never uncarried ones), a deleted chat's other files (chat), one scene's or the chat's own shared window he names by its folder (window), a backup (backup), decided suggestions (suggestions) and note versions (versions) past what is kept, a deleted chat's rows (rows), a chat's derived rows (derived); by its setting, closed sessions past Closed sessions kept (closed-sessions), workspace files past their days (workspace), jobs of no chat's sessions past their days (job-sessions), empty folders RPE drew (empty-folders); or every kind by its setting at once (tidy).

```ts
export type PruneWhat = "turns" | "sessions" | "earlier-stores" | "chat" | "window" | "backup" | "suggestions" | "versions" | "rows" | "derived" | "closed-sessions" | "workspace" | "job-sessions" | "empty-folders" | "tidy";
```

### `QuestClosedRow`

How a quest closed: its outcome and the reason given.

```ts
export interface QuestClosedRow {
  outcome: string;
  why: string | null;
}
```

### `QuestRecord`

One quest in full: its record, and every write made to it in the order made (the writes of a quest opened in play, and each move of the world's own quest from one stage to another, with how it went and the reason it came with).

```ts
export interface QuestRecord {
  quest: QuestRecordRow;
  history: ({ turn: TurnId | null; by: string | null; op: string; value: { [key: string]: JsonValue } })[];
}
```

### `QuestRecordRow`

A quest of the chat as the record holds it, whatever the player may see: what it is, its stages with their calls, who and where, its stakes, how it was shown to the player and where it came from.

```ts
export interface QuestRecordRow {
  id: string;
  kind: "quest" | "secret" | "puzzle" | "agenda";
  name: string;
  /** The world defines the quest: its labels and conditions are as the world wrote them. */
  world: boolean;
  /** What it is. */
  objective: string | null;
  /** Why it matters. */
  why: string | null;
  stakes: string | null;
  rewards: string | null;
  stages: QuestStageRow[];
  /** Who it involves, as tree refs. */
  who: string[];
  /** Where it takes place, as tree refs. */
  where: string[];
  /** What it involves, as tree refs. */
  things: string[];
  /** How it closed; null while it is open. A quest of the world's standing on an end stage the story never closed is closed as that stage ended it. */
  closed: QuestClosedRow | null;
  thread: string | null;
  /** The quest's own visibility; null where it was not said. */
  visibility: "public" | "known_by" | "secret" | null;
  /** What the Author set the player to be shown: all, none, the stages named; null: as the quest's own visibility says. */
  shown: "all" | "none" | string[] | null;
  open: boolean;
}
```

### `QuestRecords`

A page of the chat's quests, the world's and those opened in play, in the order they are kept.

```ts
export interface QuestRecords {
  items: QuestRecordRow[];
  next: string | null;
}
```

### `QuestStageRow`

A stage of a quest: its label, the condition that moves the quest past it in words, what the story called on it (null: nothing yet) and why, and whether the quest stands on it now.

```ts
export interface QuestStageRow {
  id: string;
  label: string;
  condition: string;
  /** What the Author or the GM called on the stage; for a stage the world's quest was moved past and nothing was called on, how the move went (its outcome, or failed where it took the stage's failing way, else met); null where nothing was called and the quest has not moved on. */
  state: "met" | "failed" | "open" | null;
  /** The reason given with that call, or with the move. */
  why: string | null;
  /** Whether the quest stands on this stage now; null for a quest the story opened, which has no single place to stand. */
  current: boolean | null;
  /** A world's stage's objectives, each with whether it holds on the record now; none for a stage the story wrote. */
  objectives: { label: string; met: boolean }[];
  /** For the stage a world's quest stands on, the way on that holds on the record now: the stage it leads to and whether it is how the stage fails. The Author moves the quest; null where no way holds. */
  way: { to: string; fails: boolean } | null;
}
```

### `RealitiesHeld`

A chat's realities where it holds more than one: how many, and the scene's, by its id.

```ts
export interface RealitiesHeld {
  count: number;
  scene: string;
}
```

### `RealityShown`

One reality of a chat as the pages offer it: its id, its name, the name of the world it is of, and whether the scene is in it.

```ts
export interface RealityShown {
  id: string;
  name: string;
  world: string;
  scene: boolean;
}
```

### `RebuiltMessage`

One message of a rebuilt request as it was sent, with the file of the turn's folder its text points into, as a path in the agents' view (`<turn folder>/briefing.md`); none for text kept inline (the opening, the frame, the run's own conversation).

```ts
export interface RebuiltMessage {
  role: string;
  text: string;
  /** The block it was placed as; absent for the run's own conversation. */
  block?: string;
  /** The file of the turn's folder its text points into; absent for text kept inline. */
  file?: string;
}
```

### `Ref`

An immutable reference to authorized detail.

```ts
export interface Ref {
  space: string;
  kind: string;
  id: string;
  rev: string;
  part?: string;
  digest: string;
}
```

### `RegisteredTool`

A tool the registry holds for a chat: its name, its family, and whose it is: RPH's own, the host's, or his own from a manifest.

```ts
export interface RegisteredTool {
  name: string;
  family: string;
  from: "rph" | "host" | "owner";
}
```

### `RehearsalAsk`

Where a rehearsal from the page reads today's data: Lumiverse's data folder (the one holding lumiverse.db), and today's runtime's two folders, or none where the server runs no runtime of today's build. Left out: the folders the page's summary gives.

```ts
export interface RehearsalAsk {
  lumiverse?: string;
  runtime?: { configDir: string; dataDir: string } | null;
}
```

### `RehearsalReply`

The rehearsal started from the page, once read: its report in brief, which the page then reads a page at a time.

```ts
export interface RehearsalReply {
  summary: MigrationSummaryShown;
}
```

### `RehearsalShown`

The rehearsal started from the page, held in memory by the running RPE: none since it started, under way since a time (ms), read (in brief), or failed with why.

```ts
export type RehearsalShown = { state: "none" } | { state: "running"; since: number } | { state: "ready"; summary: MigrationSummaryShown } | { state: "failed"; why: string };
```

### `Release`

The reply's release: whose text, in which form, the file for a file released, its length, for the reply draft released its parts' names in the order they were sent, and any pictures drawn to go with the reply.

```ts
export interface Release {
  by: AgentRef;
  form: "tags" | "message" | "narrator" | "narrator-live" | "file";
  path?: string;
  length: number;
  parts?: string[];
  pictures?: string[];
}
```

### `RepliesReply`

The line under each reply asked for that the chat's path holds; his own messages are left out.

```ts
export interface RepliesReply {
  replies: ReplyLine[];
}
```

### `ReplyLine`

The line under one reply, by the swipe shown: whether RPE played it (false: made without RPE, no turn tied to it), whether it is an empty reply (nothing written in it, as Lumiverse keeps one when a generation fails or is stopped before its first word with thinking already shown; never played), the old engine that played a carried one, its turn, the joined form where that turn was a continue's held turn joined to another (the line is then the joined turn's), the world's date and time at the turn's end and the place his character was in (null where the clock was never set, or no place holds him), each lane's changes, the turn's marks, any pictures released with the reply, and, where the turn's record of the reply was not finished (its newest run failed, reached a limit or was stopped once the reply had begun to go out), why in the reply-errors part's words and whether Settle now settles it (the turn is the newest of the chat's own on its path and no run of the chat goes on).

```ts
export interface ReplyLine {
  message: string;
  played: boolean;
  empty: boolean;
  engine: string | null;
  turn: string | null;
  joined: { turn: string; joined: string } | null;
  time: string | null;
  place: string | null;
  lanes: LaneShown[];
  marks: { kind: string }[];
  pictures: ReplyPicture[];
  unfinished: { why: string; settle: boolean } | null;
  /** Where the reply's turn stopped before it finished and its work can be gone on with: the turn as RPH keeps it, which the line offers to go on with in place of why its record was not finished. */
  halted: HaltedTurn | null;
}
```

### `ReplyPicture`

One picture released with a reply: its path, the authenticated route serving its bytes, its media type, and its pixel size where known.

```ts
export interface ReplyPicture {
  path: string;
  route: string;
  mimeType: string;
  width?: number;
  height?: number;
}
```

### `ReplyPiece`

What went to the chat: a piece of the reply's text at its offset in the reply (UTF-16 code units), or one progress line of the chat's thinking block, counted from 0.

```ts
export type ReplyPiece = { run: string; from: number; text: string } | { run: string; line: number; progress: string };
```

### `ReplyReleased`

A run's reply began to go out to the chat: the run, by RPH's own id for it, and when, epoch ms.

```ts
export interface ReplyReleased {
  run: string;
  at: number;
}
```

### `ReplySoFar`

What a run sent to the chat: the reply's text, and the progress lines of its thinking block.

```ts
export interface ReplySoFar {
  text: string;
  progress: string[];
}
```

### `ReportShown`

What a change did not add up to, or why it did not apply: a code and its values, never words.

```ts
export interface ReportShown {
  code: string;
  values?: { [key: string]: JsonValue };
}
```

### `RequestAsk`

A composer control's ask, for the next message: its kind, the choice made, and any words typed with it.

```ts
export interface RequestAsk {
  kind: "depth" | "swipe";
  choice: string;
  /** Words typed with it; left out, null or blank, none. */
  words?: string | null;
}
```

### `RequestDroppedReply`

The press a turn did not carry out was dropped: it is shown no more, nor owed.

```ts
export interface RequestDroppedReply {
  dropped: true;
}
```

### `RequestHeldReply`

The request held: it waits for the next message, in place of one of its kind that waited.

```ts
export interface RequestHeldReply {
  request: RequestShown;
}
```

### `RequestPart`

One part of a model call's request, in characters and in tokens by RPH's own estimate. Its name says which: for the prompt, the kind of the slice its text is in; for the briefing, its block; for an item given, the item; for tool calls and results, the tool.

```ts
export interface RequestPart {
  part: RequestPartKind;
  name?: string;
  chars: number;
  tokens: number;
}
```

### `RequestPartKind`

A part of a model call's request: the agent's opening block, its tools as declared, the line that frames the chat's prompt, the chat's prompt, what the session carries, the briefing, an item given by name, the brief, a rule's text, a reminder; and of the agent's own work what it said, its thinking, its tool calls, their results, and a compaction's summary of its older work.

```ts
export type RequestPartKind = "opening" | "tools" | "frame" | "prompt" | "carry" | "briefing" | "given" | "brief" | "rule" | "reminder" | "said" | "thinking" | "calls" | "results" | "summary";
```

### `RequestReply`

One model call's request, by its file below the turn's folder, rebuilt from the pointers the harness kept into the turn's files: every message as it was sent, in order, and each tool declared with the file its words came from. Where what is rebuilt is not what was sent, it says so and shows nothing.

```ts
export interface RequestReply {
  name: string;
  /** What was rebuilt is what was sent, by the hash the file keeps; false where it is not, and nothing is shown. */
  same: boolean;
  /** Every message as it was sent, in order, each with the file its text points into; none where `same` is false. */
  messages: RebuiltMessage[];
  /** Each tool declared, in order; none where `same` is false. */
  tools: { name: string; file?: string }[];
}
```

### `RequestShown`

Something he asked for beside his words: a panel's tap, or a composer control (depth, swipe), with what was asked as data, whether it was played now as a message of its own, the turn it is kept with (null while it waits) and when it was made. A turn's asked lines also give the feedback typed in Lumiverse's regenerate dialog, as kind `feedback`.

```ts
export interface RequestShown {
  id: string;
  chat: string;
  kind: "panel" | "depth" | "swipe" | "feedback";
  asked: { action: string | null; values: { [key: string]: JsonValue }; from: "palette" | "map" | "panel" | "chip" | "send-now" | "command"; what: string; on: string | null } | { choice: string; words: string | null } | { feedback: { text: string; at: number; settled: "start" | "confirmed" | "corrected" | "completed" } };
  /** Played now, as a message of its own, rather than with the next message. */
  played: boolean;
  /** The message it was sent as, where it was played now. */
  message: string | null;
  /** The turn it is kept with; null while it waits. */
  turn: TurnId | null;
  at: number;
}
```

### `RequestsReply`

Requests, oldest first.

```ts
export interface RequestsReply {
  requests: RequestShown[];
}
```

### `RequestWithdrawnReply`

The request was withdrawn.

```ts
export interface RequestWithdrawnReply {
  withdrawn: true;
}
```

### `RestartState`

Where a restart onto RPE's app file on disk stands: nothing to restart onto, waiting for the turns and jobs running, restarting, needed and not made while `update.restart` is off, or needed and not possible, RPE having been started by hand.

```ts
export type RestartState = "none" | "waiting" | "restarting" | "off" | "by hand";
```

### `ResumePoint`

A whole answer of the lead's in the work, a point the work can go back to: its call (the lead's whole answers counted from 1), when it ended, and the tools it called.

```ts
export interface ResumePoint {
  call: number;
  at: number;
  tools: string[];
}
```

### `ResumeRefusal`

Why going on with a turn did not go on: nothing of the turn can be gone on with; it left the chat's path or a later run let it go; a run of its session is under way; no such point; a connection that names none of his.

```ts
export type ResumeRefusal = { refused: "none" } | { refused: "left" } | { refused: "running" } | { refused: "point"; call: number } | { refused: "connection"; connection: string };
```

### `ReviewCardReply`

A turn's one card: whether the turn was dropped with nothing saved (none of its changes stands then: each reads not applied, with no undo), its changes by lane, the questions asked on it (those waiting first), and, for a turn carried in, the cards the earlier engine kept for it.

```ts
export interface ReviewCardReply {
  turn: string;
  dropped: boolean;
  lanes: ({ lane: "story" | "engine"; changes: CardChange[] })[];
  questions: CardQuestion[];
  imported: { id: string; kind: string; at: number; data: JsonValue }[];
}
```

### `RevisionShown`

A revision of a past turn he asked for: its id, the attempt begun for it and the turn it revises, his words, where it stands (running, applied as a new swipe, its text waiting for him to paste, failed, or discarded), the text its run wrote, what of the turns after it no longer applies on top of it, the stretch applied again on it, the sessions its run told, the swipe Lumiverse added for it (its message, its place among the message's swipes, its date and the hash of the text Lumiverse stored; one at most, ever), why it failed or the refusal of its swipe whole, and when it began and last ended.

```ts
export interface RevisionShown {
  id: string;
  turn: TurnId;
  revises: TurnId;
  asked: string;
  status: "running" | "applied" | "paste" | "failed" | "discarded";
  text: string | null;
  notApplied: ({ change: number; turn: string; op: string; lane: "story" | "engine"; reports: { code: string; values?: { [key: string]: JsonValue } }[]; about: string[]; value: JsonValue })[];
  rebased: { from: string; to: string; turns: string[] } | null;
  told: string[];
  swipe: { message: string; index: number; date: number | null; hash: string } | null;
  error: string | null;
  created: number;
  ended: number | null;
}
```

### `RevisionsReply`

A chat's revisions of past turns, the newest first.

```ts
export interface RevisionsReply {
  revisions: RevisionShown[];
}
```

### `RuleFiring`

A rule that fired: which, from where, at what moment, on what, what it did, and what the agent did next.

```ts
export interface RuleFiring {
  rule: string;
  /** What the rule is called in a person's words, its file's title; absent where its file gives none, and it goes by its name. */
  title?: string;
  path: string;
  level: LayerLevel;
  moment: "stream" | "tool-call" | "tool-result" | "after-message" | "run-end" | "turn-start" | "run-start" | "before-compaction" | "interval";
  watched?: "text" | "thinking" | "reply" | "arguments" | "result";
  agent: AgentRef;
  callId?: string;
  tool?: string;
  matched?: string;
  fact?: { name: string; value: { count: number; names?: string[]; by?: { [key: string]: number }; namesBy?: { [key: string]: string[] }; rowGroups?: { [key: string]: string[][] }; fields?: { [key: string]: JsonValue } } };
  reminded?: "connection";
  action: "cut" | "remind" | "hold" | "follow-up" | "briefing" | "call";
  dropped?: string;
  then?: { did: "called"; tools: string[] } | { did: "wrote" } | { did: "released" } | { did: "ended" };
}
```

### `RulesAnswer`

What putting a rule set on the chat's world came to: whether the world has a new revision this chat moves to or the chat's rules were switched on, the id the Undo of the Upgrade takes (null where nothing was recorded), and the answer in words, one sentence each.

```ts
export interface RulesAnswer {
  made: boolean;
  undo: string | null;
  words: string[];
}
```

### `RulesAsk`

A rule set to put on a chat's world, by its id, and whether to only say what it would add and keep, with nothing changed.

```ts
export interface RulesAsk {
  rules: string;
  preview?: boolean;
}
```

### `RulesReply`

The rules of a chat's stack, or of the levels every chat shares.

```ts
export interface RulesReply {
  chat: string | null;
  rules: RuleView[];
}
```

### `RuleSwitch`

On or off, at which level, and the chat for the chat's level.

```ts
export interface RuleSwitch {
  on: boolean;
  level: "chat" | "global";
  chat?: string;
}
```

### `RuleSwitched`

The rule as it stands after the switch.

```ts
export interface RuleSwitched {
  rule: RuleView;
}
```

### `RuleTest`

A rule run against a past turn: whether it would have fired, and each firing with what matched.

```ts
export interface RuleTest {
  rule: string;
  turn: string;
  fired: boolean;
  firings: RuleFiring[];
}
```

### `RuleTestAsk`

The past turn to run the rule against.

```ts
export interface RuleTestAsk {
  turn: string;
}
```

### `RuleView`

A rule as the Rules page lists it: where it is, whom it is for, how it is triggered, a command rule's command and where its switch stands, whether it is in force and why not, and the farther files it replaces.

```ts
export interface RuleView {
  name: string;
  /** What the rule is called in a person's words, its file's title; absent where its file gives none. */
  title?: string;
  path: string;
  level: LayerLevel;
  description: string;
  agents: "all" | string[];
  trigger?: "always" | "pattern" | "question" | "moment" | "command" | "interval";
  command?: { runs: string; state: "on" | "waiting" | "off" };
  inForce: boolean;
  why?: "off" | "needs" | "example" | "broken" | "judge";
  judge?: "part" | "yes" | "connection";
  classifier?: "part" | "connection" | "classifies_none" | "unknown_model";
  replaces: { level: LayerLevel; path: string }[];
  /** The skills whose whole text follows the rule's own, by name; absent where it names none. */
  skills?: string[];
}
```

### `RunOutcome`

How a run ended, whether a reply was released, the limit or the failure, and what every agent of it spent.

```ts
export interface RunOutcome {
  status: "released" | "no-reply" | "stopped" | "limit" | "failed";
  released: boolean;
  limit?: LimitHit;
  error?: { code: "no-reply" | "limit" | "provider" | "stopped" | "failed" | "no-definition" | "no-tags" | "hook" | "resume" | "closed"; resume?: ResumeRefusal; hook?: string; limit?: LimitHit; detail?: string; agent?: string; text?: string; broke?: { failure: CallFailureKind; tries: number; category?: string; connection?: string } };
  usage: Usage;
}
```

### `RunScope`

Where a run's work happens: a chat's, or that of a job of no chat.

```ts
export type RunScope = Scope | UserSessionScope;
```

### `RunShown`

One run of a turn: its first, or a continue of it, which runs the turn again under a run id of its own; or a Settle now run on it.

```ts
export interface RunShown {
  /** RPE's own id for it. */
  id: string;
  /** RPH's own id for it, which its trace records carry as their `run`; null before its first record. */
  run: string | null;
  /** Its place among the turn's runs, from 1. */
  nth: number;
  kind: TurnRunKind;
  status: TurnState;
  /** The message its request named: the one a new reply is written into, the reply a swipe or a regenerate writes again, or the one a continue's tag named for it to go on, a first word only. A continue is tied where Lumiverse's end names the message, the turn's `message`: where the two differ, the tag had named another; where this is null, the message was learned at the end. */
  target: string | null;
  /** A continue's own turn, which held what it changed until Lumiverse's end decided its turn, and whose folder holds its files (its requests among them): the turn id its files are read under. Null for any other run. */
  held: string | null;
  /** A continue's own intent record, kept with its run, never over the intent record of the turn it extended (the turn's `intent`). Null for any other run, whose intent record is its turn's. */
  intentRecord: string | null;
  timings: TurnMoments;
  usage: Usage;
  /** True when this run's usage row was recorded before money was stored. */
  preBuildUsage?: true;
  /** What this run sent to the chat. */
  reply: ReplySoFar;
  /** What Lumiverse saved for it where that is not what was released (beyond the prefill in front and a continue's join): the saved text whole, beside `reply`; null where it is the same, or nothing is saved yet. */
  saved: string | null;
  /** Why the reply failed, when it did. */
  error: { code: "no-reply" | "limit" | "provider" | "stopped" | "failed" | "no-definition" | "no-tags" | "hook" | "resume" | "closed"; resume?: ResumeRefusal; hook?: string; limit?: LimitHit; detail?: string; agent?: string; text?: string; broke?: { failure: CallFailureKind; tries: number; category?: string; connection?: string } } | null;
  /** What stopped it where it stood; null for neither a limit nor the hold. */
  stoppedBy: StoppedBy | null;
  /** What went out as its reply is the Author's last plain text, sent by the setting `reply.lastText` in place of the error line. */
  lastText: boolean;
  /** What its lead was not given of its prompt and its briefing, each told in its briefing; none when it was given all. */
  notGiven: NotGiven[];
  /** Its own trace records, numbered from 1 within the run, as far as the read reaches (the turn's `trace`). */
  trace: TraceRecord[];
  /** The files of the turn's folder that hold its model calls' requests as sent, where the harness kept them: by agent and call, each named by its path below the folder. */
  requests: { agent: string; definition: string; call: number; file: string }[];
}
```

### `RunSource`

Where one of what an agent runs on comes from: a connection given outright; a key of the agent's files; a profile; its connection's effort setting; its own setting or definition header; the user's default connection; the connection's own model or effort; or the provider's own.

```ts
export type RunSource = { by: "given" } | { by: "key"; source: DefinitionKeySource; ours: boolean } | { by: "setting" } | { by: "profile"; profile: string; selector: string; section?: string; path?: string; line?: number } | { by: "connection-setting" } | { by: "definition" } | { by: "default" } | { by: "connection" } | { by: "provider" };
```

### `RunUsage`

What a run spent, in all, by agent, and by what its agents' calls were for (an agent whose start named none counts in no operation; absent for a run kept before RPH split them).

```ts
export interface RunUsage {
  run: string;
  total: Usage;
  agents: { agent: AgentRef; usage: Usage }[];
  operations?: { operation: AgentOperation; usage: Usage }[];
}
```

### `RunView`

A run currently live in RPH: its scope, kind, agents, start time, hold state, working standing sessions, and what it waits on while carry or database access settles.

```ts
export interface RunView {
  run: string;
  scope: RunScope;
  what: "turn" | "job" | "talk" | "stretch";
  agents: AgentRef[];
  started: number;
  held: boolean;
  sessions: SessionAtWork[];
  waiting?: RunWait;
  generation?: string;
  rev?: string;
  asking?: PlayerAsk[];
  holds?: HoldReason[];
  waits?: WaitRecord[];
}
```

### `RunWait`

What a run waits on now: the carry of its chat's earlier databases (`carry`), or another process reading its chat's database (`held`), and since when it waits.

```ts
export type RunWait = { on: "carry"; since: number; root: string; of: number; done: number; bytes: number } | { on: "held"; since: number };
```

### `Sampling`

Sampling by its usual names, as a preset sets it; each one absent is the connection's own.

```ts
export interface Sampling {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  min_p?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  repetition_penalty?: number;
  seed?: number;
  stop?: string[];
}
```

### `SaveConnection`

A connection to save, and its key: left out keeps the key there is, null takes it away.

```ts
export interface SaveConnection {
  connection: ConnectionInput;
  key?: string | null;
}
```

### `Scope`

Where work is: the user, the chat, the session, and the turn where it belongs to one.

```ts
export interface Scope {
  user: string;
  chat: string;
  session: string;
  turn?: string;
}
```

### `ScopeRef`

The path and epoch of one execution.

```ts
export interface ScopeRef {
  space: string;
  branch: string;
  epoch: string;
  reality?: string;
  scene?: string;
  input?: string;
  turn?: string;
  attempt?: string;
  take?: string;
}
```

### `SeatUnkept`

Why a session's database could not be opened or carried, as a code and its data.

```ts
export interface SeatUnkept {
  code: "seat_copy_failed" | "seat_behind" | "seat_migration_refused" | "seat_unopened" | "seat_uncarried" | "seat_changed_in_copy" | "seat_carry_pending" | "seat_held" | "seat_carried_in_part";
  path?: string;
  to?: string;
  version?: number;
  current?: number;
  cause?: string;
  lines?: { [key: string]: number };
}
```

### `SentItem`

One item an agent was handed as it started: its name, its size in tokens by RPH's own estimate, and who chose it: its definition's given, the call that started it, a file pinned for it, its definition's opening, or an item given again as a message continues the agent, its text having changed.

```ts
export interface SentItem {
  name: string;
  tokens: number;
  from: "definition" | "caller" | "pin" | "opening" | "again";
}
```

### `ServerSignInStart`

What starting an MCP server sign-in came to: renewed at once, waiting on origins whose mcp-sign-in switch is not on, or an open flow with the authorization address to open and the redirect URI.

```ts
export type ServerSignInStart = { signedIn: true } | { waits: string[] } | { flow: string; url: string; redirect: string };
```

### `ServerSignInState`

Where signing in to an MCP server stands: whether a sign-in is needed, whether signed in, until when tokens hold, any open flow, why the last flow ended without signing in, and each origin its sign-in calls with that origin's switch state.

```ts
export interface ServerSignInState {
  needed: boolean;
  signedIn: boolean;
  until: number | null;
  flow: string | null;
  ended: string | null;
  calls: ({ origin: string; state: "on" | "waiting" | "off" })[];
}
```

### `ServiceHow`

How RPE runs now: under its service (the unit's name) or started by hand, since when, the addresses it listens on, the build it runs, whether its service put the known-good copy back, where a restart stands, the memory it holds, and the room an update needs.

```ts
export interface ServiceHow {
  /** Under RPE's own service unit, which starts it again when it exits, or started by hand, which nothing starts again. */
  runs: "service" | "by hand";
  /** The service unit's name, where it runs as one. */
  unit: string | null;
  /** When this process started, in milliseconds since 1970. */
  since: number;
  /** The addresses it answers on: the one set for it, and this machine's loopback, which its extension reaches it by. */
  listens: string[];
  /** The build this process runs. */
  build: string;
  /** What the service's pre-start step did when a build swapped in did not come up, in words; null where it did nothing. */
  fellBack: string | null;
  restart: RestartState;
  memory: ServiceMemory;
  /** The room an update needs on the data folder's disk, and what it has free now. */
  room: UpdateRoom;
}
```

### `ServiceLog`

RPE's own newest log lines.

```ts
export interface ServiceLog {
  lines: ({ at: number; level: "debug" | "info" | "warn" | "error"; message: string; area: string | null; chat: string | null; turn: string | null; job: string | null; fields: JsonValue })[];
  /** How many lines RPE keeps at most (`service.logLines`). */
  kept: number;
}
```

### `ServiceMemory`

What RPE holds now, in bytes: the process's own figures, its highest resident size, its worker threads, what RPE and its harness keep that can grow with play, by name, and what the kernel counts against its service's limit with that limit.

```ts
export interface ServiceMemory {
  /** The process's resident size now: what it holds in the machine's memory. */
  holds: number;
  /** The engine's heap: what its objects take, and the heap's whole size with its free room. */
  heap: { used: number; total: number };
  /** What the heap's objects own outside it: the text of long strings and the bytes of buffers. */
  outside: number;
  /** Of what is outside the heap, the bytes of buffers. */
  buffers: number;
  /** What the allocator outside the heap holds from the system, freed memory it has not given back yet among it. */
  allocator: number;
  /** The most it has held since it started. */
  peak: number;
  /** Worker threads running now, each a runtime of its own (about 40 MB in the built app); one with nothing to do ends after workers.idleSeconds. */
  threads: number;
  /** What RPE and its harness keep in memory that can grow with play, each by its name: how many, and the characters of text they hold where that is counted (null where it is not). */
  kept: KeptCount[];
  /** What the kernel counts against the service's limit now and at its highest (it takes in the pages of the files RPE wrote that the system keeps in memory, which it gives back before the limit is reached), and the limit, the unit's MemoryMax (null: none); null where RPE does not run as a service, or the count cannot be read. */
  service: { holds: number; peak: number | null; limit: number | null } | null;
}
```

### `ServiceTimings`

Each part of a turn and how long it took across the latest turns.

```ts
export interface ServiceTimings {
  /** How many turns were taken in. */
  turns: number;
  parts: { part: string; turns: number; median: number; slowest: number; latest: number }[];
}
```

### `Session`

A session of RPE's web app: its token, which a browser keeps in place of the printed token, when it ends, and whose it is. After a sign-in by password, the Lumiverse session token too: a client that keeps one (the command line) keeps it as its own; RPE ends it through the door when this session signs out.

```ts
export interface Session {
  /** The session's token: given as the bearer of every call, and traded again for a new one before it ends. */
  session: string;
  /** When it ends, epoch milliseconds. */
  ends: number;
  /** The Lumiverse user it is of. */
  user: string;
  /** Lumiverse's own session, made by a sign-in by password, handed back; a page need not keep it, since its sign-out ends it. */
  lumiverse?: { token: string; username: string };
}
```

### `SessionAtWork`

A standing session working in a run now: its key, agent handle, lane, tier, current state, stretch id, and when its stretch began.

```ts
export interface SessionAtWork {
  key: string;
  agent: string;
  agentLane?: string;
  tier?: string;
  state: "working" | "waiting" | "listening" | "paused";
  stretch: string;
  since: number;
}
```

### `SessionClosed`

A session he closed: the session as it now stands, the scene of the story record closed with it, and the id of his change that closed the scene, which his Undo takes (both null where the record held no scene open).

```ts
export interface SessionClosed {
  session: SessionShown;
  scene: string | null;
  change: number | null;
}
```

### `SessionCompactAnswer`

What asking for a compaction came to: the session as it now stands, whether a compaction is now waiting for its next turn (no when the session holds too few turns without a summary), the session's turns, how many of its newest turns a summary never stands for, and the answer in words, which says what is so: that it is asked for, was asked for already, or that there is nothing to compact yet and why.

```ts
export interface SessionCompactAnswer {
  session: SessionShown;
  asked: boolean;
  turns: number;
  kept: number;
  words: string;
}
```

### `SessionCompactions`

A session's compactions after one was undone, in the order written.

```ts
export interface SessionCompactions {
  compactions: CompactionShown[];
}
```

### `SessionControlled`

Whether his press took: false where the session was held already (pause), was not held (let go), had no stretch at work (stop), or is not one of the chat's.

```ts
export interface SessionControlled {
  done: boolean;
  receipt?: CommandReceipt;
}
```

### `SessionControlReply`

Outcome of pausing, resuming, or stopping a standing session.

```ts
export interface SessionControlReply {
  key: string;
  displayName: string;
  done: boolean;
}
```

### `SessionLetGoAsk`

Let named items of a standing session's window go, or hand off to a fresh window with a note (zero model calls).

```ts
export interface SessionLetGoAsk {
  names?: string[];
  handoff?: boolean;
  note?: string;
  why?: string;
}
```

### `SessionLetGoReply`

Outcome of letting items go or handing off a standing session's window.

```ts
export interface SessionLetGoReply {
  ok: boolean;
  key: string;
  displayName: string;
  action: "let_go" | "handoff";
  names?: string[];
  kept?: string[];
  tokens?: number;
  why?: string;
  name?: string;
}
```

### `SessionOne`

A session as it now stands.

```ts
export interface SessionOne {
  session: SessionShown;
}
```

### `SessionPauseAsk`

Pause a standing session, or let it go on (`go: true`).

```ts
export interface SessionPauseAsk {
  go?: boolean;
}
```

### `SessionRead`

One session with what its next turn would carry in the mode asked for (block 3 as it would go; empty where it would carry nothing) and each of its compactions in the order written.

```ts
export interface SessionRead {
  session: SessionShown;
  carry: CarryMode;
  carried: string;
  compactions: CompactionShown[];
}
```

### `SessionReopenAsk`

His Undo of a close: the change the close answered with, taken back, so the scene stands open again with its session.

```ts
export interface SessionReopenAsk {
  change?: number;
}
```

### `SessionReply`

Whose the page's credential is; what it is, a session (renewed while a page is open) or the web key; when it runs out (epoch milliseconds; null: it has no end); and the web key in force, made when and ending when (null: no end), none where none is made.

```ts
export interface SessionReply {
  user: string;
  holds: "session" | "web key";
  ends: number | null;
  webKey: { made: number; ends: number | null } | null;
}
```

### `SessionSayAsk`

The user's word to one standing session.

```ts
export interface SessionSayAsk {
  text: string;
  wake?: boolean;
  urgent?: boolean;
}
```

### `SessionSayReply`

What became of the user's word to a standing session.

```ts
export interface SessionSayReply {
  key: string;
  displayName: string;
  became: "at-work" | "inbox" | "woken" | "window" | null;
}
```

### `SessionShown`

A session as the Sessions page shows it: a scene's, a sub-agent's run, a job's run, a talk thread, or a standing session of the chat (its root, keyed by what it plays); open or closed, the turn that closed it (for his own close, the chat's newest turn when he closed it), when it was closed and what closed it (you, a turn's scene change, RPE's own close, the end of its run or of its job), a compaction asked for that waits for its next turn, and, for a scene's, the id of the story record's scene it was opened for.

```ts
export interface SessionShown {
  id: string;
  user: string;
  chat: string;
  kind: "scene" | "agent" | "job" | "talk" | "standing";
  /** For a standing session: its key (character:c-12, gm). */
  key?: string;
  parent?: { session?: string; turn?: string; agent: string; call: string } | { owner: true };
  agent?: string;
  offPath?: true;
  state: "open" | "closed";
  opened: number;
  closedBy?: string;
  by?: "user";
  closedAt?: number;
  closedHow?: "user" | "turn" | "host" | "run" | "job";
  from?: { chat: string; session: string; turn: string };
  live?: true;
  unkept?: SeatUnkept;
  turns: number;
  compactAsked?: true;
  held?: { hook: string; reason: string };
  hooked?: string;
  scene?: string;
  /** Human-readable name for a standing session: the played person's name, Your character's understudy, or the lane's canonical name. */
  displayName?: string;
  /** Cast character id for linking to the person's sheet. */
  characterId?: string;
  /** True when this session plays the user's own character. */
  isUnderstudy?: boolean;
}
```

### `SessionTidyAsk`

Ask a standing session to put itself in order (ask or hand), or preview what it would do.

```ts
export interface SessionTidyAsk {
  how?: "ask" | "hand";
  preview?: boolean;
}
```

### `SessionTidyReply`

Preview or result of putting one standing session in order.

```ts
export interface SessionTidyReply {
  preview: boolean;
  how: "ask" | "hand";
  key: string;
  displayName: string;
  role: "person" | "head" | "author";
  tokens?: number;
  tellTokens?: number | null;
  largest?: { name: string; what: string; tokens: number }[];
  handItems?: string[];
  handPieces?: string[];
  handTokens?: number;
  handMode?: "let_go" | "handoff" | "none";
  calls?: number;
  estimatedTokens?: number;
  action?: "let_go" | "handoff" | "tidy" | "none";
  names?: string[];
  became?: "at-work" | "inbox" | "woken" | "window" | null;
  purpose?: "tidy";
}
```

### `SessionTurnRow`

A turn played in a session: its number on the chat's path (none where it left the path), when RPE received it, and the runs of RPE's that ran in this session on it, oldest first.

```ts
export interface SessionTurnRow {
  turn: TurnId;
  n: number | null;
  at: number;
  runs: string[];
}
```

### `SessionUncompactAsk`

A compaction to undo, by its id.

```ts
export interface SessionUncompactAsk {
  id: string;
}
```

### `SetFor`

What a setting set for one connection, one agent, one row of a profile, one standing session or one tool at a time is set for here: a connection, an agent definition, a profile's row, a session or a tool; the name, id or key its key writes; the name the page shows; whether one is in force now by that name; and, for a key with more than one name, each name in turn.

```ts
export interface SetFor {
  kind: "connection" | "definition" | "profile" | "standing" | "tool";
  key: string;
  name: string;
  known: boolean;
  names?: string[];
}
```

### `SettingsCarry`

Carries per-agent keys still set in a level's config file into the agents' own files or profile folders: every carriable key of the chat's levels (or global levels when `chat` is omitted), or one specific `level` and/or `key`.

```ts
export interface SettingsCarry {
  chat?: string | null;
  level?: LayerLevel;
  key?: string;
}
```

### `SettingsReply`

Each section of the page in order with one line on it; each level's config file, farthest first, with what is wrong with one that cannot be read (its settings are then passed over); every setting; any per-agent keys set in a config file where they are no longer read; and the install's facts.

```ts
export interface SettingsReply {
  chat: string | null;
  sections: { title: string; about: string }[];
  files: ({ level: LayerLevel; file: string; problem: string | null })[];
  settings: SettingView[];
  unread: UnreadSetting[];
  facts: InstallFact[];
}
```

### `SettingsValues`

The values in force of the settings whose keys begin with what was asked, by key, and the install's facts: what a page reads of its own settings, without the rest of each setting.

```ts
export interface SettingsValues {
  values: { [key: string]: JsonValue };
  facts: InstallFact[];
}
```

### `SettingsWrite`

A key written at a level, a chat's or a character's naming the chat (a character's: any chat of that character; left out or null: no chat): its value, null to take the key away at that level, or `none: true` to set `~`.

```ts
export interface SettingsWrite {
  level: LayerLevel;
  chat?: string | null;
  key: string;
  value?: JsonValue;
  none?: boolean;
}
```

### `SettingsWriteMany`

Many keys written at one level in one write of its config file, a chat's or a character's naming the chat (a character's: any chat of that character): each key with its value (null sets `~`), or `remove: true` to take the key away at that level. Each value is checked as one write is; all are written, or none.

```ts
export interface SettingsWriteMany {
  level: LayerLevel;
  chat?: string | null;
  writes: ({ key: string; value: JsonValue | null; remove?: true })[];
}
```

### `SettingTakes`

One of RPH's shapes of a value: a whole number, at least `least` and at most `most` where it has one; a number, at least `least` where it has one and at most `most` where it has one; one of `values`; yes or no; a line of text that is not blank; a list of names; or a mapping of names, each to one of `values`.

```ts
export type SettingTakes = { type: "whole"; least: number; most?: number } | { type: "number"; least?: number; most?: number } | { type: "oneOf"; values: readonly string[] } | { type: "yesNo" } | { type: "text" } | { type: "texts" } | { type: "choices"; values: readonly string[] };
```

### `SettingView`

A setting as the Settings page shows it.

```ts
export interface SettingView {
  /** As a config file writes it; one set for a connection or an agent names it. */
  key: string;
  /** The key as declared, with `<connection>`, `<definition>`, `<profile>`, `<selector>` or `<key>` where it names one: the same for every connection's, agent's or profile's row. */
  pattern: string;
  /** What the page calls it. */
  name: string;
  /** One line on what it does. */
  about: string;
  /** The section of the page it is shown in. */
  section: string;
  /** The group within its section, in plain words. */
  group: string;
  /** The unit a number is in (ms, seconds, bytes, tokens…), from the end of its key; null for a count and for anything not a number. */
  unit: string | null;
  /** When a change to it is in force. */
  effect: Effect;
  /** The same, in words: at its next use, from the next turn, from RPE's next start. */
  effectWords: string;
  /** Its row of Appendix D.1; null for a value beyond D.1, listed for the owner's approval. */
  row: string | null;
  /** The value in force; for a setting every level of which applies, all of theirs together. */
  value: JsonValue;
  default: JsonValue;
  /** The level whose file decides the value in force; null where no file does, and the default holds. */
  from: LayerLevel | null;
  /** That level's file, as the Files page names it. */
  file: string | null;
  /** What each level's file sets, farthest first; a level that sets nothing is left out. */
  set: { level: LayerLevel; file: string; value: JsonValue }[];
  /** Every level's value applies, not the nearest alone. */
  joined: boolean;
  takes: Takes;
  /** What it takes, in words. */
  takesWords: string;
  /** Plain-word labels for each choice of a oneOf setting, by value. */
  values?: { [key: string]: string };
  /** What no value means, where the default is none or `~` may be set. */
  none: string | null;
  /** What holds where no level sets it, where that is not what `~` means: a definition's own value for one set per agent. */
  unset: string | null;
  /** `~` may be set (`none: true` in a write). */
  orNone: boolean;
  /** The levels it may be set at here. */
  levels: LayerLevel[];
  /** For one set per connection, per agent, per profile's row or per standing session, what this one is for. */
  setFor?: SetFor;
  /** The lines the page shows while a value passes what is usual. */
  advice: Advice[];
  /** A value a file sets that the setting does not take, and why: the default holds in its place. */
  passed: { value: JsonValue; why: string } | null;
}
```

### `SettledFile`

A file of the user's whose update he settled since the last update (took it into his file, kept his as it is, or wrote it as he settled it), as RPE keeps it: where it is, and when. One that is gone since is not listed.

```ts
export interface SettledFile {
  /** Its path in the view of the chat that holds it, as the file routes take it. */
  path: string;
  level: "global" | "character" | "chat";
  /** A chat whose view names the file by `path`; null for a file of every chat. */
  chat: string | null;
  /** Every chat whose view holds the file: none for a file of every chat. */
  chats: string[];
  /** The folder of the character (or group) its level is or sits in; null for a file of every chat. */
  character: string | null;
  /** For a chat's own file, the chat's folder; null otherwise. */
  folder: string | null;
  /** When he settled it, epoch milliseconds. */
  at: number;
}
```

### `SettleReply`

The newest turn, and the Settle now run begun on it.

```ts
export interface SettleReply {
  turn: TurnId;
  run: string;
}
```

### `SheetSettings`

A character's sheet's settings in the chat, kept outside turns (a swipe changes none): `line`, whether its own words may go out as the reply (false where none is set); `offscreen`, how it is played off-screen (null: as its casting's dial says).

```ts
export interface SheetSettings {
  line: boolean;
  offscreen: OffscreenMode | null;
}
```

### `SheetSettingsAsk`

The owner sets settings of a character's sheet in this chat: `line` true or false, `offscreen` one of the modes; null takes a setting back (`line` to false, `offscreen` to its casting's dial); left out, a setting stands as it is. A chat branched from this one after keeps them; the chat it was branched from does not see them.

```ts
export interface SheetSettingsAsk {
  line?: boolean | null;
  offscreen?: OffscreenMode | null;
}
```

### `SheetSettingsEdited`

What setting a sheet's settings did: whether anything changed, the settings now, and what it left as it was, in the cast's words. A change is told to the Author in the next briefing.

```ts
export interface SheetSettingsEdited {
  /** False when the settings already stood so. */
  changed: boolean;
  line: boolean;
  offscreen: OffscreenMode | null;
  notes: string[];
}
```

### `SignInStart`

A sign-in started: its flow, the address the user opens to sign in, what he pastes back (or null when the flow finishes by itself), any device code to enter, and what to know first.

```ts
export interface SignInStart {
  flow: string;
  url: string;
  paste: "code" | "address" | null;
  code?: string;
  note: string;
}
```

### `SignInState`

Where a provider's sign-in stands: signed in or not, until when its token holds (RPH renews it when a call needs it), the flow open for it, and why its last flow ended without signing in.

```ts
export interface SignInState {
  provider: string;
  signedIn: boolean;
  until: number | null;
  flow: string | null;
  ended: string | null;
}
```

### `SkillLayBody`

Lays a skill before everyone who plays, leads, settles, tells or reads people (`always` in `_tier.cast`, `director`, `co-writer`, `narrator`, `editor`, and `listed` in `_all`, at `level`).

```ts
export interface SkillLayBody {
  chat?: string | null;
  level: "global" | "character" | "chat";
  skill: string;
}
```

### `SkillLayReply`

Files written by laying a skill before the cast.

```ts
export interface SkillLayReply {
  skill: string;
  level: LayerLevel;
  files: string[];
}
```

### `SkillMode`

How a skill stands before an agent: not shown and not loaded (`off`), in its list of skills (`listed`), a few lines of it in every call and its whole text on load (`brief`), its whole text in the agent's opening (`always`), or loaded by name or put before it by a rule (`when`).

```ts
export type SkillMode = "off" | "listed" | "always" | "when" | "brief";
```

### `SliceKind`

A slice's kind, from the prompt map's fixed list.

```ts
export type SliceKind = "instructions" | "style" | "character" | "persona" | "world" | "note" | "lore" | "history" | "other";
```

### `SourceAsk`

The owner binds a source to a character, says again which side of it a bound source defines (`defines`; null: none), or takes the binding away (`drop`). A card, a persona, a memory entity or a lore entry Lumiverse does not hold is refused.

```ts
export interface SourceAsk {
  kind: SourceBindingKind;
  ref: string;
  defines?: string | null;
  drop?: boolean;
}
```

### `SourceBindingKind`

What a source bound to a character points at.

```ts
export type SourceBindingKind = "card" | "persona" | "entry" | "memory";
```

### `SourceBindingRow`

A source bound to the character, as recorded (the text stays in Lumiverse), with its title as Lumiverse holds it now and how it stands against the base.

```ts
export interface SourceBindingRow {
  kind: SourceBindingKind;
  ref: string;
  /** Which side of the character it defines, in the binder's words. */
  defines: string | null;
  created: number;
  /** Its name or title in Lumiverse now; null when gone or unread. */
  title: string | null;
  state: SourceFreshness;
}
```

### `SourceFreshness`

A bound source read now in Lumiverse against the base: current; changed since the base was last drawn from it; unseen (bound after, or never drawn from); gone from Lumiverse; or unread (Lumiverse could not be asked).

```ts
export type SourceFreshness = "current" | "changed" | "unseen" | "gone" | "unread";
```

### `Span`

A stretch of a model's own writing, in milliseconds since 1970: from its first token to its last; `to` null while it began and has not ended (a run stopped inside it).

```ts
export interface Span {
  from: number;
  to: number | null;
}
```

### `SplitOverrideChoice`

One header line of a whole-file definition overridden by a profile or a connection's effort setting in some chat: carried only on the user's explicit choice, warning that as a key it stands over both.

```ts
export interface SplitOverrideChoice {
  key: "connection" | "effort";
  field: "model" | "effort";
  value: string;
  chats: string[];
  by: "profile" | "connection-effort" | "both";
  warning: string;
}
```

### `StackHandedRow`

One thing an agent is handed whole at the start of each of its runs, after its stack: a name its definition lists in `given:`, or a file pinned for it; for a pin, the file as the view holds it now, or why nothing is handed.

```ts
export interface StackHandedRow {
  /** Why it is handed: its definition names it in `given:`, or a file is pinned for the agent in a level's config. */
  from: "definition" | "pin";
  /** What is handed: the name its definition lists, or the file as the pin writes its path. */
  ref: string;
  /** For a pin: the level whose config holds it. */
  pinnedAt?: LayerLevel;
  /** For a pin whose file is in the view: its path there. */
  path?: string;
  /** For a pin whose file is in the view: the level the file is at. */
  level?: LayerLevel;
  /** For a pin whose file is in the view: its whole text, as the agent is handed it. */
  text?: string;
  /** For a pin whose file is not a file in the view: why the agent is handed nothing for it. */
  problem?: string;
}
```

### `StackPartKind`

What a part of an agent's stack is: its definition, an instruction file, an always-on rule, the reply contract, a family's guide, a held tool's description, the skills' index, what `opening:` names (`given`), the workflows' index (`workflows`), or a workflow the briefing is handed whole for the situations it names (`workflow`).

```ts
export type StackPartKind = "definition" | "instruction" | "rule" | "contract" | "guide" | "description" | "skills" | "given" | "workflows" | "workflow";
```

### `StackPartRow`

One part of an agent's stack: its kind, which part, the file it came from, its level, whether it sits in the opening block or comes with the briefing, its text, and the situations that hand it to the briefing; a part left out is listed with why.

```ts
export interface StackPartRow {
  /** What the part is. */
  kind: StackPartKind;
  /** Its name as `stack.off` lists name it (a workflow's `workflows/<name>`); for `given`, the item as `opening:` writes it. */
  part: string;
  /** The file it came from; for a part left out as `missing`, where it would be; for `given`, the definition that names it. */
  path: string;
  level: LayerLevel;
  /** SHA-256 of the file (for `given`, of its text), lower-case hex; absent for a part left out as `missing`. */
  hash?: string;
  /** Where it sits, or for a part left out, where it would. */
  where: "opening" | "briefing";
  /** Why it is left out; absent for a part in the stack. */
  left?: "missing" | "off" | "empty" | "broken" | "needs";
  /** Its text as the agent gets it; absent when left out, and for `given` outside a session. */
  text?: string;
  /** For a part the briefing is handed: the situations that add it (a workflow's own `situations:` among them). */
  situations?: string[];
}
```

### `StackReply`

The exact stack an agent gets in the chat, part by part in order, each with the file it comes from, its level, and whether it sits in the opening block or comes with the briefing; a part left out is listed with why. After it, what the agent is handed whole at the start of each run, in the order it is handed: what its definition lists in `given:`, then each file pinned for it, each with why it is there.

```ts
export interface StackReply {
  agent: string;
  parts: StackPartRow[];
  handed: StackHandedRow[];
}
```

### `StagePerson`

Someone on stage at a turn, by the name the stage gives; the character the cast holds by that name (null: it holds none) with its casting; the perceptions of that turn it has, by id, struck ones left out: none listed is a gap on a turn RPE played; of those, the ones its own agent has not taken in; and, on a turn a migration carried, the old mind files carried with that character.

```ts
export interface StagePerson {
  name: string;
  /** The cast's character of that name; null where the cast holds none. */
  character: string | null;
  /** Its casting in force at the turn; null: none. */
  casting: CastRole | null;
  perceptions: string[];
  /** Of its perceptions of that turn, those its own agent has not taken in as the chat stands now (no memory, mind entry or relationship of its own names them, and it has not said they leave nothing to remember), by id. */
  untaken: string[];
  /** On a turn a migration carried: the old mind files carried with the character, by name (`minds` for the older minds pack's notes), each with whether it is marked filed; none on a turn RPE played. */
  files: { name: string; filed: boolean }[];
}
```

### `StageReading`

How a turn's stage was read: from the open scene's own list of who is in it, as the Author recorded it (scene), from who the state places where the owner's character stands when no scene was recorded (owner), or not recorded at all (none).

```ts
export type StageReading = "scene" | "owner" | "none";
```

### `StageTurn`

One turn of the perception record: who was on stage, how the stage was read, and each one's perceptions of that turn or none; for a turn a migration carried, that the previous build played it, which owes no perception of RPE's, and the mind files carried with each.

```ts
export interface StageTurn {
  turn: TurnId;
  /** That turn's reply on the chat's path, from 0; null where it is on none. */
  message: number | null;
  /** True for a turn a migration carried, which the previous build played: it owes no perception, and what its characters took from it is in the mind files carried with them. */
  carried: boolean;
  read: StageReading;
  people: StagePerson[];
}
```

### `StandingHoldingReply`

What one standing session currently holds in its window, largest first.

```ts
export interface StandingHoldingReply {
  key: string;
  displayName: string;
  characterId?: string;
  isUnderstudy?: boolean;
  tokens: number;
  count: number;
  tellTokens?: number;
  atWork: boolean;
  on?: string;
  lastTidyAt?: number;
  items: HeldWindowItemShown[];
}
```

### `StandingKept`

A standing session of a chat, as the Storage page lists it: its folder and what it holds (its database apart), and what RPH says of it, each null where RPH lists no session of that folder. It lives as long as its chat.

```ts
export interface StandingKept {
  /** Its session's id, its folder's name. */
  session: string;
  /** Its folder, as a path of the chat's view. */
  path: string;
  files: number;
  /** All its folder holds: its database, the folders of the turns its stretches ran in, its scenes' windows. */
  bytes: number;
  /** Its database, with the log and shared memory beside it. */
  database: number;
  /** Its key (character:c-12, gm). */
  key: string | null;
  definition: string | null;
  /** The id of whom it plays. */
  plays: string | null;
  /** Whether it is at work now. */
  state: "idle" | "working" | "waiting" | "listening" | "paused" | null;
  /** How many stretches it has worked. */
  stretches: number | null;
  /** Its newest stretch on the chat's line that has ended: the turn it is recorded under, how it ended, when it began and ended. */
  last: { turn: string; status: string; began: number; ended: number | null } | null;
  /** Words said to it that no stretch took yet, on the chat's line: those that wake it, and those that wait for its next stretch. */
  waiting: { words: number; payloads: number } | null;
}
```

### `StandingSessionsReply`

The chat's standing sessions ordered people first, then heads, the Author last.

```ts
export interface StandingSessionsReply {
  sessions: StandingSessionSummary[];
}
```

### `StandingSessionSummary`

One standing session of a chat for the Sessions page: human display name, sheet link, current activity, token size, tell threshold, largest items, and last tidy time.

```ts
export interface StandingSessionSummary {
  key: string;
  session: string;
  definition: string;
  plays?: string;
  displayName: string;
  characterId?: string;
  isUnderstudy?: boolean;
  role: "person" | "head" | "author";
  state: "idle" | "working" | "waiting" | "listening" | "paused";
  atWork: boolean;
  doing: string | null;
  tokens: number;
  tellTokens: number | null;
  largest: ({ name: string; kind: string; what: string; tokens: number; state: "carried" | "let_go" | "at_hand" })[];
  lastTidyAt: number | null;
  stretches: number;
  waiting: { words: number; payloads: number };
}
```

### `StandingShown`

A standing session of the chat as Live shows it: as its records say it stands (its definition, what it plays, its human display name and Cast sheet link, how many stretches, its last that ended, the words that wait for its next), and, while a stretch of it works in a run going on, that run and where the stretch stands.

```ts
export interface StandingShown {
  key: string;
  /** Its root session's id. */
  session: string;
  definition: string;
  /** The host's id of the character or group it plays. */
  plays?: string;
  state: "idle" | "working" | "waiting" | "listening" | "paused";
  /** Stretches recorded, on every line. */
  stretches: number;
  /** Its newest stretch on the chat's line at its head that has ended, whole. */
  last?: { stretch: string; turn: string; job?: string; status: StretchStatus; began: number; ended?: number; usage: Usage; words: string; error?: string };
  /** The tokens of its own work at that stretch's last request, and its model's window (null: not known). */
  window?: { tokens: number; of: number | null };
  /** Words no stretch took that stand on the chat's line at its head. */
  waiting: { words: number; payloads: number };
  live?: true;
  /** The last open of its database that failed, as the code and its data. */
  unkept?: SeatUnkept;
  /** Human-readable name: the played person's name, Your character's understudy, or the lane's canonical name. */
  displayName?: string;
  /** Cast character id for linking to the person's sheet. */
  characterId?: string;
  /** True when this session plays the user's own character. */
  isUnderstudy?: boolean;
  /** Where it works now: the run its stretch counts to, its agent there, whether it works, waits, listens or is held, and whether that run waits on carry or another reader. */
  atWork?: { run: string; key: string; agent: string; agentLane?: string; tier?: string; state: "working" | "waiting" | "listening" | "paused"; stretch: string; since: number; waiting?: RunWait };
}
```

### `StartBuildFurtherReply`

Result of pressing Build further on the World page: either the Clerk `for: "build-further"` job started, or `held: true` while a turn is currently at play in that place.

```ts
export interface StartBuildFurtherReply {
  held: boolean;
  heldForTurn: string | null;
  job: JobRow | null;
  place: { ref: string; id: string; name: string };
}
```

### `Status`

That RPE answers here, its build, and the address of the Lumiverse it belongs to (null where it is set to none): nothing more, so a client sends a saved sign-in only to its own RPE.

```ts
export interface Status {
  name: "rpe";
  version: string;
  /** The address of the Lumiverse this RPE belongs to; null where none is set. */
  lumiverse: string | null;
}
```

### `SteerPress`

The observation and operation selected on the page.

```ts
export interface SteerPress {
  op: string;
  generation: string;
  rev: string;
  epoch: string;
  chat: string | null;
  run?: string;
  turn?: string;
  attempt?: string;
  sessionIncarnation?: string;
  confirmTurn?: string;
}
```

### `SteerReply`

The receipt and any confirmed result.

```ts
export interface SteerReply {
  receipt: CommandReceipt;
  done?: boolean;
  answered?: boolean;
  settled?: boolean;
  did?: "now" | "again" | null;
  became?: "at-work" | "inbox" | "woken" | "window" | null;
}
```

### `StoppedBy`

What stopped a run where it stood, its reply going out with what it had: one of RPH's limits (calls, tokens, time), or the hold of a reply asked for whole, in milliseconds from the request's arrival.

```ts
export type StoppedBy = { limit: LimitHit } | { hold: number };
```

### `StopReply`

True when the turn was running and is being stopped, false when it had already ended.

```ts
export interface StopReply {
  stopped: boolean;
  receipt?: CommandReceipt;
}
```

### `StorageKindRow`

One kind RPE keeps: its id, the name the page calls it, how many, how big, the oldest of it, how long it is kept, a word more on that where its setting does not say it all, and what its press prunes by that setting.

```ts
export interface StorageKindRow {
  /** Its id: notes, workspace, note-versions, suggestions, turn-folders, turn-folders-pruned, session-stores, session-stores-earlier, session-store-copies, session-files-earlier, sessions, standing-sessions, windows, job-sessions, empty-folders, yours, imported, shipped, database, migration-backups, database-copies or archives. */
  kind: string;
  /** What the page calls it. */
  name: string;
  /** How many: files, rows, folders, sessions or backups, by what the kind is. */
  count: number;
  bytes: number;
  /** When the oldest of it was made, epoch milliseconds; null where there is none. */
  oldest: number | null;
  kept: KeptFor;
  /** A word more on how it is kept, where its setting does not say it all. */
  note?: string;
  /** What its press prunes by its setting, of every chat; absent for a kind no setting prunes. */
  prune?: PruneWhat;
}
```

### `StorageKindsReply`

Each kind RPE keeps, with its count, size, oldest and how long it is kept, when the user last pruned, and the tidy's last run by itself.

```ts
export interface StorageKindsReply {
  kinds: StorageKindRow[];
  /** When the user last pruned anything the page offers, epoch milliseconds; null when never. */
  lastPrune: number | null;
  /** The tidy's last run by itself and what it took; null where it never ran. */
  lastTidy: TidyRun | null;
}
```

### `StoragePruneAsk`

What to prune (`what`), of the chat named (a prune by a setting with no chat is of every chat with no turn going on; a backup's by its name; a window's by its folder as `name`, a path of the chat's view as the chat's keeping lists it). Without `plan` it only says what would go; with the `plan` that answer gave, it takes exactly that, or nothing if what there is to prune has changed since.

```ts
export interface StoragePruneAsk {
  what: PruneWhat;
  chat?: string | null;
  name?: string | null;
  plan?: string;
}
```

### `StoragePruneReply`

What a prune would take (its places, files and bytes, and the `plan` that stands for exactly that), or, when asked with the plan, took; and how many closed sessions Closed sessions kept keeps where the plan goes by it.

```ts
export interface StoragePruneReply {
  plan: string;
  /** False: this is what would go. True: this went. */
  removed: boolean;
  files: number;
  bytes: number;
  items: PruneItem[];
  /** Where the plan goes by `retention.closedSessions` (of a chat whose setting keeps a number): how many closed sessions that setting keeps, which stay; those spared whatever it says (open, at work, the newest scene's, a sub-agent's) are not counted. Null where the plan goes by no such setting. */
  sessionsKept: number | null;
  /** Sessions spared during planning (because work is under way or an earlier database is uncarried). */
  spared?: PruneSpared[];
}
```

### `StorageReply`

A page of chats, each with what its folder takes by area and what its rows take of the database; the user's own level, its notes and the shipped level; and RPE's database file, with its write-ahead log and what no chat's rows take of it.

```ts
export interface StorageReply {
  chats: ChatStorageRow[];
  /** The chat after which the next page starts: send it as `after`; null at the end. */
  next?: string | null;
  /** The user's own level, the chats' folders, the shipped level and its notes apart. */
  global: number;
  /** The global level's notes, which every chat's agents read. */
  globalNotes: number;
  shipped: number;
  /** RPE's database file, with its write-ahead log. */
  database: number;
  /** What the database takes beyond the chats' rows: the installation's own tables, and what no chat owns. The chats' rows and this add up to the database. */
  rest?: number;
}
```

### `StoryCorrectAsk`

An item of the record, by id, and the fields of it to correct, each as the item shows it (a message by its number, a time as the page shows it, names as a list): the player's own words, written as his own change after the chat's newest reply.

```ts
export interface StoryCorrectAsk {
  id: string;
  /** The fields to set: the item's own, as `story_record` reads them for its part, `close` and `drop` among them. */
  fields: { [key: string]: JsonValue };
}
```

### `StoryCorrectReply`

What a correction did: whether anything was recorded, what could not be read of it, and the item as it stands now, at the chat's newest turn.

```ts
export interface StoryCorrectReply {
  changed: boolean;
  /** Each thing sent that could not be read, was left out, or did not add up, in words. */
  said: string[];
  item: StoryItemRow;
}
```

### `StoryCoverage`

What the record covers of the whole chat: every stretch of messages with the same marks, in and out of the prompt's window, and how many messages above the window's edge it does not cover.

```ts
export interface StoryCoverage {
  chat: string;
  /** How many messages the chat's path holds. */
  messages: number;
  /** The number of the first message the prompt holds: the first the window keeps or, where agents may read the messages the player hid, the first one after it not hidden; null where nothing lies before it, or none is known. */
  edge: number | null;
  /** The chat's setting: agents may read the messages the player hid, so an uncovered hidden message above the edge counts. */
  hiddenReadable: boolean;
  /** The numbers of the messages the player hid. */
  hidden: number[];
  /** The numbers of the messages RPE hid in Lumiverse past the chat's `history.hide` threshold: out of the prompt, their text read by agents, so an uncovered one above the edge always counts. */
  hiddenByRpe: number[];
  /** How many messages above the window's edge the record does not cover: the window marker's count. */
  above: number;
  stretches: { from: number; to: number; covered: boolean; beats: boolean; summarized: boolean; window: boolean }[];
}
```

### `StoryItemRow`

An item of the story record as it stands on the path read: its fields, where it lies in the chat by message number (null: nowhere, or an end the record cannot place), its first write, whether it is closed or struck, and every write.

```ts
export interface StoryItemRow {
  id: string;
  part: StoryPartName;
  /** Every field its writes set, the latest of each: messages by their number on the chat's path (`first` and `last` as `from` and `to`), a due time as the engine shows a time. */
  fields: { [key: string]: JsonValue };
  /** Where it lies in the chat, by message number: a beat's messages, a scene's or a chapter's span. Null for a part that lies nowhere, or an end the record cannot place. */
  from: number | null;
  to: number | null;
  /** Its first write: the turn; null when that write was the player's own change, which belongs to no turn. */
  turn: TurnId | null;
  /** That turn's reply on the path. */
  message: number | null;
  /** Whether a migration's import wrote that turn. */
  imported: boolean;
  /** Who wrote it. */
  by: string | null;
  closed: boolean;
  struck: boolean;
  /** Every write of it on the path, oldest first. */
  writes: StoryWriteRow[];
}
```

### `StoryItems`

A list of the record, bounded: what it gives, how many it holds in all, and how many it left out before and after what it gives.

```ts
export interface StoryItems {
  items: StoryItemRow[];
  total: number;
  before: number;
  after: number;
}
```

### `StoryListName`

The parts the story route gives as bounded lists: every part but the one premise.

```ts
export type StoryListName = "chapter" | "scene" | "beat" | "thread" | "arc" | "player" | "future" | "canon" | "retcon" | "record";
```

### `StoryPartName`

The parts of the story record.

```ts
export type StoryPartName = "premise" | "chapter" | "scene" | "beat" | "thread" | "arc" | "player" | "future" | "canon" | "retcon" | "record";
```

### `StoryReply`

The story record of a chat: the timeline, the story model's parts as recorded, the Author's horizon and the futures.

```ts
export interface StoryReply {
  chat: string;
  /** The turn read at; null: the chat's newest. */
  turn: TurnId | null;
  /** Story time at the reading, as the engine shows a time; null where the chat keeps none. */
  now: string | null;
  /** The most items one list gives at once: the setting `story.queryItems` for the chat. */
  listed: number;
  /** Chapters and scenes by where they start, beats by where they lie; what the record cannot place last. */
  timeline: { chapter: StoryItems; scene: StoryItems; beat: StoryItems };
  /** The chapter and the scene the chat is in now; null when it is in none (none yet, or the last one is closed). */
  current: { chapter: string | null; scene: string | null };
  /** The story model's parts as recorded, in the order first written: the premise, then each list. */
  model: { premise: StoryItemRow | null; thread: StoryItems; arc: StoryItems; player: StoryItems; canon: StoryItems; retcon: StoryItems; record: StoryItems };
  horizon: HorizonEntryRow[];
  /** The futures, today's drafts among them, in the order first written. */
  futures: StoryItems;
}
```

### `StorySoFarReply`

The story so far as the next briefing gives it to the Author, worked out at the chat's head: its text, its size against its budget, and what it left out.

```ts
export interface StorySoFarReply {
  /** The block as laid out; empty when no history lies before the first message the prompt holds, or the record holds nothing for it. */
  text: string;
  /** Its size in tokens. */
  tokens: number;
  /** The most tokens it may fill. */
  budget: number;
  /** Each stretch it had no room for, with what of the record it holds. */
  leftOut: { from: number; to: number; chapters: number; scenes: number; beats: number }[];
}
```

### `StoryStrikeAsk`

An item of the record, by id, struck (true) or its strike taken back (false); with a strike, why, where the player says.

```ts
export interface StoryStrikeAsk {
  id: string;
  struck: boolean;
  why?: string | null;
}
```

### `StoryStrikeReply`

What a strike, or taking one back, did: whether anything was recorded, and the item as it stands now, at the chat's newest turn.

```ts
export interface StoryStrikeReply {
  /** Whether anything was recorded: false when the item already stood so. */
  changed: boolean;
  item: StoryItemRow;
}
```

### `StoryTimeline`

A page of the timeline: chapters, scenes and beats as one list in the chat's order, oldest first.

```ts
export interface StoryTimeline {
  items: StoryTimelineRow[];
  next: string | null;
}
```

### `StoryTimelineRow`

One entry of the timeline: a chapter, a scene or a beat, with the chapter and the scene it lies in and, for a beat, the messages it stands for.

```ts
export interface StoryTimelineRow {
  kind: "chapter" | "scene" | "beat";
  item: StoryItemRow;
  /** The id of the chapter it lies in; null for a chapter, or where none does. */
  chapter: string | null;
  /** The id of the scene it lies in; null for a chapter or a scene, or where none does. */
  scene: string | null;
  /** A beat's messages, each by its number on the chat's path and its id; empty for a chapter or a scene (their span is in `item`). */
  messages: { number: number; id: string }[];
}
```

### `StoryWriteRow`

One write of an item, as the record keeps it: its turn, that turn's reply on the path (null: on none), whether a migration wrote that turn, who wrote it, and what it said.

```ts
export interface StoryWriteRow {
  /** The turn it was written on; null for the player's own change, which belongs to no turn. */
  turn: TurnId | null;
  /** The number of that turn's reply on the chat's path, from 0; null while the turn is on no path (open, or left behind). */
  message: number | null;
  /** That turn was written by a migration's import, not played on RPE. */
  imported: boolean;
  /** Who wrote it: an agent's definition (`author`), `player`, or the migration. */
  by: string | null;
  /** What it said, as the item's fields are shown: `close` and `drop` among them. */
  wrote: { [key: string]: JsonValue };
}
```

### `StretchBegan`

A standing session's stretch as it begins: its id, the session's key, the turn it is recorded under, what began it, the stretch it goes on from, the stretches laid after its start by their own work, and what it took from its inbox.

```ts
export interface StretchBegan {
  id: string;
  key: string;
  turn: string;
  cause: StretchCause;
  /** The stretch whose end it goes on from; absent for the session's first. */
  base?: string;
  /** Stretches laid after its start by their own work alone (they were made on another line). */
  replayed?: string[];
  took: { words: number; payloads: number };
}
```

### `StretchCause`

What began a standing session's stretch: a run (a turn's, a job's), or the owner's words.

```ts
export type StretchCause = { run: string; turn?: string; job?: string } | { owner: true };
```

### `StretchStatus`

How a standing session's stretch ended, or that it is at work; cut: a restart cut it off, its work kept.

```ts
export type StretchStatus = "working" | "done" | "asked" | "limit" | "stopped" | "failed" | "cut";
```

### `StrikeFaultReply`

Result of striking one engine fault line from a turn's ledger.

```ts
export interface StrikeFaultReply {
  struck: boolean;
  fault: string;
}
```

### `SuggestionAcceptAsk`

The text as accepted, when it was edited, and the level it is written at (absent: the file's own).

```ts
export interface SuggestionAcceptAsk {
  text?: string | null;
  level?: LayerLevel;
}
```

### `SuggestionAcceptedReply`

A suggestion accepted: it as it now stands, and the file as the listing now shows it.

```ts
export interface SuggestionAcceptedReply {
  suggestion: SuggestionRow | null;
  file: TreeFileRow | null;
}
```

### `SuggestionDismissedReply`

A suggestion dismissed: it as it now stands.

```ts
export interface SuggestionDismissedReply {
  suggestion: SuggestionRow | null;
}
```

### `SuggestionRow`

An agent's suggestion for a file: the file as the agent named it in the chat's view, the text proposed whole, and why.

```ts
export interface SuggestionRow {
  id: number;
  chat: string;
  /** The turn it was filed in; null for one filed outside a turn. */
  turn: TurnId | null;
  agent: AgentRef;
  /** The file it would change, as the agent named it in the chat's view. */
  path: string;
  /** The proposed text, whole. */
  text: string;
  reason: string;
  at: number;
  state: SuggestionStatus;
  /** When the user accepted or dismissed it; null while open. */
  decided: number | null;
}
```

### `SuggestionShown`

A suggestion with what it would change: from the file as it is now to the text proposed.

```ts
export interface SuggestionShown {
  id: number;
  chat: string;
  /** The turn it was filed in; null for one filed outside a turn. */
  turn: TurnId | null;
  agent: AgentRef;
  /** The file it would change, as the agent named it in the chat's view. */
  path: string;
  /** The proposed text, whole. */
  text: string;
  reason: string;
  at: number;
  state: SuggestionStatus;
  /** When the user accepted or dismissed it; null while open. */
  decided: number | null;
  lines: DiffRow[];
  /** The level accepting it writes at when no level is named: its file's own, or for a shipped file the chat's. */
  level?: LayerLevel;
  /** The levels that have a place for its file, any of which accepting it may name. */
  levels?: LayerLevel[];
}
```

### `SuggestionsReply`

A chat's suggestions (every chat's when none is named), newest first.

```ts
export interface SuggestionsReply {
  suggestions: SuggestionShown[];
}
```

### `SuggestionStatus`

Where an agent's suggestion stands: waiting on the user, accepted, or dismissed.

```ts
export type SuggestionStatus = "open" | "accepted" | "dismissed";
```

### `SwitchAsk`

Switch the named thing on or off, for the user it names.

```ts
export interface SwitchAsk {
  /** Which. */
  state: "on" | "off";
  /** The user whose own it is; the user this RPE belongs to where left out. */
  user?: string;
}
```

### `Switched`

The switched entry, or null with what is listed when nothing of that name is.

```ts
export interface Switched {
  /** The entry as it stands now; null where nothing of that name is listed. */
  entry: SwitchEntry | null;
  /** Every name listed, with its state. */
  listed: ({ name: string; state: "waiting" | "on" | "off" })[];
}
```

### `SwitchedOnShown`

What the press did: switched the file on where its kind is read (`to`, the path written), or left it off because a file of that name is in force there (`inForce`: its level and text, beside the attached file's text), for him to choose.

```ts
export type SwitchedOnShown = { switched: true; from: string; to: string } | { switched: false; from: string; to: string; inForce: { level: "global" | "shipped"; text: string }; attached: string };
```

### `SwitchEntry`

A thing that runs a command or calls out, and where it stands.

```ts
export interface SwitchEntry {
  /** The user whose own it is: what is on for one user is not on for another. */
  user: string;
  /** Its name. */
  name: string;
  /** What sort of thing it is. */
  kind: string;
  /** Exactly what it runs or calls. */
  what: string;
  /** Whether it may run. */
  state: "waiting" | "on" | "off";
  /** When this definition was first listed. */
  listed: number;
  /** When the command line last switched it; null if never. */
  changed: number | null;
}
```

### `SwitchesShown`

The page user's own switches, each name's newest definition.

```ts
export interface SwitchesShown {
  /** Each of the user's things and where it stands. */
  switches: SwitchEntry[];
}
```

### `SwitchOnAsk`

One of his attached files to switch on: GUIDANCE.md, an agent or a skill under `imported/`, by its path below the user's level.

```ts
export interface SwitchOnAsk {
  path: string;
}
```

### `SystemRowShown`

One row of a typed system's view at a level: its label, its value, a note, how exact and how sure it is where a change recorded it, and whether it is out of the player's sight.

```ts
export interface SystemRowShown {
  label: string;
  value: string;
  note: string | null;
  precision: FactPrecision | null;
  standing: FactStanding | null;
  /** Whether the player could not see it: the level, or the thing it is about, is hidden from them. */
  secret: boolean;
}
```

### `SystemShown`

One typed system's view at a level, as the system keeps it, named as the source: its sections of rows.

```ts
export interface SystemShown {
  /** The system that keeps it: economy, gear, orgs, calendar, weather, vehicles, combat or sheets. */
  system: string;
  title: string;
  sections: { title: string; rows: SystemRowShown[] }[];
}
```

### `SystemsReply`

A level's typed systems, at the chat's head or at a turn: the level as the tree names it, and each system that keeps something there.

```ts
export interface SystemsReply {
  /** The level, as the tree names it. */
  at: string;
  systems: SystemShown[];
}
```

### `TagCheck`

A tag check's record for a connection: the simple turns it played on it, how many came back with the reply and the intent record each in its tags, against the count the tag form needs, the model that answered, the reply form that set for the connection (his global config's, his to change after; not set where the file could not be written), when it ended and the job that ran it.

```ts
export interface TagCheck {
  connection: string;
  name: string;
  model: string;
  tried: number;
  kept: number;
  needed: number;
  form: "tags" | "two-step";
  set: boolean;
  at: number;
  job: string;
}
```

### `TagCheckStarted`

A tag check asked for: the job it runs as, at once; or why none was started (jobs off, the day's count or tokens reached, no such connection, the check's part missing or not as it needs, his job-start hook).

```ts
export type TagCheckStarted = { job: JobView } | { refusal: JobRefusal };
```

### `TakeInAsk`

The characters whose records the agents that play them are to work on, by their names as the cast holds them, and which work: take-in (left out), taking in what each has perceived and not yet taken in; in-order, putting each record in order, where all true names every character with something waiting in place of names. A job is started for each character its own session plays, and one for each group's session for the members of it named.

```ts
export interface TakeInAsk {
  characters?: string[];
  for?: "take-in" | "in-order";
  all?: boolean;
}
```

### `TakeInReply`

The jobs started, one for each character, each as it stands after the call; and the characters no job was started for, each with why.

```ts
export interface TakeInReply {
  jobs: { character: string; job: JobView }[];
  refused: { character: string; why: string }[];
}
```

### `TakenKeyAsk`

The hash of the provider key today's connections hold, which RPE takes over at the swap, with the model names those connections name, which the key opens.

```ts
export interface TakenKeyAsk {
  /** The key's SHA-256, in hex. */
  hash: string;
  /** The model names of the connections that hold the key. */
  models: string[];
}
```

### `Takes`

What a level may set a setting to: one of RPH's shapes; a table of names, each to a value of `of` (with `whole`, such a value alone for every name); or a list of records, each holding every field.

```ts
export type Takes = SettingTakes | { type: "table"; of: SettingTakes; whole?: true } | { type: "records"; fields: readonly { name: string; takes: SettingTakes; about: string }[] };
```

### `TalkAsk`

A question from an agent, timed from its first presentation. Only an exact question in the current work and still waiting in storage has an actionable approval.

```ts
export interface TalkAsk {
  question: string | null;
  agent: string;
  callId: string;
  tool: string;
  lane: string;
  since: number;
  approval: string | null;
  answer: { go: boolean } | null;
}
```

### `TalkChangeWords`

One change a tool call made, as its Undo names it: its id, its kind (the store's op), its own words as GM → Edits words it (null where no line words it: a change of no chat, or of a kind no line tells), and the changes of this call that one Undo takes with it (the edit or the unit it was made in), itself first.

```ts
export interface TalkChangeWords {
  change: number;
  op: string;
  words: string | null;
  with: number[];
  unitSize?: number;
}
```

### `TalkEntryShown`

One entry of a thread, oldest first: his message (`steer` or `followUp` where it joined the agent's work; `unanswered` where no run took it, stopped before its run took it or with the run failed or cut off first, so the thread's next run takes it first; `tooLarge` where its size exceeded the window's remaining room), the agent's answer with its thinking (`error` where it failed or was stopped), or one of its tool calls with its arguments, its answer (empty while it runs), `error` where it failed, the ids of the store's changes it made, which Undo takes, those of them taken back already (an Undo of it, or of another change of the edit or the unit it was made in, which goes with it), and each in its own words.

```ts
export type TalkEntryShown = { revision?: string; state?: string; placement?: string; partial?: boolean; sizes?: { text?: number; thinking?: number; arguments?: number; answer?: number }; kind: "user"; id: string; at: number; text: string; steer?: true; followUp?: true; unanswered?: true; tooLarge?: { size: number; room: number } } | { revision?: string; state?: string; placement?: string; partial?: boolean; sizes?: { text?: number; thinking?: number; arguments?: number; answer?: number }; kind: "agent"; id: string; at: number; agent: AgentRef; text: string; thinking?: string; error?: true } | { revision?: string; state?: string; placement?: string; partial?: boolean; sizes?: { text?: number; thinking?: number; arguments?: number; answer?: number }; kind: "tool"; id: string; at: number; agent: AgentRef; call: string; tool: string; arguments: JsonValue; answer: string; error?: true; changes: number[]; undone: number[]; worded: TalkChangeWords[]; changeState?: "uncertain" | "malformed" | "oversize" | "pending"; changeNext?: number };
```

### `TalkMessage`

A message to a thread.

```ts
export interface TalkMessage {
  message: string;
  correction?: { id: string; rev: string; continuation?: { run: string; cursor: string } };
}
```

### `TalkOpen`

A new thread: the chat it is of (null: of no chat) and his first message.

```ts
export interface TalkOpen {
  chat: string | null;
  message: string;
}
```

### `TalkRead`

A thread and a page of its entries, oldest first. A recent page shows only words delivered during this service run. It cannot establish complete history or permission to act.

```ts
export interface TalkRead {
  talk: TalkShown;
  entries: TalkEntryShown[];
  before: string | null;
  source?: "recent";
  pageGeneration?: string;
  next?: string;
  asOf?: string;
  unavailable?: string;
  gaps?: { from: string; to: string; reason: string }[];
}
```

### `TalkReply`

A thread as it stands.

```ts
export interface TalkReply {
  talk: TalkShown;
}
```

### `TalkShown`

One of his Assistant's threads: its id, the chat it is of (null: of no chat), the agent it talks with, when it opened and was last at work, whether it is closed (a message opens it again), the run going on in it now (null while it is idle; the page follows it on the live socket), and the first line of its first message.

```ts
export interface TalkShown {
  id: string;
  chat: string | null;
  agent: string;
  opened: number;
  last: number;
  state: "open" | "closed";
  run: string | null;
  first: string;
  generation?: string;
  epoch?: string;
  rev?: string;
  firstSize?: number;
  firstRevision?: string;
  indexState?: string;
  restartFailures?: number;
  stoppable?: { run: string; generation: string; rev: string; epoch: string };
}
```

### `TalkStopped`

Whether a run of the thread was going on (or one a restart cut off had not been followed by another) and was stopped, and the thread as it stands.

```ts
export interface TalkStopped {
  stopped: boolean;
  talk: TalkShown;
  op: string;
  state: string;
  receipt: CommandReceipt;
}
```

### `TalkWork`

The current or latest recorded Assistant run, through seq inclusive. Null run means no record was found. Read again on reconnect.

```ts
export interface TalkWork {
  run: string | null;
  seq: number;
  /** Server time in milliseconds when read, for elapsed waits. */
  now?: number;
  ended: boolean;
  unavailable?: true;
  reason?: string;
  generation?: string;
  high?: number;
  next?: string;
  asOf?: string;
  gaps?: { from: number; to: number; reason: string }[];
  agents: TalkWorker[];
  asks: TalkAsk[];
}
```

### `TalkWorker`

One stint of an agent in the thread's latest work. A kept helper may be called again. Its own outcome, partial words, result and provider summary are independent of the parent reply. An absent outcome is not success.

```ts
export interface TalkWorker {
  id: string;
  stint: string;
  name: string;
  parent: { run: string; agent: string; call: string } | null;
  status: "done" | "asked" | "limit" | "stopped" | "failed" | null;
  model: { name: string; since: number } | null;
  tools: { run: string; call: string; name: string; since: number }[];
  summary: string | null;
  partial: string | null;
  result: string | null;
  failure: string | null;
}
```

### `TapAsk`

A tap that manages, recorded at once as his own edit: one of the world's actions done at once (money, a group, gear, a vehicle); one ✎ form (a hint, the time, a thing, things with a label, or a field); the World page's edit of values and facts; or an edit of operations ("Make this a property").

```ts
export type TapAsk = { kind: "action"; action: string; params: { [key: string]: JsonValue }; source: string; text?: string; now?: boolean; tell?: boolean; reality?: string } | { kind: "fix"; fix: { hint: string } | { time: string } | { thing: JsonValue } | { things: JsonValue[]; label: string } | { entity: string; field: string; value: JsonValue }; tell?: boolean; reality?: string } | { kind: "edit"; ops: EditOpAsk[]; tell?: boolean; reality?: string } | { kind: "ops"; ops: JsonValue[]; tell?: boolean; reality?: string };
```

### `TapAsked`

What became of a tap that is no tap that manages: held for his next message (the request that waits; null where the same tap again took the one that waited back), or played now.

```ts
export type TapAsked = { held: RequestShown | null } | PlayedReply;
```

### `TapReply`

What a tap or its Undo came to: whether it was applied, what the world's rules reported of it (kept with it, listed under unsettled), the id its Undo takes (null where nothing was recorded), the answer in words, and, for a tap that is no tap that manages, what became of it.

```ts
export interface TapReply {
  applied: boolean;
  reports: string[];
  undo: string | null;
  words: string;
  /** Held for his next message or played now; left out for a tap that manages, an Undo and a time control. */
  asked?: TapAsked;
}
```

### `TaskGraphNodeSummary`

One task node from `harness.watches.watchTaskGraph`, showing helper/sub-task execution state after a restart or late join.

```ts
export interface TaskGraphNodeSummary {
  id: number;
  kind: string;
  status: "pending" | "running" | "waiting" | "sleeping" | "completing";
  phase?: string;
  owner?: number;
  blocked?: "missing_task" | "task_too_old" | "migration_failed";
}
```

### `TidyRun`

The tidy's last run by itself: when, how many files and bytes it took, and what it took by kind of place (none, where nothing was due).

```ts
export interface TidyRun {
  at: number;
  files: number;
  bytes: number;
  took: ({ kind: "turn-folder" | "session" | "earlier-store" | "standing-session" | "chat" | "window" | "suggestions" | "note-versions" | "chat-rows" | "derived-rows" | "workspace-file" | "job-session" | "empty-folder" | "backup"; places: number; files: number; bytes: number })[];
}
```

### `ToolCallView`

A tool call a model made: the model's id for it, the tool, its arguments, and when the model began writing it, where the provider gave it in pieces.

```ts
export interface ToolCallView {
  id: string;
  name: string;
  args: JsonValue;
  began?: number;
}
```

### `ToolResult`

A tool's answer: what the model is shown, whether it failed, what it reports beyond it, its marks, data for the live view, structured data for code mode, the path of the file that holds it whole where one does, and whether it was cut without being kept.

```ts
export interface ToolResult {
  content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  error?: true;
  reports?: string[];
  marks?: string[];
  details?: JsonValue;
  data?: JsonValue;
  kept?: string;
  notKept?: true;
}
```

### `ToolsAs`

How a definition's tools are offered to its model: as the connection does best (`auto`), as native tool calls, or as text.

```ts
export type ToolsAs = "auto" | "native" | "text";
```

### `TraceDelta`

A call's streaming text or thinking. Positioned pieces carry inclusive sequence bounds and independent UTF-16 start offsets.

```ts
export interface TraceDelta {
  run: string;
  agent: string;
  call: number;
  text?: string;
  thinking?: string;
  at: number;
  key?: string;
  scope?: RunScope;
  path?: ScopeRef;
  generation?: string;
  attempt?: number;
  fromSeq?: number;
  toSeq?: number;
  textAt?: number;
  thinkingAt?: number;
}
```

### `TraceEvent`

What RPH did; each kind's fields are the facts of it.

```ts
export type TraceEvent = { kind: "run_started"; run: "turn" | "job" | "talk" | "stretch"; turn?: TurnKind; lead: string; resumes?: { after: HaltCause; from?: number } } | { kind: "resumed"; run: "turn" | "job" | "talk"; previousRun?: string; agents: string[]; after: "restart" | "failed" | "stopped" | "limit" | "cancelled"; changed?: { connection?: string; model?: string; effort?: Effort }; back?: { call: number; writes: number }; whole?: false } | { kind: "agent_started"; definition: string; connection: string; model: string; effort?: Effort; set?: Effort; session: string; given: string[]; tools?: { tokens: number; most: number }; judges?: { rule: string; agent: string }; operation?: AgentOperation; for?: string; sent?: SentItem[]; api?: string; resumed?: true } | { kind: "tool_unheld"; tool: string; definition: string; reason: "unregistered" | "shadowed" | "withdrawn" } | { kind: "intent_began" } | { kind: "intent"; text: string } | { kind: "call_started"; call: number; connection: string; model: string; deferred?: true | "15m" | "1h" | "24h"; sampling?: Sampling; maxTokens?: number; messages: number; tools: number; request?: string; toolTokens?: number; openingTokens?: number; parts?: RequestPart[]; sinceLast?: number } | { kind: "call_deferred"; call: number; model: string; pollAt: number; expiresAt?: number } | { kind: "call_deferred_fallback"; call: number; waitedMs: number; reason: "wait" | "expired" } | { kind: "call_ended"; call: number; model: string; text: string; thinking?: string; thinkingSummary?: string; toolCalls: ToolCallView[]; stop: string; usage: Usage; ms: number; error?: string; cache?: CallCache; parts?: PartSpend[]; answerCost?: number; pastWindow?: true; cutToFit?: true; cutShort?: true; deferred?: { waitedMs: number; billed?: true; fallback?: true } } | { kind: "call_failed"; call: number; failure: CallFailureKind; words: string; at: CallBreakPoint; status?: number; tries: number; retries: number; retried: boolean; wait?: number; asked?: number; category?: string; kept?: string; stop?: string } | { kind: "call_fallback"; call: number; failure: CallFailureKind; from: { connection: string; model: string }; to?: { connection: string; model: string }; error?: string } | { kind: "connection_wait"; connection: string; for: "minute" | "place"; ms?: number } | { kind: "picture_drawn"; callId: string; connection: string; model: string; pictures: number; usage: Usage; ms: number; said?: string; tries: number } | { kind: "picture_kept"; callId: string; kept: { path: string; mimeType: string; bytes: number; width?: number; height?: number; reply: boolean }[]; unkept?: { pictures: number; reason: string } } | { kind: "picture_failed"; callId: string; connection?: string; model?: string; failure: "connection" | "timeout" | "overloaded" | "server" | "other" | "credit" | "key" | "invalid" | "too-long" | "unmade" | "refused" | "restarted" | "draws_none" | "unknown_model" | "takes_no_pictures" | "connection_gone" | "connection_waits" | "secrets_unread" | "no_key" | "no_signin" | "signin_unrenewed" | "signin_store" | "redirected" | "writes_none" | "too_big" | "failed" | "no_picture" | "stopped"; status?: number; said?: string; tries: number; retries: number; retried: boolean; wait?: number; asked?: number; usage?: Usage } | { kind: "waiting"; for: "tool" | "agent"; callId: string; tool: string; ms?: number } | { kind: "connection_stand_in"; named: string; used: string } | { kind: "effort_lowered"; connection: string; model: string; asked: Effort; sent: Effort } | { kind: "warm_unmade"; why: "unreplayable" } | { kind: "warm_judged"; made: boolean; tokens: number; counted: "reported" | "estimated"; warmCost: number; missCost: number; savings: number; least: number } | { kind: "warm_unjudged"; why: "unpriced" } | { kind: "tool_started"; invocation?: string | null; callId: string; tool: string; args: JsonValue; via?: "tool_use" | "codemode" } | { kind: "tool_update"; invocation?: string | null; callId: string; tool: string; partial: ToolResult } | { kind: "tool_ended"; invocation?: string | null; resultRef?: Ref | null; callId: string; tool: string; result: ToolResult; clean: boolean; endedRun: boolean; ms: number; permission?: CallPermission; permissions?: CallPermission[]; refused?: CallRefusal } | { kind: "rule_fired"; firing: RuleFiring | null } | { kind: "rule_failed"; rule: string; path: string; why: "time"; length: number } | { kind: "rule_failed"; rule: string; path: string; why: "command"; detail: string } | { kind: "rule_failed"; rule: string; path: string; why: "judge"; detail: string } | { kind: "rule_classified"; rule: string; path: string; probability: number; bar: number; fired: boolean } | { kind: "rule_unclassified"; rule: string; path: string; failure: ClassifyFailure } | { kind: "rule_waiting"; rule: string; path: string; thing: { kind: "hook" | "rule-command" | "command-tool" | "mcp-server" | "http-tool" | "mcp-sign-in" | "connection" | "code-mode"; name: string; target: string }; state: "waiting" | "off" } | { kind: "hook"; hook: string; on: HookEvent; outcome: "ok" | "added" | "changed" | "blocked" | "failed" | "timed-out"; ms: number; callId?: string; text?: string } | { kind: "approval_asked"; question?: string; callId: string; tool: string; lane: string } | { kind: "approval_answered"; question?: string; callId: string; tool: string; lane: string; answer: { go: true } | { go: false; reason?: string } } | { kind: "prompt_notices"; notices: PromptNotice[]; pictures?: { message: number; count: number }[] } | { kind: "todo"; items: { text: string; done: boolean }[] } | { kind: "workflow"; workflow: string; by: "chosen" | "situation"; phase?: string; situations?: string[]; skills?: string[] } | { kind: "limit"; hit: LimitHit } | { kind: "player_answered"; call: string; text: string } | { kind: "tried_again"; call: number; how: "now" | "again" } | { kind: "runs_on"; call: number; connection?: string; model?: string; effort?: Effort } | { kind: "paused"; call: number } | { kind: "resumed"; call: number; ms: number } | { kind: "said"; call: number; text: string } | { kind: "released"; release: Release } | { kind: "part_released"; part: string; order: number; text: string; beats?: string[]; by?: AgentRef; final: boolean } | { kind: "reply_part"; part: string; order: number; op: "written" | "rewritten" | "edited"; by: AgentRef; callId: string; length: number; file?: string } | { kind: "progress_missing"; time: number } | { kind: "compacted"; session: string; reason: "would-not-fit" | "background" | "refused" | "asked" | "fold"; of: "turns" | "run"; before: number; after: number; keptTurns?: number } | { kind: "compaction_unplaced"; session: string; reason: "background"; of: "turns" | "run"; before: number } | { kind: "window"; action: "let_go" | "note" | "restore" | "handoff" | "replaced" | "rescued"; items: { id: string; tokens: number }[]; sparedTokens: number; costTokens: number } | { kind: "session"; session: string; change: "opened" | "closed" | "forked" | "reopened" | "unreadable"; from?: string; turn?: string; by?: "user"; reason?: string; key?: string } | { kind: "session"; session: string; change: "unkept"; turn?: string; key?: string; code: "seat_copy_failed" | "seat_behind" | "seat_migration_refused" | "seat_unopened" | "seat_uncarried" | "seat_changed_in_copy" | "seat_carry_pending" | "seat_held" | "seat_carried_in_part"; path?: string; to?: string; version?: number; current?: number; cause?: string; lines?: { [key: string]: number } } | { kind: "carry"; root: string; of: number; done: number; bytes: number } | { kind: "job"; job: JobView } | { kind: "agent_ended"; status: "done" | "asked" | "limit" | "stopped" | "failed"; limit?: LimitHit; usage: Usage } | { kind: "stretch_began"; stretch: StretchBegan } | { kind: "spoke"; to: string; window?: true; text: string; attach?: string[]; wait: boolean; wake: boolean; urgent: boolean; callId?: string; from?: "owner" } | { kind: "heard"; item: string; from: string; text: string; wake: boolean; urgent: boolean; window?: string; taken: "start" | "request" | "listen" } | { kind: "window_changed"; window: string; life: WindowLife; op: "made" | "opened" | "closed" | "wrote" | "edited" | "locked" | "amended" | "said" | "members"; part?: string; version?: number; reason?: string; length?: number; file?: string; members?: { added?: ({ who: string; as: "owner" | "writer" | "reader" })[]; removed?: string[] }; by?: "owner"; callId?: string } | { kind: "turn_settled"; turn: string } | { kind: "run_ended"; outcome: RunOutcome };
```

### `TraceRecord`

An event of RPH's, numbered within its run, with who did it and where; for a sub-agent or a job, the agent, run and tool call that started it. No agent for a record of the host's word outside any agent's work (a session opened, closed, forked or opened again by a call of the sessions API).

```ts
export interface TraceRecord {
  seq: number;
  run: string;
  scope: RunScope;
  at: number;
  agent?: AgentRef;
  parent?: { agent: string; run: string; call: string };
  event: TraceEvent;
  path?: ScopeRef;
  generation?: string;
  attempt?: number;
  work?: WorkRef;
  revision?: string;
}
```

### `TravelWay`

One way to a place: what it is called, how it goes (walk, road, offroad, water, air), its minutes and how a vehicle trip's minutes break down, its fare, the vehicle, the action and values that take it, and why it is greyed where it is.

```ts
export interface TravelWay {
  to: string;
  label: string;
  mode: "walk" | "road" | "offroad" | "water" | "air";
  minutes: number;
  /** How a vehicle trip's minutes break down, each part in words; left out for a walk. */
  parts?: ({ kind: "fetch" | "start" | "drive" | "park" | "walk"; minutes: number; words: string })[];
  /** Its fare, where it has one. */
  cents?: number;
  /** The vehicle, by name, for a trip in one. */
  vehicle?: string;
  action: string;
  params: { [key: string]: JsonValue };
  /** Why it cannot be taken now; left out where it can. */
  disabled?: string;
}
```

### `TreeDiffReply`

A file's differences: from the shipped file of its name to this one; and what the updates that changed the shipped file since this one was written changed of it, together and one by one.

```ts
export interface TreeDiffReply {
  path: string;
  /** The shipped file of the same name; null when there is none, or the file is the shipped one. */
  shipped: string | null;
  /** From the shipped file to this one, line by line; none without a shipped file. */
  lines: DiffRow[];
  /** Every change to the shipped file since this one was last written, as one difference: when the latest update ran, and from the shipped file as it stood when this one was written to the shipped file now. */
  update: { at: number; lines: DiffRow[] } | null;
  /** The same changes one update at a time, oldest first: when each ran, and from the shipped file before it to the shipped file after it. */
  updates?: { at: number; lines: DiffRow[] }[];
}
```

### `TreeFileKind`

What a file of the tree is: one the user writes, a note an agent keeps, or one RPE makes again.

```ts
export type TreeFileKind = "yours" | "notes" | "generated";
```

### `TreeFileProblem`

One thing RPH found wrong with a file, in its own words: the line it is on where it names one, and what it says.

```ts
export interface TreeFileProblem {
  /** The line it is on, from 1; absent for a problem of the file as a whole. */
  line?: number;
  message: string;
}
```

### `TreeFileReply`

One file of the tree, as text: the whole of a short one, and of a long one the lines or bytes asked for (the page's setting `files.readLines` of its lines when none is asked), with its size, its count of lines and the hash of the whole file, which a write names to be made only if the file is still as it was read.

```ts
export interface TreeFileReply {
  path: string;
  level: LayerLevel;
  kind: TreeFileKind;
  /** The file's size in bytes. */
  bytes: number;
  /** The SHA-256 of the whole file, not of the part read, lower-case hex: send it as a write's `expect`. */
  hash: string;
  editable: boolean;
  /** The part read, whole lines or the bytes asked for. */
  text: string;
  /** The file's lines in all. */
  lines?: number;
  /** The first line the text holds; with `offset`, the first byte. */
  from?: number;
  /** The last line the text holds; with `offset`, the byte after the last. */
  to?: number;
  /** Whether the file goes on past what was read. */
  more?: boolean;
}
```

### `TreeFileRow`

One file of the agents' tree as the Files page lists it: its path in the chat's view, its level and kind, its size, whether RPH takes it, and what stands beside it at other levels.

```ts
export interface TreeFileRow {
  /** Its path in the chat's view, as the file routes take it: `@shipped/…`, `@global/…`, `@character/…`, or below the chat's folder. */
  path: string;
  level: LayerLevel;
  kind: TreeFileKind;
  bytes: number;
  /** The name RPH loads it by, and a `stack.off` list names it by; null for a file RPH does not load by its name. */
  item: string | null;
  /** Whether RPH takes it: a named file when it is the nearest of its name, not switched off and not an example; any other file as it is. */
  applies: boolean;
  /** The nearer file of the same name taken in its place; null when none is. */
  replacedBy: string | null;
  /** Its name is in a config's `stack.off` list, which switches it off at every level. */
  off: boolean;
  /** The levels whose config's `stack.off` list names it, farthest first: switching it on at one of these takes the name out there; at any other level it changes nothing. */
  offIn: LayerLevel[];
  /** Whether the user may write it where it is: never a shipped file or a generated one. */
  editable: boolean;
  /** The shipped file of the same name, for a file of another level that has one; null otherwise. */
  shipped: string | null;
  /** For a file of the user's in place of a shipped one: when the latest update that changed that shipped file did so, if it did since this file was last written; null otherwise. */
  defaultChanged: number | null;
  /** For a file of the user's in place of a default an update has since taken away: when the update that removed it ran, if it did since this file was last written. */
  defaultRemoved?: number | null;
  /** The agents it is pinned for: each is handed the file whole at the start of its runs. Empty for a file pinned for none. */
  pinnedFor?: { agent: string; level: LayerLevel }[];
  /** Whether it is a level's config file, which the Settings page edits too. */
  isConfig?: boolean;
  /** The levels where a file of its kind and name has a place that the user may write: "save as" offers only those. */
  placeable?: LayerLevel[];
  /** For a generated file, the page where what it shows is edited, if one is; null otherwise. */
  editedOn?: string | null;
  /** Why RPH leaves it out though it is the nearest of its name and not switched off: what its `needs:` names is not in force, or its header does not parse; null when nothing does. */
  held?: "needs" | "broken" | null;
  /** What RPH found wrong with it, in its own words, each with the line it is on where RPH names one. */
  problems?: TreeFileProblem[];
  /** The agents whose stacks it joins: a file `stack.instructions` names or an agent reads. */
  joins?: string[];
  /** For a level's hooks file (`hooks.yml` in its hooks folder): each hook it names, as RPH's hook reader takes it. */
  hooks?: TreeHook[];
}
```

### `TreeHook`

A hook as a hooks file names it: its name (a `stack.off` list names it `hooks/<name>`), the moment it runs at and its command line as written; switched off, and by which levels; the nearer level's hooks file that names it in its place; whether RPH runs it; and, where RPH lists it, whether its command is switched on.

```ts
export interface TreeHook {
  name: string;
  on: HookEvent;
  runs: string;
  off: boolean;
  offIn: LayerLevel[];
  replacedBy: string | null;
  applies: boolean;
  state?: "on" | "waiting" | "off";
}
```

### `TreeListed`

One entry of a folder, or of a search: a folder, or a file with its entry.

```ts
export interface TreeListed {
  name: string;
  /** Its path in the chat's view, as the file routes take it. */
  path: string;
  folder: boolean;
  level: LayerLevel;
  /** The file as the listing shows it; null for a folder. */
  entry: TreeFileRow | null;
}
```

### `TreeListedReply`

A page of a folder of the chat's view, folders first and each by name, or of a search across every level: its entries, where the next page starts, the levels the view has, and whether a search stopped before it had looked everywhere.

```ts
export interface TreeListedReply {
  /** The folder listed, "" for the chat's own top (which holds the other levels' folders beside its files); empty for a search. */
  folder: string;
  items: TreeListed[];
  /** Where the next page starts: send it as `after`; null at the end. */
  next: string | null;
  /** The levels the view has now: a chat's and its character's once the chat has its folders. */
  levels: LayerLevel[];
  /** A search that ran out of its time with the entries it had found, and did not look everywhere. */
  stopped: "time" | null;
}
```

### `TreeListingReply`

Every file of the chat's view of the tree; with no chat, of the shipped level and the user's own.

```ts
export interface TreeListingReply {
  files: TreeFileRow[];
}
```

### `TurnChange`

One change a turn recorded, in its order: the operation and its values, who made it, whether it applied, what it reported, and how exact, how sure and from where it is.

```ts
export interface TurnChange {
  id: number;
  ord: number;
  op: string;
  value: JsonValue;
  by: string | null;
  applied: boolean;
  reports: { code: string; values?: { [key: string]: JsonValue } }[];
  source: FactSource | null;
  standing: FactStanding | null;
  precision: FactPrecision | null;
  /** The job that recorded it, when a job did. */
  job: string | null;
}
```

### `TurnControlled`

Whether the control took: false when the turn's run is not going on (or, for resume, was not held by his pause; for say, the words were empty).

```ts
export interface TurnControlled {
  done: boolean;
  receipt?: CommandReceipt;
}
```

### `TurnId`

A turn's id: the id RPE gives a turn when it begins it.

```ts
export type TurnId = string;
```

### `TurnKind`

What a generation asks for.

```ts
export type TurnKind = "new" | "swipe" | "regenerate" | "continue" | "impersonate";
```

### `TurnLedgerReply`

One turn's structured ledger alone, with no trace embedded (each piece's trace is read on demand by the piece): message, outline, pieces, deduplicated usage, inter-session speech, lane-to-person speech, reply parts, hours, spots, owed items, promises read from the record, named trials, improvised items, and seams for 4.70/4.72/4.73.

```ts
export interface TurnLedgerReply {
  turn: TurnId;
  chat: string;
  state: LedgerTurnState;
  /** Whether any piece or standing stretch belonging to this turn is still active (working or waiting). */
  active?: boolean;
  releasedAt: number | null;
  wholeFiles: string[];
  engineOff: boolean;
  message: LedgerMessage;
  outline: LedgerOutline;
  pieces: LedgerPiece[];
  usage: Usage;
  said: LedgerSpeech[];
  saidToPeople: LedgerSaidToPerson[];
  parts: LedgerReplyPart[];
  hours: LedgerHour[];
  spots: LedgerSpot[];
  owed: LedgerOwedItem[];
  objections: LedgerObjection[];
  promises: LedgerPromise[];
  trials: LedgerTrial[];
  improvised: LedgerImprovised[];
  landedOtherwise: LedgerLandedOtherwise[];
  overwrittenLater: LedgerOverwrittenLater[];
  faults: LedgerFault[];
  names: { [key: string]: LedgerNameEntry };
  enginePermission?: "auto" | "confirm" | "never";
}
```

### `TurnLiveState`

Whether a turn runs now, whether his pause holds its run, any carry/held wait on the run, recorded wait reasons (including post-restart `taken-up`, approval, and tool waits), active `watchLive` state (retry/tool slots), task graph nodes, and whether a post-restart run is parked or has resumable work.

```ts
export interface TurnLiveState {
  running: boolean;
  paused: boolean;
  waiting?: RunWait | null;
  waits?: WaitView[];
  live?: LiveWatchSummary | null;
  tasks?: TaskGraphNodeSummary[];
  parked?: boolean;
  resumable?: boolean;
}
```

### `TurnLoreReply`

The lore Lumiverse activated for a turn's prompt, in the order the turn's tag lists it; none for a turn RPE holds no tag for.

```ts
export interface TurnLoreReply {
  entries: TurnLoreRow[];
}
```

### `TurnLoreRow`

An entry Lumiverse activated for a turn's prompt: its lore map id, its id and its book's id in Lumiverse, its title, how it activated where the turn's tag says, what RPE's check of the lore on receipt did to it, its size, how it stood against the turn before, and what the turn's lead did with it.

```ts
export interface TurnLoreRow {
  /** The id the Author's lore map gives the entry: `e-` and its number. */
  id: string;
  /** Lumiverse's id of the entry. */
  entry: string;
  /** Lumiverse's id of its book; empty where the tag does not say. */
  book: string;
  /** Its title as Lumiverse gave it. */
  title: string;
  /** How it activated; null where the tag does not say. */
  how: LoreActivation | null;
  /** Where the extension applied its own verdict on the secrets and RPE checked the lore on receipt: kept out of the prompt, worded otherwise, or its text not found in the prompt (so RPE's verdict was not applied to it); null where the check left it as it was, or nothing was checked. */
  receipt: "kept-out" | "reworded" | "not-found" | null;
  /** The size of its text as the prompt carried it, in tokens as the chat counts them; null where its text was not found in the prompt, or the turn kept no list of what its prompt held. */
  tokens: number | null;
  /** Against the prompt of the turn before it on its path: new to the prompt, its text changed, or as it was; null where that turn kept nothing to compare with (the chat's first turn, or one played before RPE kept any). */
  status: "new" | "changed" | "same" | null;
  /** What the turn's lead did with it by the end of its run: kept it whole in its window, or let it go to one line; null where the turn's trace is not kept. */
  lead: "kept" | "let_go" | null;
}
```

### `TurnLostPicture`

A picture drawn and paid for during a turn, or recorded kept, that was lost (no `picture_kept` after `picture_drawn`, an unkept report, or a kept file no longer readable).

```ts
export interface TurnLostPicture {
  callId: string;
  connection: string;
  model: string;
  count: number;
  reason: "not_kept" | "unkept" | "missing_file";
  detail?: string;
  path?: string;
  at: number;
}
```

### `TurnMark`

A mark a turn carries apart from its run's status: interrupted (RPE restarted while a run of it went on), saved otherwise (what Lumiverse saved is not what was released, beyond the prefill in front and a continue's join), edited (its own reply was edited in the chat after it was saved, the Author told the text before and after at the next turn), or standing on a message of the player's he edited, or inserted before it, since it was played; with that message, and when the mark was set.

```ts
export interface TurnMark {
  kind: "interrupted" | "saved-otherwise" | "edited-reply" | "edited-message" | "inserted-message";
  message: string | null;
  at: number;
}
```

### `TurnMoments`

When a turn's moments happened, in milliseconds since 1970; null for one that has not happened.

```ts
export interface TurnMoments {
  /** The request reached RPE. */
  received: number;
  /** The lead's run began, after intake and any wait for the turn before it. */
  started: number | null;
  /** The reply's first words went to the chat. */
  firstWord: number | null;
  /** The reply was released (plan §10.7). */
  released: number | null;
  /** The lead's run ended; it can go on after the release (plan §10.9). */
  ended: number | null;
  /** The reply went out whole; the run after the reply is from here to `ended`. */
  finished: number | null;
  /** The intent record's own time, its first token to its last; null when none began; to null when it began and did not end. */
  intent: Span | null;
  /** Each span of thinking before a model call's first output on the reply's path, in call order; none when no call thought. */
  thinking: Span[];
  /** Intake's own steps in order, from `received` to `started`, none of them holding a wait for the turn before; null for a run with no intake of its own (a Settle now) or one kept before they were. */
  intake: { step: string; from: number; to: number }[] | null;
  /** Each wait for the turn before, on its own, in order; none when nothing was waited for; null as for `intake`. */
  wait: { from: number; to: number }[] | null;
}
```

### `TurnMore`

More of the turn's own limits for the run that goes on, added to what they are: model calls, tokens sent, tokens written, rounds of tool calls, seconds.

```ts
export interface TurnMore {
  calls?: number;
  tokensIn?: number;
  tokensOut?: number;
  toolRounds?: number;
  seconds?: number;
}
```

### `TurnPicture`

One picture kept during a turn: its path in files, the authenticated route serving its bytes, its media type, byte size and pixel size where known, which connection and model drew it, the prompt it asked for, any words the model wrote beside it, who asked for it, whether it went out with the reply, and whether its file is missing.

```ts
export interface TurnPicture {
  path: string;
  route: string;
  mimeType: string;
  bytes: number;
  width?: number;
  height?: number;
  connection?: string;
  model?: string;
  prompt?: string;
  said?: string;
  by?: AgentRef;
  forReply: boolean;
  missing: boolean;
}
```

### `TurnPictures`

Every picture of a turn: those kept (and whether each went with the reply) and any paid-for draw or kept picture that was lost.

```ts
export interface TurnPictures {
  kept: TurnPicture[];
  lost: TurnLostPicture[];
}
```

### `TurnReply`

One turn, read on from where a page has read to, and each of its runs.

```ts
export interface TurnReply {
  id: TurnId;
  kind: TurnRunKind;
  /** On the chat's path; false once a swipe or a regenerate put a sibling in its place, or its message was deleted. */
  onPath: boolean;
  /** The Lumiverse message it is tied to (plan §10.8); null until it is. */
  message: string | null;
  /** Running while a run of it goes on; else how its reply's run ended (its latest run that is not a Settle now run, which writes nothing to the chat and is listed among its runs with its own end). */
  status: TurnState;
  /** Its marks, in the order they were set; none for a turn that carries none. */
  marks: TurnMark[];
  timings: TurnMoments;
  /** Every agent of its runs together: model calls, tokens, and money spent. The jobs it started are not among them: each has its own. */
  usage: Usage;
  /** True when any of the turn's runs carries a pre-build usage row recorded before money was stored. */
  preBuildUsage?: true;
  /** The jobs its runs started, the first started first, each by its row as a list of jobs shows it, with what it spent as RPH counts it; none for a turn that started none, or whose jobs' records are no longer kept. */
  jobs: JobRow[];
  /** What the kept rows of its calls weigh, whole numbers: each token sent fresh counted 1 and the rest by the weights the settings hold as this is read (`usage.weights.*`, a connection's own over them). Tokens weighed, never money. Null where no row of its calls is kept: a turn played before the rows were, and not read in. */
  weighted: { runs: number; jobs: { [key: string]: number } } | null;
  chat: string;
  /** The lead's intent record as it was written (plan §10.3); null when it wrote none. */
  intent: string | null;
  /** What its latest run sent to the chat so far. */
  reply: ReplySoFar;
  /** The message of the empty reply this turn left in the chat, where it ended before a word of its reply went out and that reply still stands there empty (read from Lumiverse now); null for any other turn. It stays unless the setting lumiverse.reply.removeEmpty takes it away. */
  emptyReply: string | null;
  /** Why its reply failed, when it did: its reply's run's, never a Settle now run's (that one is among its runs). */
  error: { code: "no-reply" | "limit" | "provider" | "stopped" | "failed" | "no-definition" | "no-tags" | "hook" | "resume" | "closed"; resume?: ResumeRefusal; hook?: string; limit?: LimitHit; detail?: string; agent?: string; text?: string; broke?: { failure: CallFailureKind; tries: number; category?: string; connection?: string } } | null;
  /** Its runs' events as far as the read reaches, in order: of the run asked for (the turn's first when none), those numbered `from` on; and every record of each run that began after it. */
  trace: TraceRecord[];
  /** The lore of the turn's prompt, by id, as its intake kept it: the entries Lumiverse activated for it (Lumiverse's ids), and the entries its lore map showed the Author (RPE's ids, as the map writes them). */
  lore: { activated: string[]; map: string[] };
  /** Each of its runs, the first first. */
  runs: RunShown[];
  /** Where each slice of the preset's map was in this turn's prompt, with its notices; null where RPH kept none, or no longer keeps it (its folder was pruned). */
  prompt: LocatedSlices | null;
  /** What he asked for beside his words that this turn was told and keeps, and what was played as its message. */
  asked: RequestShown[];
  /** The Author's record of the turn as `story_query` shows it, every field; null when it wrote none. */
  record: { [key: string]: JsonValue } | null;
  /** The tools its agents reached through `tool_search` and `tool_use`, by name. */
  found: string[];
  /** Each agent's `todo` items still open as its list last stood. */
  todos: { agent: string; open: string[] }[];
  /** Its changes by lane, each lane's in order. */
  changes: { lane: string; changes: TurnChange[] }[];
  /** The Unsettled list: each change of the turn, and each placed after it before the next turn, that carries a report or did not apply. */
  unsettled: ({ change: TurnChange; lane: string; turn: string | null; about: string[]; why: ("reported" | "not_applied")[] })[];
  told: TurnTold;
  /** For a turn a migration carried: its message and swipe, and the old engine's record of it as kept; null for any other. */
  carried: { message: string; swipe: number; record: JsonValue } | null;
  /** The route of the turn's review card, where each of its changes is reviewed and undone. */
  card: string;
  /** The open quests the turn touched: opened, called a stage of, or wrote anything of. */
  quests: { id: string; name: string; kind: string }[];
  /** The threads the turn opened or wrote anything of that stay open, each with its words, its state and its stakes as the story record holds them at the turn. */
  threads: ({ id: string; text: string | null; state: string | null; stakes: string | null })[];
  /** Every picture drawn in the turn: those kept (with which went with the reply) and any paid-for draw or kept file that was lost. */
  pictures: TurnPictures;
  /** Definitions from an earlier build kept whole (or keeping a custom system-prompt.md) that ran this turn, people's definitions first. */
  wholeFiles?: string[];
  /** Effective write permission for the engine lane on this chat; when `never`, the Turn page explains why nothing is staged, promised, or delivered. */
  enginePermission?: "auto" | "confirm" | "never";
  /** Promises made by this turn, read directly from the store record. */
  promises?: ({ ref: string; name: string; kind: string; settled: string | null; owed: string[]; delivered: boolean; at?: number; begun?: boolean; waitingConfirm?: boolean; error?: string })[];
}
```

### `TurnRow`

A turn as a chat's list shows it: what it is (the kind of the run that made it, which a continue that joined its reply does not change), its reply's status, its reply's times, what all its runs spent, and each of its runs in its own words.

```ts
export interface TurnRow {
  id: TurnId;
  kind: TurnRunKind;
  /** On the chat's path; false once a swipe or a regenerate put a sibling in its place, or its message was deleted. */
  onPath: boolean;
  /** The Lumiverse message it is tied to (plan §10.8); null until it is. */
  message: string | null;
  /** Running while a run of it goes on; else how its reply's run ended (its latest run that is not a Settle now run, which writes nothing to the chat and is listed among its runs with its own end). */
  status: TurnState;
  /** Its marks, in the order they were set; none for a turn that carries none. */
  marks: TurnMark[];
  timings: TurnMoments;
  /** Every agent of its runs together: model calls, tokens, and money spent. The jobs it started are not among them: each has its own. */
  usage: Usage;
  /** True when any of the turn's runs carries a pre-build usage row recorded before money was stored. */
  preBuildUsage?: true;
  /** The jobs its runs started, the first started first, each by its row as a list of jobs shows it, with what it spent as RPH counts it; none for a turn that started none, or whose jobs' records are no longer kept. */
  jobs: JobRow[];
  /** What the kept rows of its calls weigh, whole numbers: each token sent fresh counted 1 and the rest by the weights the settings hold as this is read (`usage.weights.*`, a connection's own over them). Tokens weighed, never money. Null where no row of its calls is kept: a turn played before the rows were, and not read in. */
  weighted: { runs: number; jobs: { [key: string]: number } } | null;
  /** Each of its runs, the first first: the run that answered is the latest that is not a Settle now run. */
  runs: TurnRunRow[];
}
```

### `TurnRunKind`

A run's kind: the kind of turn Lumiverse asked for; a Settle now run, where the player asked the Author to settle an edit now and nothing is written to the chat; a resume, which went on with its turn's work where an earlier run of it stopped before it finished; or a revision's run, a new attempt at a past reply he asked to have revised.

```ts
export type TurnRunKind = "new" | "swipe" | "regenerate" | "continue" | "impersonate" | "settle" | "resume" | "revise";
```

### `TurnRunRow`

One run of a turn as the list gives it: its place among the turn's runs, its kind, where it stands, why its reply failed when it did, when its moments happened (its reply released among them) and what it spent.

```ts
export interface TurnRunRow {
  /** Its place among the turn's runs, from 1. */
  nth: number;
  kind: TurnRunKind;
  status: TurnState;
  /** Why the reply failed, when it did. */
  error: { code: "no-reply" | "limit" | "provider" | "stopped" | "failed" | "no-definition" | "no-tags" | "hook" | "resume" | "closed"; resume?: ResumeRefusal; hook?: string; limit?: LimitHit; detail?: string; agent?: string; text?: string; broke?: { failure: CallFailureKind; tries: number; category?: string; connection?: string } } | null;
  timings: TurnMoments;
  /** What this run alone spent: model calls, tokens, and money. */
  usage: Usage;
  /** True when this run's usage row was recorded before money was stored. */
  preBuildUsage?: true;
}
```

### `TurnSay`

What he says to the Author while the turn runs: it reaches the lead at its next model call, as his words.

```ts
export interface TurnSay {
  text: string;
  press?: SteerPress;
}
```

### `TurnsReply`

A chat's turns, newest first; and, where the chat holds more than one reality, how many and the scene's.

```ts
export interface TurnsReply {
  turns: TurnRow[];
  /** Older turns remain. */
  more: boolean;
  /** Where the chat holds more than one reality: how many, and the scene's; what a page asks the list of realities on, and again only when either changes. Left out for a chat of one reality. */
  realities?: RealitiesHeld;
}
```

### `TurnState`

Where a turn or a run stands: running, or how it ended. A Settle now run owes no reply, so its ending with none (`no-reply`, and no error) is it settled.

```ts
export type TurnState = "running" | "released" | "no-reply" | "stopped" | "limit" | "failed";
```

### `TurnTold`

What a turn, or a job he started, was told as it went: each gap check, each consent, each rule that fired with what the agent did next, the attachments each agent was given by name, and each sub-agent's writes the lead dropped, in the order told.

```ts
export interface TurnTold {
  gapChecks: { check: GapCheck; at: number }[];
  consents: { grant: ConsentGrant; at: number }[];
  rules: { firing: RuleFiring; at: number }[];
  attachments: { agent: AgentRef; refs: JsonValue; purpose?: string; at: number }[];
  dropped: { agent: AgentRef; at: number }[];
}
```

### `TurnUseReply`

Where a turn's tokens went: what the calls of its own runs add up to, the agents of its runs with what each was handed and its calls, and the jobs its runs started, each with its own use.

```ts
export interface TurnUseReply {
  turn: TurnId;
  /** What the calls of its own runs add up to; its jobs' calls are not among them. */
  spent: CallsSpent;
  /** The agents of its runs, in the order each first worked. */
  agents: AgentUse[];
  /** The jobs its runs started, the first started first. */
  jobs: JobUse[];
  /** The weights every weighted figure here was worked out by. */
  weights: UsageWeightsShown;
}
```

### `UnderstudySeenReply`

Confirms the chat's first-turn understudy notice has been dismissed.

```ts
export interface UnderstudySeenReply {
  seen: boolean;
}
```

### `UndoReply`

What undoing a change of a turn recorded (the ids of the changes that reverse it, his own, citing it) and what is left, as report codes (a part a later change has written since, or one with no reversal) and, each part one sentence, in the play answers' words: its kind, what it was done to and why it stays.

```ts
export interface UndoReply {
  recorded: string[];
  left: ReportShown[];
  leftWords: string[];
}
```

### `UnreadSetting`

A per-agent key set in a level's config file where it is no longer read (added or changed after carry, or having no place in the agents' own files): its level, file, optional line, dotted key, key path parts, value, the harness's own sentence saying where it lives now or why it cannot be carried, and whether the Carry it press can carry it.

```ts
export interface UnreadSetting {
  level: LayerLevel;
  file: string;
  line?: number;
  key: string;
  parts: string[];
  value: JsonValue;
  message: string;
  carriable: boolean;
}
```

### `UpdateProgress`

The newest update this process heard of, stage by stage from its arrival to the restart onto it.

```ts
export interface UpdateProgress {
  /** The build it brings, once its check said it. */
  build: string | null;
  stages: UpdateStage[];
}
```

### `UpdateRoom`

The room an update needs, in bytes: one copy of the database with its log (its check starts the new build on one, and the start after the swap takes one before its migrations, never both at once), and what the data folder's disk has free.

```ts
export interface UpdateRoom {
  needed: number;
  free: number;
}
```

### `UpdateStage`

One stage an update reached: its arrival (the extension's word with the hash stated, or the app file on disk found changed), its check (every file against that hash, or the file asked its build), its start (for real on a scratch copy of RPE's data), or the restart onto it; under way, passed, or where the update stopped, and why.

```ts
export interface UpdateStage {
  stage: "arrived" | "checked" | "started" | "restart";
  /** Under way, passed, or where the update stopped. */
  state: "going" | "done" | "refused";
  /** When it began, in milliseconds since 1970. */
  at: number;
  /** Why the update stopped here; null where it did not. */
  why: string | null;
}
```

### `Usage`

Model calls and their tokens: sent (cached ones included), read from and written to the cache, written, and of those the reasoning and picture tokens, their cost in US dollars where priced, and calls whose provider reported no usage.

```ts
export interface Usage {
  calls: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning?: number;
  imageOutput?: number;
  cost?: UsageCost;
  estimated?: { calls: number; input: number; output: number };
}
```

### `UsageCost`

What model calls cost, in US dollars: tokens sent fresh, written, read from and written to the cache, their total, whether every call was billed by its provider, how many were billed, and how many had no price.

```ts
export interface UsageCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  totalFromProvider?: true;
  billed?: number;
  unpriced?: number;
}
```

### `UsageReadInReply`

What a reading in of past use found: the turn folders and the jobs' own traces it read, those it could not read, the rows of model calls and of items handed it added, and how many of the calls added carry no parts (their totals alone: a trace kept before RPH told a request by part holds no more).

```ts
export interface UsageReadInReply {
  turns: number;
  jobs: number;
  unread: number;
  calls: number;
  sent: number;
  withoutParts: number;
}
```

### `UsageReply`

What a span of his model calls spent: in all, and by the definition that made them, by what they were for, by the parts of their requests, by chat and by day.

```ts
export interface UsageReply {
  /** Where the span begins, in milliseconds since 1970: as asked, or for a span of turns when the oldest of its turns was received (ask the span before it with this as `to`); null for one that names no beginning, or holds no turn. */
  from: number | null;
  /** Where the span ends, as asked; null for one that runs to now. */
  to: number | null;
  /** For a span of turns: how many turns it holds, fewer than asked where no more were played; null for a span of time. */
  turns: number | null;
  total: CallsSpent;
  /** How many of its calls carry their request by part: the sums by part are of those alone. A call of a turn read in from a trace kept before RPH told the parts carries none. */
  withParts: number;
  /** Total dollar share attributed to model answers across calls in the span. */
  answerCost: { total: number | null; calls: number };
  /** By the agent definition that made the calls, the one that weighs most first. */
  byDefinition: { definition: string; spent: CallsSpent }[];
  /** By what the calls were for, the operation that weighs most first; null gathers the calls kept before RPH named it. */
  byOperation: ({ operation: AgentOperation | null; spent: CallsSpent })[];
  /** By the part of the requests, and its name where it has one, the largest first: calls, chars, estimated tokens, cached tokens, and dollar share where recorded. */
  byPart: ({ part: RequestPartKind; name: string | null; calls: number; chars: number; tokens: number; cacheRead: number; cacheWrite: number; cost: number | null })[];
  /** By chat, the one that weighs most first; null gathers the jobs of no chat. */
  byChat: ({ chat: string | null; spent: CallsSpent })[];
  /** By the day each call began, as YYYY-MM-DD, the earliest first, counted in the offset asked. */
  byDay: { day: string; spent: CallsSpent }[];
  /** Embeddings usage and cost for the user's current day (`UsageApi.day(user, 'embeddings')`), when available. */
  embeddings: Usage | null;
  /** The weights every weighted figure here was worked out by. */
  weights: UsageWeightsShown;
  /** Where the rows of model calls are kept for a number of days alone (`usage.rowsKeptDays`): the setting and the days, so that a page can say that a reading in adds rows older than that, which the next turn's end removes. Null where they are kept for good. */
  kept: { setting: string; name: string; days: number } | null;
}
```

### `UsageWeightsShown`

What each kind of token counts in the weighted figure, a token sent fresh counting 1, as the settings stood when this was read: every connection's (`usage.weights.*`), and those of each connection that has its own (`connections.<connection>.usage.weights.*`), whose calls are weighed by them. They ship as the terms of one provider; another's differ.

```ts
export interface UsageWeightsShown {
  /** A token read from the provider's cache. */
  cacheRead: number;
  /** A token written to it by a call that did not ask the cache's long lifetime. */
  cacheWrite: number;
  /** A token written to it by a call that asked the long lifetime. */
  cacheWriteLong: number;
  /** A token the model wrote, its reasoning among them. */
  output: number;
  /** The connections that have weights of their own, by name. */
  connections: { connection: string; cacheRead: number; cacheWrite: number; cacheWriteLong: number; output: number }[];
}
```

### `UserSessionScope`

Where a job the owner started for no chat runs: the user and the job's own session, at the user's level; no chat and no turn.

```ts
export interface UserSessionScope {
  user: string;
  session: string;
  chat?: undefined;
  turn?: undefined;
}
```

### `ValueChangeShown`

One change that wrote a value, as the World page lists a value's history: its id, the turn it is of or stands just before and that turn's number, when it was recorded, its lane and the area holding what it wrote, its operation and values, who made it, how exact, how sure and from where, its report codes, what it left there, whether it wrote the typed value or a fact beside it, and for a fact the turn of the later exact record that settled it.

```ts
export interface ValueChangeShown {
  id: string;
  turn: string;
  n: number;
  at: number;
  lane: "story" | "engine";
  area: string;
  op: string;
  words: string;
  values: { [key: string]: JsonValue };
  by: string | null;
  precision: "exact" | "approximate" | "vague" | "unknown" | null;
  standing: "established" | "proposed" | "assumed" | null;
  source: "prose" | "lore" | "author" | "gm" | "character" | "player" | "import" | "default" | "improvised" | null;
  reports: string[];
  value: string | null;
  kind: "value" | "fact";
  settledBy: string | null;
}
```

### `ValueHistoryReply`

The history of one value: the level and part asked for, a page of the changes that wrote it, newest first, and where the next page starts (null at the end).

```ts
export interface ValueHistoryReply {
  at: string;
  part: string;
  items: ValueChangeShown[];
  next: string | null;
}
```

### `VersionedFilesReply`

The files of the chat's view that have earlier versions kept, by path, each with how many, when the newest was kept and whether the file is gone (deleted, its versions kept): where a deleted file's versions are found by its name.

```ts
export interface VersionedFilesReply {
  files: { path: string; versions: number; last: number; gone: boolean }[];
}
```

### `WaitingOnUser`

One thing waiting on the user, by what it is, each with its press and whether it is done: his GUIDANCE.md, his own agents (with the pins carried for each and the tools it names that no longer exist) and skills, a model choice with no match, a paused chat's question, a staged change, a chat's chips and rollback, the filing, a file no row names, a pin carried for the Author, a text set apart.

```ts
export type WaitingOnUser = { kind: "guidance"; path: string; done: boolean } | { kind: "agent"; id: string; path: string; done: boolean; pins: string[]; deadTools: string[] } | { kind: "skill"; id: string; path: string; done: boolean } | { kind: "connection"; where: string; connection: string; agent: string | null; path: string | null; done: boolean } | { kind: "paused"; chat: string; questions: number; answered: "keep" | "discard" | null; done: boolean } | { kind: "staged"; chat: string; staged: number; done: boolean } | { kind: "chat"; chat: string; chips: number; reviewCards: number; rollback: boolean; done: boolean } | { kind: "filing"; chat: string; characters: number; notes: boolean; done: boolean } | { kind: "row"; path: string; done: boolean } | { kind: "pin"; file: string; role: string; done: boolean } | { kind: "text"; id: string; reason: string; missing: string[]; path: string; done: boolean };
```

### `WaitOn`

What a run or call waits on before its next step: restart recovery (`taken-up`), pause/job hold (`hold`), chat concurrency slot (`place`), tool or helper answer (`answer`), or user approval (`approval`).

```ts
export type WaitOn = { on: "taken-up" } | { on: "hold"; reason: "paused" | "all" | "asking" } | { on: "place" } | { on: "answer"; call: string; tool: string; from: string[] } | { on: "approval"; call: string; id: string };
```

### `WaitRecord`

A wait and its revision. Database waits have no agent.

```ts
export type WaitRecord = { id: string; scope: RunScope; run: string; what: "turn" | "job" | "talk" | "stretch"; work?: WorkRef; parent?: string; since: number; ended?: number; rev: string; reason: { on: "carry"; root: string; of: number; done: number; bytes: number } | { on: "held" } } | { id: string; scope: RunScope; run: string; what: "turn" | "job" | "talk" | "stretch"; work?: WorkRef; parent?: string; since: number; ended?: number; rev: string; agent: AgentRef; reason: WaitOn | { on: "player"; call: string; question: string } | { on: "join"; join: string; pieces: string[] } };
```

### `WaitView`

A run or call currently waiting as recorded by RPH, including across restarts.

```ts
export interface WaitView {
  run: string;
  scope: RunScope;
  what: "turn" | "job" | "talk" | "stretch";
  agent: AgentRef;
  wait: WaitOn;
  since: number;
}
```

### `WebProviderSet`

The web search provider he sets: its address (null takes it away and web_search is off), and a key for it (left out: the kept key stays only if the address is the same; null: no key).

```ts
export interface WebProviderSet {
  address: string | null;
  key?: string | null;
}
```

### `WebProviderShown`

The web search provider he set, as the Connections page shows it: its address (null: none, so web_search is off) and whether a key is kept for it; never the key.

```ts
export interface WebProviderShown {
  address: string | null;
  key: boolean;
}
```

### `WholeFileInForce`

One definition from an earlier build still in force for a chat.

```ts
export interface WholeFileInForce {
  name: string;
  path: string;
  level: "global" | "character" | "chat";
  kind: "whole-file" | "kept-body";
  holdsBack: string | null;
}
```

### `WholeFilesAnswerAsk`

The user's answer to the first-message whole-file definition question.

```ts
export interface WholeFilesAnswerAsk {
  choice: "bring_up_to_date" | "play_as_is";
}
```

### `WholeFilesAnswerReply`

Result of answering the first-message whole-file definition question.

```ts
export interface WholeFilesAnswerReply {
  answered: boolean;
  choice: "bring_up_to_date" | "play_as_is";
  applied: string[];
  remaining: WholeFileInForce[];
  openFiles: boolean;
}
```

### `WholeFileSplitPreview`

One whole-file agent definition from an earlier build at a user's level, with what "Split into its own files" would carry and what it would leave.

```ts
export interface WholeFileSplitPreview {
  chat: string | null;
  chats: string[];
  path: string;
  level: "global" | "character" | "chat";
  character: string | null;
  folder: string | null;
  name: string;
  targetName: string;
  hash: string;
  known: boolean;
  shippedExists: boolean;
  clean: boolean;
  carry: string[];
  leave: string[];
  overridden: SplitOverrideChoice[];
  orderChanges: string[];
  bodyDiffers: boolean;
  shippedParts: string[];
  summary: string;
  speaks?: string[];
  starts?: string[];
}
```

### `WholeFileSplitResult`

What splitting a whole-file definition into its own folder wrote, what it removed, and the version keeping the removed file.

```ts
export interface WholeFileSplitResult {
  path: string;
  level: "global" | "character" | "chat";
  chat: string | null;
  name: string;
  targetName: string;
  written: string[];
  removed: string;
  version: number | null;
  bodyKept: boolean;
  shippedParts: string[];
  carried: string[];
  left: string[];
  overridden: SplitOverrideChoice[];
}
```

### `WholeFilesWaitingReply`

Whether a chat's turn is waiting on the user's choice about whole-file definitions from an earlier build.

```ts
export interface WholeFilesWaitingReply {
  waiting: boolean;
  names: string[];
  items: WholeFileInForce[];
}
```

### `WindowChange`

What an agent did to its own window once (plan 3.2 §7.2), as the trace its folder keeps tells it: when; whether it let things go, put a note of its own in their place, brought them back whole, or went on in a fresh window with what it kept; each thing by its name in the window with its size; and what the change spares on each later call and takes once, in tokens by RPH's own estimate.

```ts
export interface WindowChange {
  /** When, in milliseconds since 1970. */
  at: number;
  action: "let_go" | "note" | "restore" | "handoff" | "replaced" | "rescued";
  /** Each thing by its name in the window's ledger, with its size in tokens. */
  items: { id: string; tokens: number }[];
  /** The tokens the change spares on each later call. */
  spared: number;
  /** The tokens it takes once, on the next call. */
  once: number;
}
```

### `WindowGauge`

How full an agent's context is: the tokens it holds, its model's window, and the room kept for its answer.

```ts
export interface WindowGauge {
  used: number;
  window: number;
  reserve: number;
}
```

### `WindowKept`

A scene's or the chat's own shared window, as the Storage page lists it: its name, its life, its folder (what a press to remove it names), the session whose folder keeps a scene's and whether that session is closed, its own files and when one was last written, and the windows inside it.

```ts
export interface WindowKept {
  name: string;
  life: "scene" | "chat";
  /** Its folder, as a path of the chat's view, ending in "/". */
  path: string;
  session: string | null;
  /** Whether the session keeping it is closed; null for the chat's own, or a session RPH lists no more. */
  closed: boolean | null;
  files: number;
  bytes: number;
  written: number | null;
  inside: string[];
}
```

### `WindowLife`

How long a shared window lives: the turn, the scene, or the chat.

```ts
export type WindowLife = "turn" | "scene" | "chat";
```

### `WorkCommandDecision`

The disposition of a work operation.

```ts
export interface WorkCommandDecision {
  op: string;
  state: "pending" | "staged" | "applied" | "committed" | "placed" | "declined" | "refused" | "conflict" | "uncertain" | "superseded" | "reversed" | "stale" | "cancelled" | "unavailable";
  assignment?: string;
  attempt?: string;
  message?: string;
  join?: string;
  subscription?: string;
  delivery?: "queued" | "admitted" | "sent" | "acknowledged" | "superseded" | "rejected" | "undeliverable";
  survivors?: { assignment: string; piece?: string; attempt: string }[];
}
```

### `WorkCommandPress`

One authorized operation on an observed target.

```ts
export interface WorkCommandPress {
  op: string;
  action: "subscribe" | "unsubscribe" | "join" | "detach" | "transfer" | "steer" | "answer" | "cancel" | "resume" | "retry";
  revision: string;
  generation: string;
  piece?: string;
  attempt?: string;
  submission?: string;
  recipient?: string;
  recipientGeneration?: string;
}
```

### `WorkflowView`

A workflow in force for a chat (its file `<name>.md` in a level's workflows folder, the nearest of its name): its name, file and level, the farther files it replaces, when it fits (listed in the index; absent, never listed), the situations that hand it to the briefing whole, its phases in order (each a name, one line, and the skills it gives whole), and every field of its header as written, a host's own among them.

```ts
export interface WorkflowView {
  name: string;
  path: string;
  level: LayerLevel;
  replaces: { level: LayerLevel; path: string }[];
  when?: string;
  situations?: string[];
  phases: { name: string; line: string; skills?: string[] }[];
  header: { [key: string]: JsonValue };
}
```

### `WorkPageView`

One authorized page at its pinned revision.

```ts
export interface WorkPageView {
  revision: string;
  next?: string;
  incomplete: boolean;
  state?: string;
  items: { id: string; revision?: string; state?: string; attempt?: string; generation?: string; submission?: string; piece?: string; slot?: number; at?: number; freshness?: string; result?: { revision: string; attempt: string; provisional: boolean }; partial?: { revision: string; attempt: string; provisional: boolean }; interrupt?: string; nextDue?: number }[];
}
```

### `WorkRef`

The assignment and attempt that produced this work.

```ts
export interface WorkRef {
  assignment: string;
  attempt: string;
  piece?: string;
  parentPiece?: string;
  run?: string;
  conversation?: string;
  job?: string;
  session?: string;
  talk?: string;
}
```

### `WorldAttached`

What attaching came to: whether the chat plays the world's head from its next turn, the revision it plays, where it stood if it played a world already, and whether a turn runs now.

```ts
export interface WorldAttached {
  /** The chat takes the world's head revision from its next turn. */
  attached: boolean;
  /** The revision it plays, or will. */
  revision: string;
  /** For a chat that plays a world already. */
  plays?: { world: string; name: string; revision: string; behind: boolean };
  /** A turn runs now, so the next turn is the first to play it. */
  waiting: boolean;
}
```

### `WorldBetweenReply`

The changes along the chat's path after the earlier of two turns, through the later (or through the head, his edits since the newest turn with them), grouped by the level each is about, in the order each level was first written; within a level, in the order they were made. A change about no level stands under `world`.

```ts
export interface WorldBetweenReply {
  from: { turn: TurnId; n: number };
  to: { turn: TurnId | null; n: number; head: boolean };
  rows: { ref: string; name: string; changes: BetweenChange[] }[];
}
```

### `WorldChanged`

A change to one of his worlds, once it is kept: the world, what was written (a revision, the index, the draft, a history note, or the whole world removed), and for the draft its version and whether one is stored now.

```ts
export interface WorldChanged {
  /** The world's id. */
  world: string;
  /** What was written. */
  part: "revision" | "index" | "draft" | "history" | "removed";
  /** For a revision: the revision kept. */
  revision?: string;
  /** For the draft: its version after the write. */
  version?: number;
  /** For the draft: whether one is stored now (false once it is discarded or committed). */
  stored?: boolean;
}
```

### `WorldChanges`

What changed from one version of a world to another, part by part.

```ts
export interface WorldChanges {
  /** The revision it is compared against. */
  from: string;
  /** The revision it is compared to; null for the draft. */
  to: string | null;
  /** How many things changed in all. */
  total: number;
  /** Each part that changed, in the order of the document. */
  parts: ({ part: string; added: number; changed: number; removed: number; things: ({ id: string; name: string | null; kind: "added" | "changed" | "removed" })[]; more: number })[];
}
```

### `WorldChat`

A chat that plays one of his worlds: its name, the world and the revision it plays now (a move that waits for its next turn counted), the world's head, and whether it is behind.

```ts
export interface WorldChat {
  /** The chat's id. */
  chat: string;
  /** Its name in Lumiverse; its id where Lumiverse gives none. */
  name: string;
  /** The world it plays. */
  world: string;
  /** The world's name. */
  worldName: string;
  /** The revision it plays now. */
  revision: string;
  /** The world's head revision; null where the world is gone from his worlds. */
  head: string | null;
  /** The world has a newer revision than the chat plays. */
  behind: boolean;
  /** Why the chat cannot be moved on. */
  reason?: string;
}
```

### `WorldCommitted`

The draft as the world's next revision. Where the world's errors block it, `revision` is null and `message` and `lint` say what blocks.

```ts
export interface WorldCommitted {
  /** The new revision; null where it was not made. */
  revision: string | null;
  /** The lint of the committed world, or what blocks. */
  lint: WorldLintIssue[];
  /** Why it was not made; null where it was. */
  message: string | null;
}
```

### `WorldCreated`

A new world as made, and its first revision.

```ts
export interface WorldCreated {
  /** The world document. */
  world: JsonValue;
  /** Its first revision. */
  revision: string;
}
```

### `WorldDraft`

A world's draft as it stands after the call, with its lint, the revision it began from, whether one is stored and its version. `moved` is true where the write named a version the draft was no longer at: nothing was written, and this is the draft as it now stands.

```ts
export interface WorldDraft {
  /** The draft document. */
  draft: JsonValue;
  /** Its lint. */
  lint: WorldLintIssue[];
  /** The revision the draft began from. */
  base: string | null;
  /** Whether a draft is stored (else it is the head). */
  stored: boolean;
  /** The draft's version. */
  version: number;
  /** The draft had moved on: this is what is there now and nothing of the write was kept. */
  moved: boolean;
}
```

### `WorldImported`

A world file brought in as a new world, its first revision, and the macros in it to review before playing it.

```ts
export interface WorldImported {
  /** The world document. */
  world: JsonValue;
  /** Its first revision. */
  revision: string;
  /** The macros to review, as warnings. */
  lint: WorldLintIssue[];
}
```

### `WorldIndexRow`

One of his worlds: its id and name, its head revision and every revision, and where its working copy's count stands.

```ts
export interface WorldIndexRow {
  /** The world's id. */
  id: string;
  /** Its name. */
  name: string;
  /** Its head revision. */
  head: string;
  /** The World Info book an earlier build kept for it; null for none. */
  loreBookId: string | null;
  /** Every revision, oldest first. */
  revisions: string[];
  /** The count of its working copy while no draft is stored. */
  draftVersion?: number;
}
```

### `WorldKindRow`

One row of Browse: its ref and id, its name, its kind's label (a quest's kind; null for a place), the level it sits in (ref and name; null for a quest), the nearest place above it (ref and name; null where none is), its tier (people, things, groups and records), whether it is gone, and for a quest whether it is open and the stage a world's quest stands on (null for a quest the story opened, and for anything else).

```ts
export interface WorldKindRow {
  ref: string;
  id: string;
  name: string;
  what: string | null;
  where: string | null;
  whereName: string | null;
  place: string | null;
  placeName: string | null;
  tier: string | null;
  gone: boolean;
  /** Where it is gone to another reality the chat holds: that reality's name. Left out where it is not away. */
  away?: string;
  open: boolean | null;
  stage: string | null;
  promised?: boolean;
  settled?: string[];
  owed?: string[];
}
```

### `WorldKindsReply`

A page of Browse: the sort asked for, its rows in the tree's order (the world down; quests in the world's order, then the story's) after the filters, how many rows the filters leave in all, and where the next page starts (null at the end).

```ts
export interface WorldKindsReply {
  kind: "people" | "places" | "things" | "groups" | "records" | "quests";
  items: WorldKindRow[];
  total: number;
  next: string | null;
}
```

### `WorldLintIssue`

One thing the lint found in a world: its severity, where in the document, a code, the words, and a fix Problems offers in one press (its label and the draft patch that does it).

```ts
export interface WorldLintIssue {
  /** How serious it is. */
  severity: "error" | "warning" | "info";
  /** Where in the document, e.g. `entities.npc_dev.fields.cash`. */
  path: string;
  /** What kind of finding it is. */
  code: string;
  /** The words. */
  message: string;
  /** A fix Problems offers in one press. */
  fix?: { label: string; ops: JsonValue };
}
```

### `WorldOverviewReply`

The world state of a chat as data, compiled as the Author's briefing is: the turn it is read at (at the head, the newest on the chat's path; null where the chat has none) and that turn's number; whether it is the head, and then how many edits of his stand since that turn; its sections; the tokens everything but the horizon took and the tokens it was given; and why there is nothing, where there is not (no turn yet, or the world state's layout switched off for the chat).

```ts
export interface WorldOverviewReply {
  turn: TurnId | null;
  n: number;
  head: boolean;
  sinceEdits: number;
  sections: WorldStateSections;
  tokens: number;
  budget: number;
  missing: "no_turn" | "no_layout" | null;
}
```

### `WorldPromiseShown`

One outstanding Promise on the World page ('Promised, and not yet built'): what it is, what is settled and owed, which turn made it, when it was promised, who stands in or on it now, and any begun/confirm/failure status.

```ts
export interface WorldPromiseShown {
  ref: string;
  id: string;
  name: string;
  what: string;
  settled: string[];
  owed: string[];
  turn: string;
  n: number;
  at: number;
  stands: string[];
  begun: boolean;
  waitingConfirm: boolean;
  error?: string;
}
```

### `WorldPromisesReply`

The chat's outstanding Promises, oldest first, for the World page's 'Promised, and not yet built' list.

```ts
export interface WorldPromisesReply {
  promises: WorldPromiseShown[];
}
```

### `WorldRead`

A world at a revision: its document, which revision that is, how each revision became head, and what the packs give the editors (the kinds and relations they bring and the formula functions).

```ts
export interface WorldRead {
  /** The world document. */
  world: JsonValue;
  /** The revision it is. */
  revision: string;
  /** How each revision became head, oldest first. */
  history: WorldRevisionNote[];
  /** The kinds the packs bring, by id. */
  packKinds: JsonValue;
  /** The relation types the packs bring, by id. */
  packRelations: JsonValue;
  /** Each pack's label, by its id: what a person is shown of a pack. */
  packLabels: JsonValue;
  /** The formula functions. */
  functions: string[];
}
```

### `WorldReply`

The level asked for, then each level below it to the depth asked for, at the chat's head or as it stood at a turn.

```ts
export interface WorldReply {
  at: string;
  nodes: LevelNode[];
}
```

### `WorldRevisionNote`

How a revision became the head: when, what made it (a new world, a commit from Build or from an outside agent, an import) and the note given with the commit.

```ts
export interface WorldRevisionNote {
  /** The revision. */
  revision: string;
  /** When, in ms since 1970. */
  at: number;
  /** What made it head. */
  source: "create" | "build" | "agent" | "import";
  /** The commit's note. */
  note?: string;
}
```

### `WorldRevisionRow`

One revision of a world as its history lists it: when it became head and what made it, its note, how many things it changed against the revision before it, whether it is the head now, and the chats that play it.

```ts
export interface WorldRevisionRow {
  /** The revision. */
  revision: string;
  /** When it became head, in ms since 1970; left out for a revision that became head before the world kept a history. */
  at?: number;
  /** What made it head. */
  source?: "create" | "build" | "agent" | "import";
  /** The note given with the commit. */
  note?: string;
  /** It is the world's head now. */
  head: boolean;
  /** The revision that was the head before it; null for the world's first revision. */
  before: string | null;
  /** How many things it changed against the revision before it; null for the world's first revision, and for one whose file is gone. */
  changed: number | null;
  /** The chats that play it now. */
  chats: { chat: string; name: string }[];
}
```

### `WorldSearchReply`

What the words found in the chat's world, best first, as `world_search` finds it: each thing's ref, what sort it is (person, thing, place, group or quest), its name, its kind's label, where it is (its ref and name; null where it is nowhere), and what the words matched; then how many more were found than are given.

```ts
export interface WorldSearchReply {
  words: string;
  hits: ({ ref: string; kind: "person" | "thing" | "place" | "group" | "quest"; name: string; what: string; where: string | null; whereName: string | null; matched: string; promised?: boolean; settled?: string[]; owed?: string[] })[];
  more: number;
}
```

### `WorldStateLine`

One line of a section of the world state, as data: its kind (the line of the world state's layout that words it: `level_person`, `due`, `quest`, `changed_his`…), how many levels in from its section's point it stands, and the values the layout words it with.

```ts
export interface WorldStateLine {
  kind: string;
  depth: number;
  fields: { [key: string]: JsonValue };
}
```

### `WorldStateSections`

The world state's sections, each as lines in the order the Author is given them; a section the chat's layout does not place is left out.

```ts
export interface WorldStateSections {
  horizon?: WorldStateLine[];
  above?: WorldStateLine[];
  around?: WorldStateLine[];
  outline?: WorldStateLine[];
  passed?: WorldStateLine[];
  due?: WorldStateLine[];
  open?: WorldStateLine[];
  changed?: WorldStateLine[];
  unsettled?: WorldStateLine[];
}
```

### `BoardRange`

One authorized field with UTF-16 positions, omissions and continuation.

Carried as the previous build wrote it: the type `BoardRange` of `src/shared/board.ts`.

### `BoardRead`

The visible runs and their scanned positions at one inventory revision.

Carried as the previous build wrote it: the type `BoardRead` of `src/shared/board.ts`.

### `JournalNote`

One of the Journal's notes: what a turn recorded that the player may read (a line of what happened, as his character knows it, or a beat the story wrote), or what it recorded that took no effect, with why; under the reply its turn made.

Carried as the previous build wrote it: the type `JournalNote` of `src/shared/ledger.ts`.

### `OrgView`

One organization's page as Orgs draws it: the reader's place there, who runs it, its people, positions and delegations, the organizations holding it and held by it, and the packs' sections the reader may see.

Carried as the previous build wrote it: the type `OrgView` of `src/shared/org-view.ts`.

### `PaneAttestations`

Locks and decisions on this revision.

Carried as the previous build wrote it: the type `PaneAttestations` of `src/shared/panes.ts`.

### `PaneBindings`

The reviewed selection for this work.

Carried as the previous build wrote it: the type `PaneBindings` of `src/shared/panes.ts`.

### `PaneCatalog`

The addresses a reader may inspect.

Carried as the previous build wrote it: the type `PaneCatalog` of `src/shared/panes.ts`.

### `PaneCheck`

Evidence for a protected operation at a binding revision.

Carried as the previous build wrote it: the type `PaneCheck` of `src/shared/panes.ts`.

### `PaneDefinition`

The schema stored with this revision.

Carried as the previous build wrote it: the type `PaneDefinition` of `src/shared/panes.ts`.

### `PaneDiff`

Changed part references between two revisions.

Carried as the previous build wrote it: the type `PaneDiff` of `src/shared/panes.ts`.

### `PaneRange`

A field of an immutable revision at UTF-16 offsets.

Carried as the previous build wrote it: the type `PaneRange` of `src/shared/panes.ts`.

### `PaneReceipt`

Recorded state of an artifact operation.

Carried as the previous build wrote it: the type `PaneReceipt` of `src/shared/panes.ts`.

### `PaneResolution`

Effective definitions and their origins.

Carried as the previous build wrote it: the type `PaneResolution` of `src/shared/panes.ts`.

### `PaneResult`

An artifact or selection result with its operation state.

Carried as the previous build wrote it: the type `PaneResult` of `src/shared/panes.ts`.

### `PaneRevisions`

Accessible artifact revisions in storage order.

Carried as the previous build wrote it: the type `PaneRevisions` of `src/shared/panes.ts`.

### `PaneSelection`

The current visible window revision.

Carried as the previous build wrote it: the type `PaneSelection` of `src/shared/panes.ts`.

### `PaneWindow`

The current visible window revision.

Carried as the previous build wrote it: the type `PaneWindow` of `src/shared/panes.ts`.

### `PaneWindowPage`

One section of a selected window revision.

Carried as the previous build wrote it: the type `PaneWindowPage` of `src/shared/panes.ts`.

### `ScenePage`

Recorded events at one scene revision.

Carried as the previous build wrote it: the type `ScenePage` of `src/shared/scene-events.ts`.

### `StateView`

A chat's state as the previous build's play pages take it: its status, its clock, its sheet, its scene, its chips and the rest of what the pages draw.

Carried as the previous build wrote it: the type `StateView` of `src/shared/state-view.ts`.
