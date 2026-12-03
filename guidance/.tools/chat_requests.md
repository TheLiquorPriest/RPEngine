---
description: How the Assistant's tools of a chat's requests are called - requests_list, request_hold, request_withdraw, request_again and request_drop. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
These tools hold what the user asks for beside their words, as the chat's page does. requests_list says what waits for the next message; request_hold holds a composer control's ask (depth or swipe) for it; request_withdraw takes one that waits back; request_again holds a panel's press that a turn did not carry out for the next message, and request_drop lets it go. A panel's own tap is held with play_hold of the player family, and what a turn was told is in turn_read. They all work on a chat.

    tool_use {"name": "requests_list", "args": {}}
    tool_use {"name": "request_hold", "args": {"kind": "depth", "choice": "a-choice-the-control-offers"}}
    tool_use {"name": "request_withdraw", "args": {"request": "a-request-id"}}
