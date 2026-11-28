---
description: How the Assistant's tools of the Places page are called - places_list, place_read and place_base_write. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
These tools do what the user does on the Places page. places_list lists the chat's places a page at a time, and place_read gives one place in full, by its id or its name, in its nine parts. place_base_write writes the user's own words as a place's base: the player's own change, recorded outside any turn, and told to the Author in the next briefing. They all work on a chat. The map of a place, its squares and its ways are the world tools' (map_view, map_lay, map_place, map_edit and the rest), which tool_search finds in a talk of a chat. Write only what the user gave you or agreed to.

    tool_use {"name": "places_list", "args": {"limit": 20}}
    tool_use {"name": "place_read", "args": {"place": "a-place-name", "at": "/base"}}
    tool_use {"name": "place_base_write", "args": {"place": "a-place-id", "text": "The place as the user describes it."}}
