// 4.1.1 PLAN §2A. Host controls around the kit share the shell's palette.
export const DESK_CSS = `
.rpe-rph-desk {
  display:flex; flex-direction:column; position:relative; isolation:isolate;
  min-width:0; width:100%; height:calc(var(--desk-room,100dvh - 8rem) - 3rem); min-height:min(24rem,70dvh);
  color-scheme:inherit; background:var(--rph-bg); color:var(--rph-text);
  border:1px solid var(--rph-line); border-radius:var(--lre-r-lg); overflow:hidden;
  overflow-wrap:anywhere;
  & > .rph { flex:1; min-height:0; color-scheme:inherit }
  & .rph button.primary { background:var(--lre-accent-fill); color:var(--lre-accent-fg) }
  & .rph .gate pre { max-height:8em; font-size:12px; overflow:auto }
  & .rph .gate .rpe-approval + pre { display:none }
  & .rpe-approval summary { cursor:pointer; padding:5px 0 }
  & .rph .gates { max-height:40%; min-height:0 }
  & .rph .gate { padding:10px; margin-block:4px }
  & .rph .gate .rpe-approval p { margin-block:4px }
  & .rph .gate .rpe-approval summary { padding:1px 0 }
  & .rph .gate > * + * { margin-top:4px }
  & .rph .writing textarea { min-height:calc(1.5em + 14px) }
  & .rph .compose-wrap { max-height:48%; overflow:auto }
  & .rph .library .brand { display:none }
  & .rph .desktop .chrome { padding:0 12px; gap:8px }
  & .rph .heading h1 { min-width:0 }
  & .rph .mobile .model { max-width:min(100%,20ch) }
  & .rph .mobile .badges { max-width:32% }
  & .rph .mobile .chrome { gap:6px }
  & .rph .mobile .heading h1 { white-space:normal; overflow-wrap:anywhere;
    display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; font-size:14px }
  & .rpe-rph-badges { display:flex; flex-wrap:wrap; gap:3px; align-items:center }
  & .rpe-rph-badges span { max-width:100%; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; background:var(--rph-surface); border-radius:1em; padding:1px 6px; font-size:11px }
  & .rpe-desk-bar { position:relative; display:flex; align-items:center; gap:6px; padding:7px 10px;
    flex-wrap:wrap; background:var(--rph-panel); border-bottom:1px solid var(--rph-line) }
  & .rpe-desk-bar strong { margin-right:auto }
  & .rpe-desk-bar [role=group] { display:flex; background:var(--rph-bg); border-radius:9px; padding:2px }
  & :is(.rpe-desk-bar > button,[role=group] button,.rpe-pins button,.rpe-desk-empty button,.rpe-desk-side summary, [role=alert] button) {
    display:inline-flex; align-items:center; cursor:pointer; min-height:36px; padding:6px 10px;
    font-size:13px; color:var(--rph-text); border:none; border-radius:8px; background:transparent }
  & .rpe-desk-bar :is(button[aria-pressed=true],button:hover,summary:hover) { background:var(--rph-tint); color:var(--rph-accent) }
  & .rpe-desk-side { margin-inline-start:auto }
  & .rpe-desk-side summary, & .rpe-desk-bar > button { border:1px solid var(--rph-line) }
  & .rpe-inline-details { padding:10px; overflow:auto; max-height:26%; flex:none; border-bottom:1px solid var(--rph-line) }
  & .rpe-inline-details > .lre-stack { display:grid; gap:8px; grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr)) }
  & .rpe-inline-details .lre-section-body { padding:8px }
  & .rpe-inline-details .lre-section { gap:4px }
  & [data-rph=composer]:has(.rpe-pinned) { display:flex; flex-direction:column }
  & .rpe-pinned { order:-1; flex:none; display:flex; gap:5px; flex-wrap:wrap; max-height:5rem; overflow:auto }
  & .rpe-pinned button { cursor:pointer; font-size:13px; color:var(--rph-accent); background:var(--rph-tint);
    border:1px solid var(--rph-line); padding:7px 12px; border-radius:16px; overflow-wrap:anywhere }
  & .rpe-pins { position:absolute; right:0; top:100%; z-index:5;
    width:min(100%,30rem); max-height:55dvh; overflow:auto; padding:16px; border-radius:10px;
    background:var(--rph-panel); backdrop-filter:blur(16px); border:1px solid var(--rph-line); box-shadow:var(--lre-shadow-lg) }
  & .rpe-pins label { display:flex; align-items:center; gap:10px; padding:10px 0; cursor:pointer }
  & .rpe-pins small { display:block; color:var(--rph-muted) }
  & .rpe-desk-empty, & > p { margin:auto; text-align:center; padding:14px; overflow:auto }
  & .rpe-desk-empty input { font:inherit; background:var(--rph-panel); color:inherit; padding:10px; width:100%;
    border:1px solid var(--rph-line); border-radius:8px; margin-bottom:10px }
  & .rpe-desk-empty form button, & .rpe-pins button:first-of-type { background:var(--lre-accent-fill); color:var(--lre-accent-fg) }
  & > [role=alert] { padding:10px; color:var(--rph-error) }
  & .rpe-receipt { padding:12px 14px; font-size:14px; background:var(--rph-panel);
    border-radius:12px; border:1px solid var(--rph-line); border-inline-start:3px solid var(--rph-live) }
  & .rpe-reversal { display:flex; align-items:center; justify-content:space-between; gap:12px;
    border-top:1px solid var(--rph-line); margin-top:10px; padding-top:10px }
  & .rpe-reversal small { display:block }
  & .rpe-reversal b { flex:none; white-space:nowrap; color:var(--rph-live); font-size:12px }
  & .rpe-reversal button { flex:none; background:var(--rph-tint); color:var(--rph-accent) }
  & .rpe-approval { font-size:13px; color:var(--rph-muted) }
  & .rpe-approval b { color:var(--rph-accent) }
}
`;
