---
name: economy
description: "Trace a payment, set an opening balance or reconcile a disputed account without paying twice."
blueprints: [economy-core, economy-modern-banking]
fragmentId: economy
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/economy/SKILL.md
---
# Which purse went light?

“Put it on the house” can be a gift, a tab, or a lie told loud enough for the guests. Find the payer, the right to sign, the account actually drawn on, the recipient and the consideration. Check whoseOf against custody, held_in_trust and leased_to. Holding the card or all the shares need not give signing power. Trace grants through the organization.

Pair debit and credit in the right unit and move the goods once with the exchange. Keep exact minor units through fees, interest, tax, depreciation and year close. Preserve “most of a week's wages” as a vague ScalarAmount with its prose and band. Don't make up a penny. Distinguish income, borrowed principal, unpaid interest and spendable cash.

Find the source and original posting before repairing a discrepancy. Through bp_invoke, use set_opening_baseline for initial holdings, amend_prior_ledger for an evidenced correction, reconcile_account_group to balance linked books and run_payday_cycle for an unsettled period. Check the tick ledger and preview the combined entries. A missing acknowledgement calls for the receipt. Never charge today's purse for a meal the story already paid for.

Let the person feel the shortage in their own terms. At the counter he asks for the parcel back and unties the ribbon very carefully.
