---
situations: [scene]
when: "A focused exchange depends on a particular fact, choice or ruling."
requiredArtifacts:
  - id: outline
    kind: BeatOutline
    mustLock: true
    requiresFreshLock: outline
    before: [phase.play, table.seat, beat.dispatch, draft.accept, reply.release]
    when:
      field: beatCount
      op: gt
      value: 1
---
Begin where the last words put pressure on someone. A hand is out for the key. Who owns it, who has it, who can see the other hand closing? Let the Co-Writer, GM and Stage Director answer their independent questions together. Give each active person only what reached them. Check the quiet companion's stake before the draft. A hand held out proves no transfer.

Mark the real place, `realityId`, threshold, active people, per-character `portrayalMode` (`dedicated_agent`, `ensemble_group`, `direct_authorial` or deferred `post_release_agent` via `offscreen_character_beat` Promise), stakes and handoff of each movement. Assign `dedicated_agent` when dialogue, resistance, secrecy or choice matters; reserve `ensemble_group` and `direct_authorial` for routine, low-risk AI portrayals that settle back into each character's persistent session after release. Never override a human player seat's agency. A single exchange can proceed without a mandatory outline. When `beatCount > 1`, lock the current BeatOutline before play. Honor an armed Hold at Outline. Play the actual approach, hesitation, answer and cost of a `lived` moment. Cross only uneventful time in summary. Never reach past a player's opening to accept, refuse or change course.

The Narrator drafts each named part as its dependencies settle. The Editor checks the current plan, agency, speech and artifact witnesses, rejects compression and filler, and requires an open final hinge. With no Amend Outline hold, clearance streams the part immediately as the next begins. No routine Author review. Escalate a broken plan as `outline_fracture`. Hand Back After This Beat keeps the cleared end and saves the unplayed horizon. Only the released stretch goes to settlement.
