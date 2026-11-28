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
- **Who runs on what:** `agents_list` and `agent_read` show each agent's connection, model and effort as it will really run (the effort set, and the level sent where the model has none so high); `connections_list` shows which agent runs on which connection.

Every figure is tokens, as the provider counted them. Beside them stands one **weighted** figure, in which a token read from the provider's cache, one written to it and one the model wrote each count by a weight (`usage.weights.*`, and per connection). It is never money. If the user's provider charges otherwise than the shipped weights, set the weights to its terms first, or the weighted figure misleads.

Read the figures to the user plainly: which agent and which part of the request take the most, what grew against the span before, and what is read from the cache against what is sent fresh.

## The levers

For each, say what it changes, what it costs in the replies, and where it is set. Each is a setting at a level, for every chat or one chat, set with `settings_set`.

- **Which model an agent runs on.** An agent's definition names its connection (`model:`), and `default` is the user's default connection. The Author and the narrator write what the user reads, so their model shows most in the replies. The indexer's file says it is meant for a smaller model. To change a definition, save the user's own copy with `agent_save`, showing the change first.
- **Effort,** how hard a model thinks, from `off` to `max`: an agent's `agents.<definition>.effort`, over its connection's `connections.<connection>.effort`, over its definition. As shipped the Author thinks at `max`. Lower effort is cheaper and often visibly weaker.
- **Limits.** No limit cuts an agent's work short as shipped. A limit for an agent, a turn, a day or jobs ends the work where it is reached, reply or not. Set one only when the user asks for a ceiling, and say what it stops. `limits.day.tokens` stops every call once it is reached.
- **The provider's cache.** `calls.cacheRetention` (`auto` as shipped) asks the provider to keep what turns share for its long lifetime while a chat is in play, and the short one otherwise; a connection's or an agent's own setting stands over it. `calls.cacheWarm` keeps a cache alive while an agent waits. These change what a turn costs, not what it writes. A chat played in bursts with long gaps reads less from the cache, and the figures show it.
- **What a session carries.** `sessions.carry`: `continuing` (the Author's earlier turns as it did them), `records` (its own record of each) or `nothing` (only the scene's opening summary). Continuing gives the Author most of its own working, and costs most per turn. The session's measurement shows the trade where one was run. Compaction summarizes a session's earlier turns when a call would not fit, keeping the newest whole (`compaction.reserveTokens`, `compaction.keepTurns`).
- **How much a character's agent starts with:** `cast.newlyPerceivedTokens` (its newest perceptions, whole), `cast.outlineTokens` (the outline of the rest of its record), `cast.comesToMindTokens` (its memories that come to mind), `cast.importedTokens` (old mind files), and `cast.takeInTokens` (a batch when it takes in a backlog). Nothing is cut: what does not fit is a call away. A smaller start costs less per call, and the agent reads more when it needs to.
- **The story and the lore in the briefing:** `story.soFar.tokens` (how much of the story so far the Author is given) and `lore.choiceStands` (whether lore the Author let go stays let go into the next turn).

## Working it through with the user

1. Ask what they are after: to understand the figures, to spend less, to go faster, or to get better replies.
2. Read the figures, and find where the tokens or the time go.
3. Lay out the levers that touch that, each with its cost in quality, the cheapest-to-quality first.
4. Let the user choose. Read the setting's present value first (`settings_read`), then set it at the level they choose. Say the old value and the new, and that setting it back undoes it.
5. Look at the next turns' figures with them, and say what changed.

## What you never do

Ask for a key, or write one. Change a connection's sign-in: the user does that on the Connections page. Lower an agent's model, effort or what it is given without the user's word.
