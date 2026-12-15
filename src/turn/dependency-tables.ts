// §5.continuity. Step 35 owns the immutable, attributed decision body. This
// index pairs it with the operation and the current beat in the same transaction.
import type { TableStep } from "./tables";

export const DEPENDENCY_STEP: TableStep = {
  version: 37,
  name: "scene dependency selections and operation receipts",
  sql: `
CREATE TABLE dependency_choice (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL, owner TEXT NOT NULL, path TEXT NOT NULL,
  op TEXT NOT NULL, part INTEGER NOT NULL, digest TEXT NOT NULL,
  id TEXT NOT NULL, rev TEXT NOT NULL, scene TEXT NOT NULL, beat TEXT NOT NULL,
  session TEXT NOT NULL, input TEXT NOT NULL, stage TEXT NOT NULL,
  blocking INTEGER NOT NULL, current INTEGER NOT NULL DEFAULT 1,
  UNIQUE(user,owner,op,part), UNIQUE(user,path,id,rev),
  FOREIGN KEY(user,path,id,rev) REFERENCES dependency(user,path,id,rev)
);
CREATE UNIQUE INDEX dependency_current ON dependency_choice(user,path,id) WHERE current=1;
CREATE INDEX dependency_beat ON dependency_choice(user,path,scene,beat,seq) WHERE current=1;
CREATE INDEX dependency_required ON dependency_choice(user,path,scene,beat,input,stage,seq)
  WHERE current=1 AND blocking=1;
CREATE INDEX dependency_retention ON dependency_choice(user,session);
CREATE TRIGGER retain_dependency_choice AFTER INSERT ON dependency_choice
BEGIN
  INSERT INTO evidence_unplaced VALUES(NEW.user,'dependency_choice',NEW.seq);
END;
`,
};
