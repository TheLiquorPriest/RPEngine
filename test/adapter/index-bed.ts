// The PostgreSQL index store on an isolated test DB for adapter IndexFeed tests.

import { lineLog } from "../../src/app";
import { IndexFile } from "../../src/app/index-file/index-file";
import { IndexFeed } from "../../src/adapter/lumiverse/index-feed";
import type { LumiverseReads } from "../../src/adapter/lumiverse/reads";
import { openTestPgDb } from "../helpers/pg-test";

export interface IndexBed {
  index: IndexFile;
  feed: IndexFeed;
  db: import("../../src/store/postgres").PgDb;
  path: string;
  close(): Promise<void>;
}

export async function openIndexBed(reads: LumiverseReads, user: string): Promise<IndexBed> {
  const log = lineLog(() => undefined);
  const pg = await openTestPgDb();
  const index = await IndexFile.open({ db: pg.db, batch: 200, log });
  const feed = new IndexFeed({ index, reads, user, log: () => undefined });
  return {
    index,
    feed,
    db: pg.db,
    path: pg.database,
    close: async () => {
      await index.close();
      await pg.close();
    },
  };
}
