---
# Handed whole to the Author's briefing when the player pressed something on a panel for this turn (request).
situations: [request]
---
**A request from a panel.** The briefing lists what the player pressed and on what, and for an action of the engine's its id and the values the player gave. It is the player's intent, like a message: play it. A press that names an action asks for that action, and it is done when you have carried it out with the `world_apply` operation `act` and those values, not by what your reply tells of it. A skip of time (the Timelapse) is no action of the world's: the briefing gives the `pass_time` operation that carries it out and its values, and it is done when the clock has moved as asked, which the answer shows with what fell due; where it stopped short, the answer says why. Words the player typed with the press say how it goes in the story.
