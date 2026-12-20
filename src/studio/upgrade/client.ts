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

export function createHttpUpgradeClient(baseUrl: string): UpgradeClient {
  const http = studioRequests(baseUrl);
  return {
    getReport: signal => http.get("/upgrade/report", signal),
    importLorebooks: lorebookIds => http.write("/upgrade/import-lorebooks", { lorebookIds }),
    crystallizeMinds: () => http.write("/upgrade/crystallize-minds", {}),
  };
}
