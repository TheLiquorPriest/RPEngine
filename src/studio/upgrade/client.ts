// API-SPEC ch. 11 §10. Counts and per-table digests come from the offline migration report.
import { studioRequests } from "../workshop/http";

export interface UpgradeReport {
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
  getReport(signal?: AbortSignal): Promise<UpgradeReport>;
  importLorebooks(lorebookIds: readonly string[]): Promise<LorebookImport>;
  crystallizeMinds(): Promise<MindUpgrade>;
}

export interface BookSelection {
  worldId: string;
  books: readonly { id: string; title: string; data: unknown }[];
}

export function createHttpUpgradeClient(baseUrl: string, selection?: BookSelection): UpgradeClient {
  const http = studioRequests(baseUrl);
  return {
    async getReport(signal) {
      const report = await http.get<UpgradeReport>("/upgrade/report", signal);
      return selection ? { ...report, lorebooks: selection.books.map(({ id, title }) => ({ id, title })) } : report;
    },
    importLorebooks: lorebookIds => http.write("/upgrade/import-lorebooks", selection ? {
      worldId: selection.worldId, lorebookIds,
      lorebooks: selection.books.filter(b => lorebookIds.includes(b.id)).map(b => b.data),
    } : { lorebookIds }),
    crystallizeMinds: () => http.write("/upgrade/crystallize-minds", {}),
  };
}
