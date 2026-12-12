---
description: How the tools for routines, weather, a person's day and a span's totals are called - gm_routine_edit, weather_set, weather_read, weather_clear, time_day and time_totals. It says how to call them, not when. Delete this file and an agent that finds one of them by search is given no such guide.
---
gm_routine_edit's `op` says which change it is and which other arguments it reads: routine_follow reads any of `mode`, `awareness`, `role` and `skips`, and `default` for one gives the world's own back; routine_block reads `block`, a block's id, and `value`, the block as their routine shapes it; schedule_override reads `schedule`, a schedule's id, and `value`, which is `{"off": true, "until": null}` to take it off (a time in `until` ends that), their own slots, or null to drop this chat's change. A `value` that cannot be read is answered with what it takes. weather_set takes the `region`, or a place for the region it lies in, the weather `state` as the region's climate names its states, and `minutes` to hold it; weather_clear lifts the hold and takes a `state` for the weather it turns to. time_day takes `person` and `day`, counted from today: 0 today, 1 tomorrow, -1 yesterday. time_totals takes `at`, a person (left out, the point-of-view character), and `until`, a time as pass_time reads one: it runs the engine on a copy of the world over the span and gives their money in and out by category and month and their needs at the end, recording nothing. None of these passes time.

Each write also takes `source`, and `precision` and `standing` where you know them.

    tool_use {"name": "weather_set", "args": {"region": "Thornbury", "state": "fog", "minutes": 120, "source": {"from": "prose", "message": "m-12"}}}
    tool_use {"name": "gm_routine_edit", "args": {"op": "routine_follow", "person": "Bram", "mode": "no_invitations", "source": {"from": "prose", "message": "m-12"}}}

weather_set also takes `temp`, and `until` in place of `minutes` (what ends the hold), or `stages` in place of one state: a pattern in order, each stage with its `state`, its `temp`, and its `minutes` or `until`. weather_read reads the weather of a `region` or a place `at` an hour or a beat: what it is then, and where in its course its pattern stands.

    tool_use {"name": "weather_set", "args": {"region": "Thornbury", "stages": [{"state": "rain", "temp": 6, "minutes": 240}, {"state": "sleet", "temp": 1, "until": "dawn"}, {"state": "clear", "temp": -3, "minutes": 600}], "source": {"from": "author"}}}
    tool_use {"name": "weather_read", "args": {"region": "Thornbury", "at": "b-04"}}
