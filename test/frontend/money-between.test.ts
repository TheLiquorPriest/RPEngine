// Play → People, a person's sheet: Money between you, read from an invented `economy.money` reply of the
// player's own: the accounts they share with the person and the payments between the two, and no
// section where there is nothing. The names and sums are made up.

import { describe, expect, test } from "bun:test";
import { buildCatalog } from "../../src/frontend/ui-registry";
import { moneyBetween } from "../../src/packs/economy/ui/between";
import { decodeFinanceView } from "../../src/packs/economy/ui/decode";
import economyUi from "../../src/packs/economy/ui/index";

const owner = (party: string, name: string, role: string) => ({ party, name, role, share: 50 });

/** The player's money as the panel carries it: a joint account with Wren, a sole account, and flows with Wren and with a landlord. */
const reply = {
  party: "pov",
  name: "You",
  partyKind: "person",
  level: 3,
  accounts: [
    { id: "joint", name: "Joint checking", class: "checking", classLabel: "Checking", cents: 124018, role: "joint", owners: [owner("pov", "You", "joint"), owner("wren", "Wren Alder", "joint")] },
    { id: "mine", name: "Own savings", class: "savings", classLabel: "Savings", cents: 5000, role: "owner", owners: [owner("pov", "You", "owner")] },
  ],
  flows: [
    { id: "pay:ferry", label: "Ferry shifts", kind: "payroll", payer: "wren", payee: "pov", amount: "$120.00", schedule: "weekly", next: "Fri", status: "active" },
    { id: "rent:loft", label: "Loft rent", kind: "rent", payer: "pov", payee: "wren", amount: "$400.00", schedule: "monthly", next: null, status: "active" },
    { id: "old:debt", label: "Old debt", kind: "loan_payment", payer: "pov", payee: "wren", amount: "$50.00", schedule: "monthly", next: null, status: "ended" },
    { id: "bill:power", label: "Power", kind: "utility", payer: "pov", payee: "utility-co", amount: "$60.00", schedule: "monthly", next: null, status: "active" },
  ],
};

describe("Money between you", () => {
  test("lists the accounts the two share and the payments between them, the running ones first, and nothing of the player's other money", () => {
    const between = moneyBetween(decodeFinanceView(reply), "wren");
    expect(between?.accounts).toEqual([{ id: "joint", name: "Joint checking", classLabel: "Checking", cents: 124018, yours: "joint", theirs: "joint" }]);
    expect(between?.payments.map((p) => [p.id, p.from, p.status])).toEqual([
      ["pay:ferry", "them", "active"],
      ["rent:loft", "you", "active"],
      ["old:debt", "you", "ended"],
    ]);
  });

  test("is nothing, so no section, for someone the player shares nothing with, for the player themselves, and without a money view", () => {
    expect(moneyBetween(decodeFinanceView(reply), "stranger")).toBeNull();
    expect(moneyBetween(decodeFinanceView(reply), "pov")).toBeNull();
    expect(moneyBetween(null, "wren")).toBeNull();
  });

  test("the economy pack adds it to the person sheet", () => {
    const catalog = buildCatalog([economyUi]);
    expect(catalog.personParts.map((part) => part.id)).toContain("economy.between");
  });
});
