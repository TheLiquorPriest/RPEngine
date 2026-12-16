import type { TableStep } from "../tables";

// One authenticated submission, with at most one expressly requested read.
// No message, page token, tool payload, task log or conversation copy.
export const ORIGINAL_STEP: TableStep = {
  version: 40,
  name: "original Talk authorization",
  sql: `
CREATE TABLE talk_authorization (
  user TEXT NOT NULL, run TEXT NOT NULL, original TEXT NOT NULL, seal TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('issued','bound','dispatched','closed','withdrawn')),
  op TEXT, invocation TEXT, binding TEXT,
  PRIMARY KEY(user,run),
  CHECK ((binding IS NULL) = (op IS NULL) AND (op IS NULL) = (invocation IS NULL)),
  CHECK (state NOT IN ('bound','dispatched') OR binding IS NOT NULL)
);
CREATE UNIQUE INDEX talk_authorization_op ON talk_authorization(user,op) WHERE op IS NOT NULL;
CREATE UNIQUE INDEX talk_authorization_invocation ON talk_authorization(user,invocation) WHERE invocation IS NOT NULL;
CREATE TRIGGER retain_talk_authorization AFTER INSERT ON talk_authorization BEGIN
  INSERT INTO evidence_unplaced VALUES(NEW.user,'talk_authorization',NEW.rowid);
END;
CREATE TRIGGER lost_talk_authorization AFTER DELETE ON talk_authorization BEGIN
  INSERT OR IGNORE INTO evidence_unplaced VALUES(OLD.user,'talk_authorization',0);
END;
CREATE TRIGGER immutable_talk_authorization BEFORE UPDATE ON talk_authorization
WHEN NEW.user IS NOT OLD.user OR NEW.run IS NOT OLD.run OR NEW.original IS NOT OLD.original OR
  NOT ((OLD.state='issued' AND NEW.state='bound') OR
    (NEW.op IS OLD.op AND NEW.invocation IS OLD.invocation AND NEW.binding IS OLD.binding AND
      ((OLD.state='bound' AND NEW.state='dispatched') OR
       (OLD.state IN ('issued','dispatched') AND NEW.state='closed') OR
       (OLD.state='closed' AND NEW.state='withdrawn'))))
BEGIN
  SELECT RAISE(ABORT,'conflict');
END;
`,
};
