// Live §5.4–5.5. Loaded once by the host pages. The pane, not the browser,
// determines how much space the exchange and the map can share.
export const sceneStyles = `
.rpe-scene{container:scene / inline-size;min-width:0;overflow-wrap:anywhere;color:var(--lre-fg);font:var(--lre-fs-sm)/1.5 var(--lre-mono)}
.rpe-scene,.rpe-scene :is(.sc-main,.sc-stack,.sc-sheet,.sc-feed,.sc-links,.sc-room){display:flex;flex-direction:column;gap:var(--lre-s2)}
.rpe-scene[data-layout=mobile]{font:var(--lre-fs-md)/1.5 var(--lre-font);padding-block-end:env(safe-area-inset-bottom,0)}
.rpe-scene *{min-width:0}
.rpe-scene p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.rpe-scene button,.rpe-scene summary{display:inline-flex;align-items:center;justify-content:center;gap:var(--lre-s1);min-height:var(--lre-tap);max-width:100%;padding:var(--lre-s1) var(--lre-s2);border:1px solid var(--lre-border);border-radius:var(--lre-r-sm);background:var(--lre-card);color:var(--lre-fg);white-space:normal;overflow-wrap:anywhere;cursor:pointer}
.rpe-scene[data-layout=mobile] :is(button,summary){min-height:var(--lre-tap-lg)}
.rpe-scene :is(button,summary):focus-visible,.rpe-scene .sc-sheet:focus{outline:2px solid var(--lre-fg);outline-offset:-3px}
.rpe-scene button[aria-pressed=true],.rpe-scene button[aria-current=true]{border-color:var(--lre-accent);background:var(--lre-accent-soft);font-weight:600}
.rpe-scene .sc-bar,.rpe-scene .sc-heading{display:flex;flex-wrap:wrap;align-items:center;gap:var(--lre-s1) var(--lre-s2)}
.rpe-scene .sc-bar>button{flex:1 1 auto}
.rpe-scene .sc-bar>button[aria-label]{flex:1 0 var(--lre-tap-lg)}
.rpe-scene .lre-icon{flex:none}
.rpe-scene .sc-switch>button{flex:1 1 8em;border-radius:var(--lre-r-lg)}
.rpe-scene .sc-switch>button[aria-pressed=true]{box-shadow:inset 0 -3px var(--lre-accent)}
.rpe-scene .sc-status{font:var(--lre-fs-sm)/1.5 var(--lre-mono);font-variant-numeric:tabular-nums}
.rpe-scene .sc-list{list-style:none;overflow:auto;overscroll-behavior:contain;max-height:min(50dvh,36em);margin:0;padding:0;scrollbar-gutter:stable}
.rpe-scene .sc-list button,.rpe-scene .sc-links>button{display:flex;flex-direction:column;align-items:stretch;text-align:start;width:100%;border-inline-start-width:3px}
.rpe-scene .sc-list button{border-radius:0;border-color:transparent;border-bottom-color:var(--lre-hairline);padding:var(--lre-s2);background:transparent}
.rpe-scene .sc-list [data-kind=aside] button{background:var(--lre-gm-soft);border-block:1px dashed var(--lre-gm-text)}
.rpe-scene .sc-list button[aria-current=true]{border-inline-start-color:var(--lre-accent);background:var(--lre-accent-soft)}
.rpe-scene .sc-words{white-space:pre-wrap;font-weight:400}
.rpe-scene .sc-id,.rpe-scene .sc-meta{font:var(--lre-fs-sm)/1.5 var(--lre-font);color:var(--lre-muted)}
.rpe-scene .sc-stage{padding:0 var(--lre-s2);font-size:var(--lre-fs-sm);border-radius:var(--lre-r-pill);background:var(--lre-neutral-soft)}
.rpe-scene .sc-room,.rpe-scene .sc-sheet{padding:var(--lre-s2);background:var(--lre-well);border-radius:var(--lre-r-lg);border:1px solid var(--lre-border)}
.rpe-scene .sc-sheet{font:var(--lre-fs-md)/1.55 var(--lre-font);max-height:65dvh;overflow:auto;overscroll-behavior:contain}
.rpe-scene[data-layout=mobile] .sc-sheet{border-radius:var(--lre-r-xl) var(--lre-r-xl) 0 0;padding:var(--lre-s3)}
.rpe-scene .sc-sheet>.sc-bar:first-child{position:sticky;top:0;background:var(--lre-surface);z-index:1}
.rpe-scene .sc-links>summary{width:100%}
.rpe-scene .sc-links>summary::before{content:"+"}
.rpe-scene .sc-links[open]>summary::before{content:"−"}
.rpe-scene .sc-links>*+*{margin-block-start:var(--lre-s1)}
.rpe-scene .sc-map{overflow:auto;overscroll-behavior:contain;touch-action:pan-x pan-y pinch-zoom;max-height:min(44dvh,26em);max-width:100%;background:var(--lre-canvas-bg);border-radius:var(--lre-r-sm)}
.rpe-scene .sc-map>[role=presentation]{position:relative}
.rpe-scene [role=row]{position:absolute;display:flex;width:max-content}
.rpe-scene [role=gridcell]{flex:none}
.rpe-scene [role=gridcell] button{display:block;width:calc(max(var(--lre-tap-lg),2.5em)*var(--zoom));aspect-ratio:1;max-width:none;border-radius:0;padding:0;font-family:var(--lre-mono);color:var(--lre-canvas-ink)}
.rpe-scene [role=gridcell] button[data-marked]{background:var(--lre-accent-soft);border-bottom:3px solid var(--lre-accent);font-weight:700}
.rpe-scene [role=gridcell][aria-selected=true] button{box-shadow:inset 0 0 0 2px var(--lre-fg);border-radius:var(--lre-r)}
@container scene (min-width:38em){
  .rpe-scene:not([data-layout=mobile]) .sc-main{flex-direction:row;align-items:start}
  .rpe-scene .sc-main>*{flex:1 1 0}
}
@media (prefers-reduced-motion:reduce){.rpe-scene *{scroll-behavior:auto;transition:none}}
`;
