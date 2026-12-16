---
# A workflow the Author chooses from the index of workflows in its opening. `when` says when it fits; the
# composer's Depth control offers it by the same line.
when: the story turns on this reply - a choice that will be carried, several people acting at once, a contest, a scene opened or closed, a secret moved, or a message the player plainly put weight on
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
# Its phases, in order, each a name and one line; the Author marks each with `workflow` as it enters it.
phases:
  # Entering it gives the skill outline whole.
  plan:
    line: What the story needs and what the world holds asked of the Co-writer and the GM at once; the outline worked back from its end, each beat filled by what it carries, then locked.
    skills: [outline]
  # Entering it gives the skill table whole.
  play:
    line: The tables seated in the story's order and played, the ruled beats ruled, those who are told settled, and the first part written meanwhile; the outline amended where play went otherwise.
    skills: [table]
  tell: The later parts written in the reply's order; the whole read for how it lands, mended, and released.
  close: What the turn owes said to the keeper, the Clerk and the director; your own close.
---
**Production.** The story turns on this reply. Plan it from its end. Give the people their moments to play, in the story's order. Let what can run together run together. Tell the rest from who the people are.

**Plan.** In one message, so that they work at once: say to the Co-writer what the moment is and what you need to know of what the story wants; to the GM, what must be true, possible and due; to the director, that the turn will seat tables and who is likely at them. The Co-writer and the GM answer in outline form, and ask each other directly where the two must agree. Then work the outline as the skill `outline` says: the end, then each beat back to the player's action, each with where it happens, what it stands on, its hour, what it carries and how it is filled. Lock the outline and bind that revision to `anchor` before you enter `play`. Check that the people who will work from it can read the parts they need.

If the player asked to see the locked outline in the turn settings, use `say` with `to` set to `@player` and `wait` set to true. Name the locked `outline` window and its revision, explain the beats and ask what they would change before play. Go on means they have no further instructions. If they change the plan, amend it, lock it and bind the new revision. Their answer leaves the lock requirement in place.

**Play.** When the outline is locked, in one message: to the director, the beats to be played and asked; to the GM, the beats to be ruled; to the Co-writer, the beats to be told and who is in them; to the narrator, what the whole reply is and its first part, where that part's beats already stand. Then the lanes work, and none of it waits on you. The director seats the tables by what each stands on and by its hour. The GM builds what each beat stands on, moves the clock as the play reaches each beat, and rules. The Co-writer settles the people of the told beats and weighs what the referees raise. The narrator writes the first part.

Read each table’s close as it comes. Where play went otherwise, amend the beat with the reason. Lock and bind the changed outline again. Let each person whose work depends on the change know what to use before they go on. Look in on any table you want to, and direct it through its referee. Decide what the Co-writer puts to you. Write the briefs for the later parts as their beats come to stand.

**Tell.** Brief each later part in the reply's order (`WRITING.md`). Read the whole for how it lands. Where a second pair of eyes would help, have the editor read it too. Mend a part, send it back with a direction, or ask a table for another take of a beat. Before release, use `contract_check` for `reply.release`. Check that `anchor` still names the current locked outline and that the reply follows the beats as played. If the plan changed, review the affected parts and bind the new lock before releasing the reply.

**Close.** Say to the keeper, the Clerk and the director, without waiting (`for: owed`), what the turn owes each (`TURN.md`, part 7). Then do your own close.
