// Creator facts only. Approved operations point back into the existing
// journal. No second copy of requests, receipts or session history.
import type { Migration } from "../app/migrations";

export const RETENTION_MIGRATIONS: readonly Migration[] = [{
  version: 1,
  sql: `
CREATE TABLE retention_owner (
  user TEXT PRIMARY KEY, generation TEXT NOT NULL, stamp TEXT NOT NULL,
  stores INTEGER NOT NULL, seal TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE retention_store (
  user TEXT NOT NULL, store TEXT NOT NULL, device TEXT NOT NULL, inode TEXT NOT NULL,
  catalog TEXT, body TEXT NOT NULL, seal TEXT NOT NULL,
  PRIMARY KEY(user,store), UNIQUE(user,device,inode), UNIQUE(user,catalog)
) WITHOUT ROWID;
CREATE TABLE retention_alias (
  user TEXT NOT NULL, store TEXT NOT NULL, session TEXT NOT NULL, opened INTEGER NOT NULL,
  seal TEXT NOT NULL, PRIMARY KEY(user,store,session), UNIQUE(user,session),
  FOREIGN KEY(user,store) REFERENCES retention_store(user,store)
) WITHOUT ROWID;
CREATE TABLE retention_original (
  user TEXT NOT NULL, store TEXT NOT NULL, op TEXT NOT NULL, idx INTEGER NOT NULL,
  intent INTEGER NOT NULL, seq INTEGER NOT NULL, agent TEXT NOT NULL, seal TEXT NOT NULL,
  PRIMARY KEY(user,store,op,idx), UNIQUE(user,intent),
  FOREIGN KEY(user,store) REFERENCES retention_store(user,store),
  FOREIGN KEY(intent) REFERENCES effect_intent(id), FOREIGN KEY(seq) REFERENCES effect_receipt(seq)
) WITHOUT ROWID;
`,
}];
