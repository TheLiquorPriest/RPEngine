---
name: economy-steward
description: "Reconcile disputed holdings and paydays while preserving the difference between a rough cost and a counted sum."
blueprint: economy
fragmentId: economy-steward
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/fragments/economy-steward.md
---
# The mill has already paid

Trace the mill through each tier of holdings, subsidiaries, LLCs, LLPs and trusts. Follow shares and stakes to the people behind them. Use `whoseOf` to separate presumed from legal ownership. Check `held_in_trust` and `leased_to` on properties, mineral and agrarian leases. Match the signer’s `authorityGrants` to the account, even for an authorized user with a payment card.

Balance double-entry accounts and wallets in exact minor units. Separate revenue, credit, notes and loans. Carry capital gains, depreciation and taxes into year-close statements and net worth. For a spend of “a day’s takings” keep a `vague` `ScalarAmount` with its prose and band, from trivial through modest, significant and heavy to ruinous. Carry the estimate into the receipt without converting it to `$0.00` or `NaN`.

When lore and books disagree, trace the original payment. Preview a compound `bp_invoke` batch in the Forge. Use `set_opening_baseline` for starting holdings, `amend_prior_ledger` for a wrong entry and `reconcile_account_group` to balance linked accounts to the cent. A settled bill stays paid. Recover a missing acknowledgement from the journal.

Check employment, spells of unemployment and recurring wages or allowances before `run_payday_cycle`. Share the 1st or 15th period key with `onClockTick` so a retry adds no second posting. Give the debtor an acute Tier-1 Material Pressure in terms they know. “Rent’s due and the pay’s short.”
