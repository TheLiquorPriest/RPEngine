// §5.delegation. Links into the evidence inbox, contiguous source intervals and
// dispatch claims. The source clock spans all principals, paths and generations
// of one seat. No conversation, command body or execution result lives here.
import type { TableStep } from "./tables";

export const WORK_STEP: TableStep = {
  version: 36,
  name: "Assignment event links and work dispatch claims",
  sql: `
CREATE TABLE work_link (
  user TEXT NOT NULL, seat TEXT NOT NULL, store TEXT NOT NULL, position TEXT NOT NULL,
  event TEXT NOT NULL, generation TEXT NOT NULL, reader TEXT NOT NULL,
  path TEXT NOT NULL, session TEXT NOT NULL, work TEXT NOT NULL, revision TEXT NOT NULL,
  transition INTEGER NOT NULL,
  PRIMARY KEY(user,seat,store,position), UNIQUE(user,seat,store,event)
);
CREATE INDEX work_by_attempt ON work_link(user,seat,store,path,work,transition,length(position),position);
CREATE TABLE work_interval (
  user TEXT NOT NULL, seat TEXT NOT NULL, store TEXT NOT NULL,
  first TEXT NOT NULL, last TEXT NOT NULL,
  PRIMARY KEY(user,seat,store,first), UNIQUE(user,seat,store,last)
);
CREATE INDEX work_high ON work_interval(user,seat,store,length(last),last);
CREATE TABLE work_claim (
  user TEXT NOT NULL, owner TEXT NOT NULL, op TEXT NOT NULL, identity TEXT NOT NULL,
  claim TEXT NOT NULL, PRIMARY KEY(user,owner,op)
);
${["work_link", "work_interval", "work_claim"].map(table => `CREATE TRIGGER retain_${table} AFTER INSERT ON ${table}
BEGIN
  INSERT INTO evidence_unplaced VALUES(NEW.user,'${table}',NEW.rowid);
END;`).join("\n")}
CREATE TRIGGER reclaim_work AFTER UPDATE OF claim ON work_claim WHEN OLD.claim='' AND NEW.claim<>''
BEGIN
  INSERT INTO evidence_unplaced VALUES(NEW.user,'work_claim',NEW.rowid);
END;
`,
};
