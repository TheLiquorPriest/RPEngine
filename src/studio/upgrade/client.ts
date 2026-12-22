// API-SPEC ch. 11 and UX §9.10. Counts and per-table digests come from the offline migration report.
import { collectionPage,type CollectionPage,studioRequests } from "../workshop/http";

export type Tier = "objective_truth" | "meta_secret" | "shared_belief";
export type Book = { collectionId:string;title:string;epistemicTier?:Tier;enabled?:boolean };
export type Assignment = { collectionId:string;epistemicTier:Tier };
export type Triage = { worldId:string;branchId:string;assignments:Assignment[];expectedHeadSeq?:number };
export interface UpgradeReport {
  worldId?: string;
  branchId?: string;
  headSeq?: number;
  backupVerified?: boolean;
  sourceUntouched?: boolean;
  unclassifiedBooks?: readonly Book[];
  counts?: Partial<Record<"canon"|"retcons"|"tableBoundaries"|"unconfirmedMentions"|"importedReferences"|"inactiveLegacyScripts",number>>;
  worlds: number;
  branches: number;
  turns: number;
  castMinds: number;
  floorPlans: number;
  financialAccounts: number;
  centDrift: number;
  tables: readonly { table: string; sourceCount: number; targetCount: number; sha256: string; verified: boolean }[];
  lorebooks: readonly { id: string; title: string }[];
  legacyMinds: number;
}
export interface LorebookImport {
  importedCollections: number;
  convertedSecretBlocks: number;
}
export interface MindUpgrade {
  upgradedCast: number;
}
export interface UpgradeClient {
  transport?: ReturnType<typeof studioRequests>;
  triageBooks?(request:Triage): Promise<unknown>;
  getReport(signal?: AbortSignal): Promise<UpgradeReport>;
  importLorebooks(lorebookIds: readonly string[], worldId?: string): Promise<LorebookImport>;
  crystallizeMinds(): Promise<MindUpgrade>;
}

export interface BookSelection {
  worldId: string;
  books: readonly { id: string; title: string; data: unknown }[];
}

export function createHttpUpgradeClient(baseUrl: string, selection?: BookSelection): UpgradeClient {
  const http = studioRequests(baseUrl);
  return {
    transport:http,
    triageBooks: request => http.write("/upgrade/triage-books",request),
    async getReport(signal) {
      const report = await http.get<UpgradeReport>("/upgrade/report", signal);
      return selection ? { ...report, lorebooks: selection.books.map(({ id, title }) => ({ id, title })) } : report;
    },
    async importLorebooks(lorebookIds, worldId) {
      if (!selection) return http.write("/upgrade/import-lorebooks", { lorebookIds, worldId });
      const branches = await http.get<CollectionPage<{ branchId: string; disposition: string; parentBranchId?: string }>>(
        "/worlds/" + encodeURIComponent(selection.worldId) + "/branches");
      const roots = collectionPage(branches).items.filter(b => !b.parentBranchId && b.disposition === "live");
      if (roots.length !== 1) throw Error("Choose a world with a primary branch.");
      return http.write("/upgrade/import-lorebooks", {
        worldId: selection.worldId, branchId: roots[0].branchId, lorebookIds,
        lorebooks: selection.books.filter(b => lorebookIds.includes(b.id)).map(b => b.data),
      });
    },
    crystallizeMinds: () => http.write("/upgrade/crystallize-minds", {}),
  };
}
