// §5.revisions, §5.delivery, §5.recovery. Harness step 35, after Assistant invocation links.
// owner partitions the authenticated installation, account, chat, principal and space.
// path also pins branch, reality and epoch. Operation ids survive path changes.
import type { TableStep } from "./tables";

// An unpaired insert (including an incomplete restore) must never look like
// proof of absence. The authenticated writer clears its own marker only.
const origins = ["evidence_revision", "evidence_edge", "dependency", "delivery", "evidence_cut",
  "event_inbox", "effect_intent", "effect_receipt"];

export const EVIDENCE_STEP: TableStep = {
  version: 35,
  name: "source revisions, dependencies, effect decisions and delivery",
  sql: `
CREATE TABLE evidence_revision (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, path TEXT NOT NULL,
  slot TEXT NOT NULL, rev TEXT NOT NULL, origin TEXT NOT NULL, body TEXT NOT NULL,
  UNIQUE(user,path,slot,rev), UNIQUE(user,path,origin)
);
CREATE INDEX evidence_cut_high ON evidence_revision(user,path,seq);
CREATE TABLE evidence_head (
  user TEXT NOT NULL, path TEXT NOT NULL, slot TEXT NOT NULL, rev TEXT NOT NULL,
  PRIMARY KEY(user,path,slot)
);
CREATE TABLE evidence_edge (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, path TEXT NOT NULL,
  id TEXT NOT NULL, source TEXT NOT NULL, derived TEXT NOT NULL, body TEXT NOT NULL,
  UNIQUE(user,path,id)
);
CREATE INDEX evidence_from ON evidence_edge(user,path,source,seq);
CREATE INDEX evidence_to ON evidence_edge(user,path,derived,seq);
CREATE TABLE evidence_audience (
  user TEXT NOT NULL, path TEXT NOT NULL, reader TEXT NOT NULL,
  source TEXT NOT NULL, derived TEXT NOT NULL, edge INTEGER NOT NULL,
  PRIMARY KEY(user,path,reader,source,edge)
);
CREATE INDEX evidence_audience_to ON evidence_audience(user,path,reader,derived,edge);
CREATE TABLE evidence_stale (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, path TEXT NOT NULL,
  node TEXT NOT NULL, source TEXT NOT NULL, via TEXT, through INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0, UNIQUE(user,path,node)
);
CREATE INDEX evidence_frontier ON evidence_stale(user,path,seq) WHERE done=0;
CREATE TABLE dependency (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, path TEXT NOT NULL,
  id TEXT NOT NULL, rev TEXT NOT NULL, scene TEXT NOT NULL, body TEXT NOT NULL,
  UNIQUE(user,path,id,rev)
);
CREATE INDEX dependency_latest ON dependency(user,path,id,seq);
CREATE INDEX dependency_scene ON dependency(user,path,scene,seq);
CREATE TABLE delivery (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, path TEXT NOT NULL,
  id TEXT NOT NULL, recipient TEXT NOT NULL, request TEXT NOT NULL, body TEXT NOT NULL
);
CREATE INDEX delivery_latest ON delivery(user,path,id,seq);
CREATE INDEX delivery_request ON delivery(user,path,recipient,request,seq);
CREATE TABLE evidence_cut (
  user TEXT NOT NULL, path TEXT NOT NULL, token TEXT NOT NULL, mark TEXT NOT NULL,
  body TEXT NOT NULL, PRIMARY KEY(user,path,token,mark)
);
CREATE TABLE event_inbox (
  user TEXT NOT NULL, owner TEXT NOT NULL, store TEXT NOT NULL, generation TEXT NOT NULL,
  id TEXT NOT NULL, position TEXT NOT NULL, work TEXT NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(user,owner,store,id), UNIQUE(user,owner,store,position)
);
CREATE INDEX inbox_work ON event_inbox(user,owner,work,store,length(position),position);
CREATE TABLE effect_intent (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, owner TEXT NOT NULL,
  op TEXT NOT NULL, idx INTEGER NOT NULL, path TEXT NOT NULL, body TEXT NOT NULL,
  UNIQUE(user,owner,op,idx)
);
CREATE TABLE effect_refusal (
  user TEXT NOT NULL, owner TEXT NOT NULL, op TEXT NOT NULL, idx INTEGER NOT NULL,
  identity TEXT NOT NULL, PRIMARY KEY(user,owner,op,idx)
);
CREATE TABLE effect_receipt (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, intent INTEGER NOT NULL,
  body TEXT NOT NULL, FOREIGN KEY(intent) REFERENCES effect_intent(id)
);
CREATE INDEX receipt_latest ON effect_receipt(user,intent,seq);
CREATE TABLE effect_member (
  user TEXT NOT NULL, path TEXT NOT NULL, unit TEXT NOT NULL, intent INTEGER NOT NULL,
  ord INTEGER NOT NULL, PRIMARY KEY(user,path,unit,ord), UNIQUE(user,intent)
);
CREATE TABLE effect_reversal (
  user TEXT NOT NULL, path TEXT NOT NULL, unit TEXT NOT NULL, intent INTEGER NOT NULL,
  PRIMARY KEY(user,path,unit)
);
CREATE TABLE effect_fence (
  user TEXT NOT NULL, intent INTEGER NOT NULL, pin TEXT NOT NULL, peer INTEGER NOT NULL DEFAULT 0,
  decision TEXT, settled INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(user,intent)
);
CREATE INDEX effect_open ON effect_fence(user,intent) WHERE settled=0;
CREATE TABLE effect_pin (
  user TEXT NOT NULL, space TEXT NOT NULL, resource TEXT NOT NULL, intent INTEGER NOT NULL,
  exclusive INTEGER NOT NULL, PRIMARY KEY(user,space,resource,intent)
);
CREATE UNIQUE INDEX effect_exclusive ON effect_pin(user,space,resource) WHERE exclusive=1;
CREATE INDEX effect_unpin ON effect_pin(user,intent);
CREATE TABLE event_outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, owner TEXT NOT NULL,
  id TEXT NOT NULL, work TEXT NOT NULL, body TEXT NOT NULL, reader TEXT NOT NULL, UNIQUE(user,owner,id)
);
CREATE INDEX outbox_reader ON event_outbox(user,owner,reader,seq);
CREATE INDEX outbox_work ON event_outbox(user,owner,work,seq);
CREATE TABLE event_ack (
  user TEXT NOT NULL, owner TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(user,owner,id)
);

-- Private reverse indexes, independent of the outward chat, turn and node ownership joins.
CREATE TABLE evidence_retention (
  user TEXT NOT NULL, destination TEXT NOT NULL, origin TEXT NOT NULL, kind TEXT NOT NULL, item TEXT NOT NULL,
  PRIMARY KEY(user,origin,kind,item,destination)
) WITHOUT ROWID;
CREATE INDEX retention_item ON evidence_retention(user,kind,item,origin);
CREATE TABLE evidence_peer (
  user TEXT NOT NULL, store TEXT NOT NULL, generation TEXT NOT NULL,
  PRIMARY KEY(user,store,generation)
) WITHOUT ROWID;
CREATE TABLE evidence_unplaced (
  user TEXT NOT NULL, source TEXT NOT NULL, record INTEGER NOT NULL,
  PRIMARY KEY(user,source,record)
) WITHOUT ROWID;
${origins.map(table => `CREATE TRIGGER retain_${table} AFTER INSERT ON ${table}
BEGIN
  INSERT INTO evidence_unplaced VALUES(NEW.user,'${table}',NEW.rowid);
END;`).join("\n")}
${["evidence_retention", "evidence_peer"].map(table => `CREATE TRIGGER lost_${table} AFTER DELETE ON ${table}
BEGIN
  INSERT OR IGNORE INTO evidence_unplaced VALUES(OLD.user,'${table}',0);
END;
CREATE TRIGGER changed_${table} AFTER UPDATE ON ${table}
BEGIN
  INSERT OR IGNORE INTO evidence_unplaced VALUES(OLD.user,'${table}',0);
END;`).join("\n")}
`,
};
