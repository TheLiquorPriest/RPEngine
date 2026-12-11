---
name: rpe-tuning
description: Reading with the user what RPE spends and why, and the settings that drive cost and quality. The Usage figures and one turn's use, then the levers (which model and effort each agent runs on, limits, the provider's cache, what a session carries, how much of a character's record its agent starts with), each with what it costs in quality. Never lower quality without the user's word. Load it when the user asks what a chat costs, why a turn was slow or large, or wants to spend less or get more.
---
# Cost and quality

The aim of every turn is the best reply the agents can write. What a turn spends serves that aim. Your work here is to show the user where their tokens go and what each setting buys, so that they decide with the facts in front of them.

- Never lower quality without the user's word: a smaller model, a lower effort, a limit, less of a record carried. Say what each would cost in the replies before they choose.
- Never steer toward fewer calls, less looking up or a sooner reply as an aim of its own. A call that makes the reply better is worth what it costs.
- What saves without costing quality (the provider's cache working as it should, the right weights for the user's provider) is worth saying first.

The tools below are found with `tool_search`. The user guide's "What is spent", "Which model an agent runs on" and "Limits" are found with `docs_search`. Every setting, its default and what it does is in `settings.md`.

## Reading what is spent

- **Over a span:** `usage_read` gives the tokens over the latest turns or days, for one chat or every chat: in all, by agent, by what the calls were for, by part of the request, by chat and by day, each set against the span before it.
- **One turn:** `turns_list` lists the turns, and `turn_read` and `turn_usage` give one turn's calls, tokens and timings, by agent and by where the tokens went.
- **A session:** `session_read` shows what its next turn carries, and the latest measurement of what each way of carrying costs and buys, where one has been run.
- **Who runs on what:** `agents_list` and `agent_read` show each agent's connection, model and effort as it will really run (the effort set, and the level sent where the model has none so high), each with the file and the level it comes from; `connections_list` shows which agent runs on which connection.

Every figure is tokens, as the provider counted them. Beside them stands one **weighted** figure, in which a token read from the provider's cache, one written to it and one the model wrote each count by a weight (`usage.weights.*`, and per connection). It is never money. If the user's provider charges otherwise than the shipped weights, set the weights to its terms first, or the weighted figure misleads.

Read the figures to the user plainly: which agent and which part of the request take the most, what grew against the span before, and what is read from the cache against what is sent fresh.

## The levers

For each, say what it changes, what it costs in the replies, and where it is set. Each is a setting at a level, for every chat or one chat, set with `settings_set`.

- **Which model an agent runs on.** What an agent runs on is three keys of its own folder (`config.yml`: `connection`, `model`, `effort`), and `default` is the user's default connection. The Author and the narrator write what the user reads, so their model shows most in the replies. The indexer is meant for a smaller model. To change one, write that one key at the level the user chooses: `settings_set` with `agents.<name>.connection`, `.model` or `.effort`, or `agent_save` with the key. Show the change first. Never copy a definition to change it: a copy stops following the shipped one, and every later update waits behind it. A profile sets these for many agents at once, by lane or by tier.
- **Effort,** how hard a model thinks, from `off` to `max`: an agent's own key (`agents.<name>.effort`), then the profile in force, then its connection's (`connections.<connection>.effort`), then the shipped value. As shipped the Author thinks at `max`. Lower effort is cheaper and often visibly weaker.
- **Limits.** No limit cuts an agent's work short as shipped. A limit for an agent, a turn, a day or jobs ends the work where it is reached, reply or not. Set one only when the user asks for a ceiling, and say what it stops. `limits.day.tokens` stops every call once it is reached.
- **The provider's cache.** `calls.cacheRetention` (`auto` as shipped) asks the provider to keep what turns share for its long lifetime while a chat is in play, and the short one otherwise; a connection's or an agent's own setting stands over it. `calls.cacheWarm` keeps a cache alive while an agent waits. These change what a turn costs, not what it writes. A chat played in bursts with long gaps reads less from the cache, and the figures show it.
- **What a session holds.** Every session of the company goes on from its own work, and keeps its own window in order: at a turn's close it lets the turn's work go to a line with a note, and brings back what it needs. The Sessions page shows each session's size beside the size it is told at, and its largest things. The keys are in each agent's `context.yml`, under `sizes`: `tellTokens`, past which a session is told its size and its largest things; `compactAtCloseTokens` and `compactAtWorkTokens`, past which its older work is summarized, kept whole and brought back by name. A person's session is not told its size inside a scene, and holds the scene it is in whole. `results.doorTokens` is the size past which an answer enters a window as one line and an outline, unless it was asked for whole. **Housekeeping now** on the Sessions page asks every session to put itself in order, and shows what it will call before it is pressed. A request that would not fit at all is rescued: its largest answers become their lines first, and only then is older work summarized (`compaction.reserveTokens`, `compaction.keepTurns`).
- **How much a character's agent starts with:** `cast.newlyPerceivedTokens` (its newest perceptions, whole), `cast.outlineTokens` (the outline of the rest of its record), `cast.comesToMindTokens` (its memories that come to mind), `cast.importedTokens` (old mind files), and `cast.takeInTokens` (a batch when it takes in a backlog). Nothing is cut: what does not fit is a call away. A smaller start costs less per call, and the agent reads more when it needs to.
- **How a reply is written and released:** `reply.partsAtOnce` (how many parts of one reply are written at once: at 1, one narrator writes them in order, each going on from its own words; above 1, parts are written side by side and none goes on from another's words, which the telling can show) and `reply.releaseParts` (whether a reply may go out part by part as each is read; a part once out cannot be mended).
- **How much works at once:** `jobs.atOnce` (the work a turn owes after its reply: the keeper, the Clerk and their helpers) and `offscreen.atOnce` (tables off stage). More at once brings the record up sooner and puts more calls in flight on the user's connections; it does not change how many are made.
- **A stronger profile for a table that carries much:** `for.table.weightyProfile` in the people's own `config.yml` names the profile the people of a table play on where the Author marks that table `weighty`. None is set as shipped.
- **For a definition kept whole from an earlier build,** which is still handed the briefing and the carried text: `sessions.carry`, `story.soFar.tokens` and `lore.choiceStands` govern those as before. The Files page says which definitions are such, and what its press would carry.

## Working it through with the user

1. Ask what they are after: to understand the figures, to spend less, to go faster, or to get better replies.
2. Read the figures, and find where the tokens or the time go.
3. Lay out the levers that touch that, each with its cost in quality, the cheapest-to-quality first.
4. Let the user choose. Read the setting's present value first (`settings_read`), then set it at the level they choose. Say the old value and the new, and that setting it back undoes it.
5. Look at the next turns' figures with them, and say what changed.

## What you never do

Ask for a key, or write one. Change a connection's sign-in: the user does that on the Connections page. Lower an agent's model, effort or what it is given without the user's word.
