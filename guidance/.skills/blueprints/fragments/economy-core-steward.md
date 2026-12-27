---
name: economy-core-steward
description: "Reconcile holdings, trusts and paydays while keeping counted sums separate from rough costs."
blueprint: economy-core
fragmentId: economy-core-steward
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/fragments/economy-core-steward.md
---
# The mill has already paid

Trace the mill through each tier of holdings, subsidiaries, LLCs, LLPs and trusts. Follow shares and stakes to the people behind them. Use `whoseOf` to separate presumed from legal ownership, and keep unrevealed trusts invisible to `presumed_self` summaries and working memory. Check `held_in_trust_for` and `leased_to` on properties, mineral and agrarian leases. Match the signer’s Tier-0 `holds_office_in` `disburse_up_to` and `executor` grants to the account before allowing a collective or estate disbursement.

Balance double-entry accounts and wallets per currency in exact minor units so currency drift remains zero through clearing and `fx_exchange`. Keep a `vague` `ScalarAmount` with its prose and band rather than turning it into `$0.00` or `NaN`. Freeze late fees whenever a recurring flow is marked `disputed`. Set optional `startAtClockMs` and `endAtClockMs` activation windows on recurring flows so obligations never post before `startAtClockMs` or after `endAtClockMs` across both live clock ticks and multi-month skips.

When lore and books disagree, trace the original posting. Use `set_opening_baseline` for starting holdings, `update_account` for account status or governance updates, `amend_prior_ledger` for a wrong entry and `reconcile_account_group` to balance linked accounts to the cent. Check employment and recurring flows before `run_payday_cycle`, sharing the period key with `onPeriodTick` so retries never double-post. Give the debtor an acute Tier-1 Material Pressure strictly from what they know: “Rent’s due and the pay’s short.”
