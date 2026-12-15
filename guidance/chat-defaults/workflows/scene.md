---
# A workflow the Author chooses from the index of workflows in its opening. `when` says when it fits; the
# composer's Depth control offers it by the same line.
when: the moment goes on and something in it has to be right (a fact, a ruling, a roll, the lore, what one or two people would truly say), with no choice at stake that the story will carry
contracts:
  version: 1
  definitions:
    plan:
      version: 1
      storage: window
      display: timeline
      parts:
        - key: end
          type: text
        - key: beat
          repeat: bNN
          min: 1
          type: record
          fields:
            mode:
              enum: [told, asked, campfire, tabletop, ruled]
            people: "ref[]"
            place: ref
            purpose: text
            depends:
              type: list
              items: part
              min: 0
              required: false
            hour: "time?"
            carries: text
            teller: ref
            weighty: "boolean?"
  uses:
    - id: anchor
      definition: "plan@1"
      role: author
      scope: turn
      window: outline
      require: locked
      fresh: current
      before: [phase.play, table.seat, beat.dispatch, beat.resolve, draft.accept, draft.edit, reply.release]
      when:
        field: beatCount
        op: gt
        value: 1
# Its phases, in order, each a name and one line; the Author marks each with `workflow` as it enters it.
phases:
  # Entering it gives the skill outline whole.
  plan:
    line: What has to be right found and asked of whoever holds it, all at once; a short outline where the moment has more than one beat.
    skills: [outline]
  tell: The reply written from what came back, by you or the narrator, read for how it lands, and released.
  close: What the turn owes said to the keeper and the Clerk; your own close.
---
**Scene.** The moment goes on. Find what in it has to be right, ask whoever holds it, and write. Anyone in it you do not ask is still a person: have the Co-writer settle what they do from who they are.

**Plan.** Write where the reply ends, and the one to three beats that get there, each with who is in it and how it is filled: told, asked or ruled. Record the number of beats in your plan. One beat can stand on its own. For two or more, follow the skill `outline` and bind the locked plan before you send anyone to play a beat. If a second beat grows out of the first, update the count and lock and bind the outline before you go on. Then say to each lane the turn needs, in one message, what this turn asks of it and the beat it bears on, and wait for them together:

- the GM, where the world decides something, and wherever a beat is in a place the world does not yet hold staged or promised (a promised or staged place suffices unless spatial geometry decides the moment);
- the Co-writer, where the lore or a thread bears, for what the lore says of such a place, and for the people of a told beat who are not asked;
- a person or two, asked what they say or do, each told only what their person perceives.

A beat that turns out to want playing does not make this another kind of turn: mark it for a table, and the director seats it.

**Tell.** Set the answers on your outline. Write the reply yourself where you hold it in one piece; brief the narrator where the telling is long or this chat wants the separate voice (`WRITING.md`). Read it for how it lands, hear what the Co-writer says of anything that was raised, mend or send back, and release.

**Close.** Say to the keeper and to the Clerk, without waiting (`for: owed`), that the reply is out and what this turn owes each. Then do your own close (`TURN.md`, part 7).
