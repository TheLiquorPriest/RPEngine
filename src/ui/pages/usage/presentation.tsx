// Shared loading and local calendar displays for the system pages (UX §2.6, §3.8).
const calendar = new Intl.DateTimeFormat("en-US", {
  month: "2-digit", day: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
});

export function wallTime(at: number | string): string {
  const date = new Date(at);
  return Number.isFinite(date.getTime()) ? calendar.format(date).replace(/[\u202f\u00a0]/g, " ") : "Time unavailable";
}

export function Skeleton({ label }: { label: string }) {
  return (
    <span role="status" aria-busy="true" aria-label={label} class="lre-stack" data-skeleton style={{ paddingBlock: "0.6rem" }}>
      {["85%", "62%", "74%"].map((width) => (
        <span key={width} aria-hidden="true" style={{ width, height: "0.85em", borderRadius: "4px", background: "currentColor", opacity: 0.12 }} />
      ))}
    </span>
  );
}
