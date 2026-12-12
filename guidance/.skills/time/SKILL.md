---
name: time
description: The clock, the calendar and the needs that rise with them. How to let time pass, what to do with the list of what it brings due, how to handle a long skip, and how a meal, a night's sleep or a rest is recorded so that hunger, fatigue and the other needs come down. Load it when more than a moment passes, when the date, the hour or the weather matters, or when someone eats, sleeps or rests.
---
# Keeping the time

The world has one clock for the chat. The world state shows the date, the hour and the weather, each with the level of the world it comes from. The world state is what is true now and a record says what was true then, so the clock is paused only while the world state says it is paused for this scene: a record that says it was paused does not hold it.

## Letting time pass

`world_apply` with a `pass_time` operation: how long, or until when. A time is read as it is written: a date and time, a clock time (22:00, noon), a part of the day the world's calendar names, or a counted span (two hours). Words that count nothing (a while) and a part of the day the calendar does not name are refused with what a time takes.

- Pass the time the story took. A conversation is minutes. A meal is an hour. A night's sleep is a night. If the prose does not say, choose plainly and say what you chose.
- The turn's clock is the GM's alone to move, between beats. A table counts its own time in its own trial, and a table off stage plays the hours it was handed (`SIMULATION.md`). Time passed twice is time passed twice: look at the clock before you pass more.
- In a fight or a chase on a room grid, time moves in the grid's own step, a few seconds a round. Pass it as `rounds` (the scene's grid says how long each is) or as `seconds`; do not add minutes on top. The round tool already moves the clock by the rounds it plays: do not pass those again.

## What time brings due

The answer to `pass_time` has two parts.

What the world's own records arrange over the span happens as the clock passes it, in its order, and the answer's `ran` says what: pay, bills, standing payments, interest and fees, and a schedule that sets an owner's own value (a business's hours), each recorded, with `times` where it happened more than once. Nothing in `ran` needs a decision, and none of it is recorded again with `pay`.

What is left to you is listed in `due`: where people's routines now put them, who arrives, a need that crossed a threshold (hunger, sleep), an effect that ended, something the Author scheduled, a change in the weather or in prices. It is a list of things to decide. The tool applied none of what `due` lists. The GM decides each item as it moves the clock. An item nobody decides did not happen: a person listed at school at 8:00 is still at home. This is how it is recorded:

1. For each item, what happened: it happened as scheduled, it happened differently, or it did not happen and why.
2. Each decision is recorded with the ordinary operations (`move`, `set`, `pay`, `fact`), or with the engine's own action where there is one: a need that was met is recorded as the next part says.
3. The Author is told what the time brought. An arrival or an ending effect may change the scene.

## Needs

Hunger, fatigue, social and fun rise with the clock, and they come down only when the engine records that something met them. Passing the minutes of a meal does not meet hunger. What meets a need is one of the engine's actions, carried out with the `world_apply` operation `act`:

- **Hunger:** `eat` (`minutes`). **Fatigue:** `sleep` (`minutes` for a nap or a stated length; left out, a night's). **Social:** `chat_with` (`target`, `minutes`), a while with someone. **Fun:** `rest` (`minutes`). `get_up` ends a sleep or a rest, and `accept_invitation` (`host`) says yes to an invitation.
- `who` is the one who eats, sleeps or rests; left out, the player's character. `world_query` at `ruleset` lists every action the world has; a call that leaves out what its action asks for is answered with what it needs.
- `act` passes no time. Its answer gives the action's own minutes, and the GM, or a referee in its table's own time, passes them with `pass_time` after it, once.
- A requirement of the action that does not hold is told in the answer, and the action is carried out all the same; `SIMULATION.md` says what to do with that report.
- A thirty-minute meal, paid for apart with `pay`; hunger is met when the meal ends and rises again from there:

```
world_apply {"operations": [{"op": "act", "action": "eat", "who": "Mara", "params": {"minutes": 30}, "source": {"from": "prose", "message": "m-0412"}}, {"op": "pass_time", "minutes": 30, "source": {"from": "prose", "message": "m-0412"}}]}
```

- A night's sleep: she goes to her bed if she has one, her activity is sleep until 07:00, and her fatigue is met at 07:00:

```
world_apply {"operations": [{"op": "act", "action": "sleep", "who": "Mara", "source": {"from": "prose", "message": "m-0415"}}, {"op": "pass_time", "until": "07:00", "source": {"from": "prose", "message": "m-0415"}}]}
```

A principal who sleeps dreams: the keeper asks them to, after the reply.

## A long skip

When the story jumps days or weeks:

1. Try the span first: what will come due in it, and when? (`trial`; the workflow `skip` says how a span is tried, planned and kept.)
2. Split the span where something due would change what comes after it: a deadline, an arrival, a season turning. Pass the time one stretch at a time.
3. For people off stage, the director sees to what they did meanwhile (the skill `offscreen`). A principal for whom days pass dreams: the keeper asks them to.
4. Wages, rent and the rest of what accounts and jobs arrange happen as the clock passes them: do not record them. What does not is the routine remainder of a person's days (meals, sleep, rest), which meets their needs only when it is recorded with `act`. A need is kept as the minute it was last met, so for a stretch of days what the needs stand on is the last meal and the last night's sleep: record those with `act` among the `pass_time`s of one `world_apply` call, for each person who matters, and say in the story what the days between held. `time_totals` (found with `tool_search`) gives a person's totals for a span as numbers: the money as `pass_time` will record it, each payday and bill once, and where each need would stand if their days were lived as the world's routines have them. It records nothing.
5. The engine runs those records over a year at most in one `pass_time`. A longer jump stops where the year ends, the answer says so, and the rest is passed with another `pass_time`.

## Setting the clock

If the clock is wrong (the story says dusk and the clock says noon), set it with a `set` operation on the time. The prose is its source. Time set backwards is reported, and `SIMULATION.md` says what to do with a report.

In a chat with no world the clock has no date until you set one: nobody chose its start, so no date is shown to anyone, and times are given as how long from now. `set` the time, or `pass_time` `until`, with a date and a time (YYYY-MM-DD HH:MM), once the story says when it is. A span or a time of day alone only moves the clock.

## The rest

The calendar's holidays, a person's routine, schedules, the weather: each has a tool of its own, found with `tool_search`.
