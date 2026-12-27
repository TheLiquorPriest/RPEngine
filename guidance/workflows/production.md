---
situations: [production]
when: "A high-stakes choice or several linked beats need live play."
requiredArtifacts:
  - id: outline
    kind: BeatOutline
    mustLock: true
    requiresFreshLock: outline
    before: [phase.play, table.seat, beat.dispatch, draft.accept, reply.release]
---
Work back from the first decision that belongs to the player. Keep each entrusted stop distinct. The question at the gate, the notice on the wall and the meeting inside have different witnesses. Never assume the gate opens. Lay out `BeatOutline(Rev)` with `beatIndex`, `partName`, `placeId`, `thresholdClass`, `activeCastIds[]`, per-character `portrayalMode` (`dedicated_agent`, `ensemble_group`, `direct_authorial` or `post_release_agent`), `stakesSummary` and `handoffHinge` for each movement. Inherit or name the real place and `realityId`. Record hour, dependencies and commitments. The Author locks before play. Honor Hold at Outline.

Let the GM ground each hour, the Co-Writer trace obligations and the Stage Director seat collisions in parallel. Exclude Clerk, Keeper and Stage-3 Castlife or off-screen Promise passes from Phase A. Keep knots separate by hearing and attendance. Give a returning person their own earlier perceptions before they speak. Use `dedicated_agent` for contested or high-stakes AI minds, reserve `ensemble_group` or `direct_authorial` strictly for routine low-risk AI portrayals (equitably settled into each persistent session in Stage 2 without echoing unchanged dedicated play) and defer consequential off-screen play to Stage-3 `offscreen_character_beat` Promises so `ClaimGate`-safe persistent sessions run after release without touching released prose. Protect human player agency unconditionally. Use `asked` for an independent answer, `campfire` for exchange, `tabletop` for contested acts and `ruled` for a world decision. Reserve `told` for settled passage. Every `lived` threshold plays in real time. Open `elastic` routine as soon as anyone engages, a material pressure fires or a relationship catches. Keep `transit` spare.

Once a movement's feeds close, the Narrator writes it. The Editor checks the lock, exact voices, artifact witnesses, agency and all three ODCF audits. With no amendment hold, clearance commits and streams `draft.beat_released(k)` while the Narrator begins the next part. Never wait for the rest or wake the Author for approval. Return local repairs directly. Only a genuine `outline_fracture` or live interruption that invalidates remaining play brings the Author back to amend and relock. Protect the released prefix.

Leave the last movement on a live hinge. Hand Back After This Beat keeps the chosen landing, cuts off later work and carries unplayed intentions to the Author's next-turn desk without a wake. Let `run.released` unlock play. Settle only what was released.
