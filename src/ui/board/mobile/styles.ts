// Live §5.4. The drawer is a container within the host, even on wide
// screens. Keep fixed controls inside it and give overflow its own scroll.
export const mobileStyles = `
.rpe-mobile{
  position:relative;isolation:isolate;container:live-mobile / size;box-sizing:border-box;
  width:100%;min-width:0;max-height:100%;height:var(--rm-room,100dvh);
  padding-top:env(safe-area-inset-top,0px);
  padding-inline:env(safe-area-inset-left,0px) env(safe-area-inset-right,0px);
  padding-bottom:max(env(safe-area-inset-bottom,0px),var(--rpe-composer-inset,0px));
  overflow-wrap:anywhere;color:var(--lre-fg);background:var(--lre-surface)
}
.rpe-mobile .rm-stage{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr) auto;grid-template-columns:minmax(0,1fr)}
.rpe-mobile :is(.rm-body,.rm-head,.rm-foot,.rm-sheet){
  min-width:0;min-height:0;overflow:auto;scroll-padding:var(--lre-s2);padding:var(--lre-s1)
}
.rpe-mobile .rm-head summary{min-height:var(--lre-tap-lg);line-height:var(--lre-tap-lg);cursor:pointer;color:var(--lre-muted)}
.rpe-mobile .rm-head details{font-size:var(--lre-fs-sm);margin-left:auto}
.rpe-mobile .rm-head{max-height:calc(var(--rm-room,100dvh) * .24);border-bottom:1px solid var(--lre-border)}
.rpe-mobile .rm-body{display:flex;flex-direction:column;gap:var(--lre-s2);padding-block:var(--lre-s2)}
.rpe-mobile .rm-body>*{flex-shrink:0;min-width:0}
.rpe-mobile .rm-empty{margin:auto;max-width:24em;text-align:center;color:var(--lre-muted)}
.rpe-mobile .rm-meta{font:var(--lre-fs-sm)/1.45 var(--lre-mono);color:var(--lre-muted)}
.rpe-mobile .rm-warn{color:var(--lre-warn);font-weight:600}
.rpe-mobile .rm-foot{
  display:flex;flex-direction:column;max-height:calc(var(--rm-room,100dvh) * .38);
  background:var(--lre-bar-bg);border-top:1px solid var(--lre-border)}
.rpe-mobile .rm-wrap,.rpe-mobile .rm-strip{display:flex;align-items:center;flex-wrap:wrap;gap:var(--lre-s1)}
.rpe-mobile .rm-strip{flex-wrap:nowrap;overflow:auto;min-height:var(--lre-tap-lg);scroll-snap-type:x proximity}
.rpe-mobile .rm-strip>*{flex:0 0 auto;max-width:80%;scroll-snap-align:start}
.rpe-mobile .rm-entry{padding:var(--lre-s2);background:var(--lre-card);border:1px solid var(--lre-border);border-radius:var(--lre-r)}
.rpe-mobile .rm-entry+.rm-entry{margin-top:var(--lre-s1)}
.rpe-mobile .rm-links{display:contents}
.rpe-mobile .rm-dock{flex:none}
.rpe-mobile .rm-dock,.rpe-mobile .rm-tabs{
  display:grid;grid-auto-flow:column;grid-auto-columns:minmax(max-content,1fr);gap:var(--lre-s1)
}
.rpe-mobile .rm-tabs{grid-auto-columns:minmax(0,1fr)}
.rpe-mobile :where(.rm-wrap,.rm-links,.rm-dock,.rm-tabs,.rm-sheet,.rm-head,.rm-body) > button:where(:not([class])),
.rpe-mobile :where(.rm-action,.rm-badge,.rm-warn):where(button),
.rpe-mobile .rm-body :where(.lre-stack,[role=status]) > button:where(:not([class])){
  display:inline-flex;align-items:center;justify-content:center;gap:var(--lre-s1);
  max-width:100%;min-width:min(100%,var(--lre-tap-lg));min-height:var(--lre-tap-lg);
  background:var(--lre-subtle);border:1px solid var(--lre-border);border-radius:var(--lre-r);
  padding:var(--lre-s1) var(--lre-s2);color:var(--lre-fg);line-height:1.25;
  text-align:start;white-space:normal;overflow-wrap:anywhere;touch-action:manipulation
}
.rpe-mobile :is(.rm-wrap,.rm-strip,.rm-dock) svg{flex:none}
.rpe-mobile :is(.rm-dock,.rm-tabs) button{flex-direction:column;text-align:center;font-size:var(--lre-fs-sm);padding:var(--lre-s1);overflow-wrap:normal}
.rpe-mobile .rm-dock button{white-space:nowrap}
.rpe-mobile :is(.rm-tabs,.rm-dock) button[aria-pressed=true],.rpe-mobile .rm-wrap button[aria-pressed=true]{
  font-weight:700;background:var(--lre-accent-soft);box-shadow:inset 0 -3px var(--lre-accent)
}
.rpe-mobile button.rm-action{font-weight:700;background:var(--lre-accent-fill);color:var(--lre-accent-fg)}
.rpe-mobile button.rm-badge{background:var(--lre-card);border-radius:var(--lre-r-pill)}
.rpe-mobile :focus-visible{outline:2px solid var(--lre-fg);outline-offset:-2px}
.rpe-mobile .rm-body>.rm-feed{display:grid;grid-template-rows:auto minmax(0,1fr);grid-template-columns:minmax(0,1fr);min-height:0;flex:1}
.rpe-mobile .rm-feed>.rm-wrap{max-height:calc(var(--rm-room,100dvh) * .2);overflow:auto}
.rpe-mobile .rm-text{white-space:pre-wrap;overflow-wrap:anywhere;font:var(--lre-fs-md)/1.5 var(--lre-mono)}
.rpe-mobile .rm-cover{
  position:absolute;inset:0;z-index:1;display:flex;align-items:flex-end;
  background:color-mix(in srgb,var(--lre-surface) 65%,transparent);
  padding-top:env(safe-area-inset-top,0px);
  padding-inline:env(safe-area-inset-left,0px) env(safe-area-inset-right,0px);
  padding-bottom:max(env(safe-area-inset-bottom,0px),var(--rpe-composer-inset,0px))
}
.rpe-mobile .rm-sheet{
  width:100%;max-height:100%;overscroll-behavior:contain;padding:var(--lre-s3);
  background:var(--lre-bar-bg);box-shadow:var(--lre-shadow-lg);border:1px solid var(--lre-border);
  border-radius:var(--lre-r-xl) var(--lre-r-xl) 0 0
}
.rpe-mobile .rm-sheet .rpe-quick{overflow:visible;padding-bottom:0}
.rpe-mobile .rm-sheet .rpe-quick>.rpe-wrap:first-child{position:sticky;top:calc(-1 * var(--lre-s3));background:var(--lre-bar-bg);z-index:1}
.rpe-mobile .rm-sheet .rpe-command-panel{max-height:calc(var(--rm-room,100dvh) - 2 * var(--lre-s3))}
.rpe-mobile .rm-sheet :is(select,textarea,input,button),.rpe-mobile .rpe-command :is(select,textarea,button){max-width:100%;min-height:var(--lre-tap-lg)}
@container live-mobile (max-width: 25rem){
  .rpe-mobile .rm-dock{gap:2px}
  .rpe-mobile .rm-dock button{padding-inline:2px}
}
@container live-mobile (max-width: 21rem){
  .rpe-mobile .rm-tabs,.rpe-mobile .rm-dock{grid-auto-flow:row;grid-template-columns:repeat(2,minmax(0,1fr))}
  .rpe-mobile .rm-dock button{flex-direction:row}
  .rpe-mobile .rm-dock .rm-action{grid-column:1/-1}
}
@container live-mobile (max-height: 34rem){
  .rpe-mobile .rm-dock{grid-template-columns:minmax(0,1fr) min(36%,8em)}
  .rpe-mobile .rm-links{display:flex;overflow:auto;gap:var(--lre-s1)}
  .rpe-mobile .rm-links button{flex:1 0 auto;max-width:100%}
  .rpe-mobile .rm-dock .rm-action{grid-column:auto}
  .rpe-mobile .rm-foot{max-height:calc(var(--rm-room,100dvh) * .46)}
  .rpe-mobile .rm-dock button{flex-direction:row}
}
@media (prefers-reduced-motion:reduce){
  .rpe-mobile,.rpe-mobile *{scroll-behavior:auto;transition:none;animation:none}
}
`;
