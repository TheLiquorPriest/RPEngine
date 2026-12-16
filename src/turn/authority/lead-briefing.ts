// The named definition attachment is the only place this turn can issue
// its pointers. Harness compares the block with the original Pi request.
import type { AgentRef, AttachMoment, ProducerBriefing, ProducerBriefingReceipt, ProducerLeadSession, Ref, Scope } from "rp-harness/contract";
import { nonblank } from "../evidence/journal";
import { requireEvidence, same } from "../evidence/scope";
import { TURN_START_VIEW } from "../turn-start";
import type { RunnerRequest } from "./types";

const sha = (text: string) => Bun.SHA256.hash(text, "hex");
export type StartField = (render: (field: string) => string) => string;

export class LeadBriefing {
  private readonly lines: string[];
  private readonly issued: ProducerBriefing;
  private original?: ProducerBriefingReceipt;
  private stretch?: string;

  constructor(private readonly request: RunnerRequest, private readonly lead: ProducerLeadSession, sources: Ref[]) {
    this.lines = sources.map(source => JSON.stringify(source));
    this.issued = { origin: "given", name: TURN_START_VIEW,
      pointers: sources.map((source, i) => ({ source: structuredClone(source), digest: sha(this.lines[i]!) })) };
  }

  record() { return structuredClone(this.issued); }

  async field(at: Scope, reader: AgentRef, moment: AttachMoment, current: () => boolean,
    stretches: () => Promise<import("rp-harness/contract").StretchView[]>): Promise<StartField> {
    const { scope, agent } = this.request;
    const standing = this.lead.standing;
    requireEvidence(current() && standing && !this.stretch && !moment.preview && moment.stretch?.key === standing.key
      && !moment.handedBy && !reader.plays && same(reader, agent) && at.turn && at.turn === scope.turn
      && at.user === scope.user && at.chat === scope.chat && at.session === scope.session, "forbidden");
    const rows = (await stretches()).filter(r => r.key === standing.key && r.turn === at.turn && r.status === "working");
    const row = rows[0];
    requireEvidence(current() && rows.length === 1 && row && nonblank(row.stretch) && !this.stretch, "stale");
    this.stretch = row.stretch;
    return render => {
      requireEvidence(!this.issued.rendered && current(), "stale");
      // The renderer returns only text. Delimit this insertion for one
      // render, then discard both private marks before the block leaves.
      const mark = crypto.randomUUID();
      const field = this.lines.join("\n");
      const parts = render(mark + field + mark).trim().split(mark);
      const [before, inserted, after] = parts;
      requireEvidence(parts.length === 3 && inserted === field && before !== undefined && after !== undefined
        && (!before || before.endsWith("\n")) && (!after || after.startsWith("\n")) && current(), "unresolved");
      const text = before + field + after;
      let from = before.length;
      const spans = this.lines.map(line => {
        const span = { from, to: from + line.length };
        from = span.to + 1;
        return span;
      });
      this.issued.rendered = { digest: sha(text), spans };
      return text;
    };
  }

  compare(proof: ProducerBriefingReceipt | undefined) {
    const { scope, agent, run } = this.request;
    const { rendered } = this.issued;
    if (!proof || !rendered || !this.stretch || !this.lead.standing) return false;
    const { request, call, entry, contribution, message, from, transport, response } = proof;
    if (!nonblank(request) || ![call, entry, contribution, message, from].every(n => Number.isSafeInteger(n) && n >= 0)
      || !entry || !(transport === "unknown" && response === "unknown" || transport === "transport" && response === "response")) return false;
    const expected: ProducerBriefingReceipt = { ...this.issued, rendered, scope, lead: this.lead, recipient: agent,
      role: "stretch", stretch: this.stretch, run, conversation: this.lead.standing.conversation, request, call,
      entry, contribution, message, messageRole: "user", block: 0, from, form: "pointer", status: "request-visible", transport, response };
    if (!same(proof, expected) || this.original && !same(proof, this.original)) return false;
    this.original ??= structuredClone(expected);
    return true;
  }

  get received() { return !!this.original && this.compare(this.original); }
}
