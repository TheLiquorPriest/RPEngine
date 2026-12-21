// CORE §§9.1, 9.3, 10.1. Starter and imported balances use the same account,
// reserve and journal keys that the live ledger updates on the next payment.
import type { RecordKey } from "../sdk/query";

export interface InitialRecord extends RecordKey {
  data: Record<string, unknown>;
}

export function openingBalance(accountId: string, ownerEntityId: string, label: string, currency: string,
  minorUnits: number, balanceMinor: number, worldClockMs: number, stateSeq: number,
  previous = 0, reserveBalance = 0): InitialRecord[] {
  if (!Number.isSafeInteger(balanceMinor) || !Number.isInteger(minorUnits) || minorUnits < 0 || minorUnits > 100 ||
    !currency || accountId.startsWith("economy.")) throw new TypeError("Invalid opening balance");
  const blueprintId = "economy-core", clearing = "economy.clearing:" + currency;
  const change = balanceMinor - previous, amountMinor = Math.abs(change);
  if (!Number.isSafeInteger(change) || !Number.isSafeInteger(reserveBalance - change))
    throw new RangeError("Balance change exceeds the supported precision");
  const format = (n: number) => {
    const s = String(Math.abs(n)).padStart(minorUnits + 1, "0");
    return (n < 0 ? "−" : "") + (minorUnits ? s.slice(0, -minorUnits) + "." + s.slice(-minorUnits) : s) + " " + currency;
  };
  function account(id: string, balance: number, reserve: boolean): InitialRecord {
    return { blueprintId, tableId: "accounts", recordId: id, data: {
      accountId: id, ownerEntityId: reserve ? null : ownerEntityId, currency, minorUnits, amountMode: "exact",
      kind: reserve ? "clearing" : "cash_wallet", label: reserve ? "Reserve · " + currency : label,
      balanceMinor: balance, worthMinor: balance, availableMinor: reserve ? 0 : Math.max(0, balance),
      positionTags: reserve ? ["Reserve"] : ["Customer account", "Asset"], tags: [],
      status: "active", statusLabel: "Active", balanceLabel: format(balance),
    } };
  }
  const records = [account(accountId, balanceMinor, false), account(clearing, reserveBalance - change, true)];
  if (amountMinor) {
    const postingId = JSON.stringify(["opening", accountId, stateSeq]);
    records.push({ blueprintId, tableId: "journal_postings", recordId: postingId, data: {
      postingId, currency, minorUnits, amountMinor, amountLabel: format(amountMinor), worldClockMs, stateSeq,
      creditAccountId: change > 0 ? clearing : accountId, debitAccountId: change > 0 ? accountId : clearing,
      memo: "Opening balance · " + label, tags: [],
    } });
  }
  return records;
}

export function charter(id: string, label: string, kind: string, quorumPercent = 50, signatoryThreshold = 1) {
  const orgKind = kind === "company" ? "business" : ["guild", "institution", "crew", "court"].includes(kind)
    ? "organization" : kind === "family" ? "household" : kind;
  return { charterId: id, collectiveEntityId: id, label, orgKind, quorumBps: quorumPercent * 100,
    passThresholdBps: 5001, signatoryThreshold, voteBasis: "members", status: "active" };
}

export function garment(id: string, label: string, ownerEntityId: string, condition: string, isWorn: boolean,
  slot = "outer", layerOrder = 0, warmthRating = 0) {
  return { garmentId: id, itemEntityId: id, ownerEntityId, condition, label, isWorn, slot, layerOrder, warmthRating,
    wearStatus: isWorn ? "Wearing" : "Stored", slotLabel: slot[0].toUpperCase() + slot.slice(1).replaceAll("_", " "),
    concealment: "visible", concealmentLabel: "Visible" };
}

export function abilityProfile<T extends {
  abilities: Record<string, number>; skills: Record<string, { rank: number }>; conditions: string[];
}>(id: string, label: string, sheet: T) {
  return { ...sheet, ownerEntityId: id, label, status: "active", slotSummary: "None",
    skillSummary: Object.entries(sheet.skills).map(([key, skill]) => key + " " + skill.rank).join(", ") || "None",
    conditionLabel: sheet.conditions.join(" · ") || "None",
    abilitySummary: Object.entries(sheet.abilities).map(([key, n]) => key[0].toUpperCase() + key.slice(1) + " " + n).join(" · ") };
}

export function characterSheet(id: string, label: string, templateTitle: string,
  numericFields: Record<string, number>, textFields: Record<string, string>, clock?: string): InitialRecord[] {
  const blueprintId = "sheets", progress = { label: clock, filled: 1, segments: 6, phase: "In progress" };
  const records: InitialRecord[] = [{ blueprintId, tableId: "character_sheets", recordId: id, data: {
    ownerEntityId: id, status: "active", label, templateTitle, numericFields, textFields, tags: [], conditions: [],
    formulas: [], derived: {}, provenance: "None", badgeLabel: "No tags or conditions", traitSummary: "No traits", traitCount: 0,
    fieldSummary: Object.entries({ ...numericFields, ...textFields }).map(([k,v]) => k + " " + v).join(" · ") || "No attributes",
    clockCount: clock ? 1 : 0, clockSummary: clock ? clock + " 1/6" : "No clocks", ...(clock && { currentClock: progress }),
  } }];
  if (clock) records.push({ blueprintId, tableId: "sheet_clocks", recordId: JSON.stringify([id, "progress"]),
    data: { ...progress, ownerEntityId: id, sheetId: id, id: "progress", status: progress.phase, progress: "1/6" } });
  return records;
}
