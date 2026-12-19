// Quiet placeholders for the first page of a read (UX §2.6). Announce the pending region once.
export function Skeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} aria-busy="true" style={{ paddingBlock: "var(--lre-s2)" }}>
      {["42%", "94%", "73%"].map(width => (
        <span key={width} aria-hidden="true" style={{ display: "block", width, height: "0.85em", marginBlock: "var(--lre-s2)", borderRadius: "var(--lre-r-sm)", background: "var(--lre-hairline)" }} />
      ))}
    </div>
  );
}
