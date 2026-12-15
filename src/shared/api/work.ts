// §5.delegation. A press selects a previously authorized operation. Its
// arguments, mandate and execution context never travel with the press.
export interface WorkAddress {
  space: string;
  owner: string;
  session: string;
  chat?: string;
}

export interface WorkPress {
  op: string;
  action: "subscribe" | "unsubscribe" | "join" | "detach" | "transfer" | "steer" | "answer" | "cancel" | "resume" | "retry";
  revision: string;
  generation: string;
  piece?: string;
  attempt?: string;
  submission?: string;
  recipient?: string;
  recipientGeneration?: string;
}

export interface WorkDecision {
  op: string;
  assignment?: string;
  state: "pending" | "staged" | "applied" | "committed" | "placed" | "declined" | "refused"
    | "conflict" | "uncertain" | "superseded" | "reversed" | "stale" | "cancelled" | "unavailable";
  attempt?: string;
  message?: string;
  delivery?: "queued" | "admitted" | "sent" | "acknowledged" | "superseded" | "rejected" | "undeliverable";
  join?: string;
  subscription?: string;
  survivors?: { assignment: string; piece?: string; attempt: string }[];
}

export interface WorkItem {
  id: string;
  revision?: string;
  state?: string;
  attempt?: string;
  generation?: string;
  submission?: string;
  piece?: string;
  slot?: number;
  at?: number;
  freshness?: string;
  result?: { revision: string; attempt: string; provisional: boolean };
  partial?: { revision: string; attempt: string; provisional: boolean };
  interrupt?: string;
  nextDue?: number;
}

export interface WorkView {
  revision: string;
  state?: string;
  items: WorkItem[];
  next?: string;
  incomplete: boolean;
}
