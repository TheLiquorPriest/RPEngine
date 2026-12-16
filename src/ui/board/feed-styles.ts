// Live §5.4. Registered by the page beside the desktop and mobile styles.
export const feedStyles = `
.rpe-feed{display:flex;flex-direction:column;min-width:0;min-height:0;max-width:100%;height:100%;max-height:100dvh;overflow:auto;overflow-wrap:anywhere;color:var(--lre-fg);background:var(--lre-surface);font:var(--lre-fs-sm)/1.45 var(--lre-mono);border:1px solid var(--lre-border);border-radius:var(--lre-r)}
.rpe-feed .rf-scroll{min-height:var(--lre-tap-lg);flex:1 1 auto;overflow:auto;overscroll-behavior:contain;overflow-anchor:none;scrollbar-gutter:stable}
.rpe-feed .rf-bar,.rpe-feed .rf-actions,.rpe-feed .rf-by{display:flex;flex-wrap:wrap;align-items:center;gap:var(--lre-s1);min-width:0}
.rpe-feed .rf-actions,.rpe-feed .rf-bar{font-family:var(--lre-font);padding:var(--lre-s1);flex:none}
.rpe-feed .rf-bar{background:var(--lre-card);border-bottom:1px solid var(--lre-border)}
.rpe-feed .rf-bar>strong{font-size:var(--lre-fs-md);margin-inline-end:auto}
.rpe-feed>.rf-actions{border-top:1px solid var(--lre-border)}
.rpe-feed>.rf-actions button{flex:1 1 auto}
.rpe-feed button{min-width:min(100%,var(--lre-tap));min-height:var(--lre-tap);max-width:100%;white-space:normal;overflow-wrap:anywhere;border:1px solid var(--lre-border);background:var(--lre-subtle);border-radius:var(--lre-r-sm);padding:var(--lre-s1) var(--lre-s2)}
.rpe-feed button[aria-pressed=true]{background:var(--lre-accent-soft);border-color:var(--lre-accent)}
.rpe-feed .rf-toggle{display:block;width:100%;text-align:start;border:0;border-block-end:1px solid var(--lre-hairline);border-inline-start:3px solid transparent;border-radius:0;background:transparent}
.rpe-feed .rf-toggle[tabindex="0"]{border-inline-start-color:var(--lre-accent)}
.rpe-feed .rf-toggle[aria-expanded=true]{background:var(--lre-accent-soft)}
.rpe-feed button:enabled:hover{background:var(--lre-hover)}
.rpe-feed :focus-visible{outline:2px solid var(--lre-fg);outline-offset:-2px}
.rpe-feed time{margin-inline-start:auto;font-variant-numeric:tabular-nums}
.rpe-feed .rf-dim,.rpe-feed time,.rpe-feed [role=status]{color:var(--lre-muted)}
.rpe-feed .rf-error{color:var(--lre-neg);font-weight:600}
.rpe-feed .rf-note,.rpe-feed .rf-preview{display:block}
.rpe-feed .rf-preview,.rpe-feed .rf-plain{white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext}
.rpe-feed .rf-preview{display:flex;flex-direction:column-reverse;max-height:var(--rf-lines);overflow:hidden}
.rpe-feed .rf-preview>span{flex:none}
.rpe-feed [data-board-detail]{padding:var(--lre-s2);background:var(--lre-well);border-inline-start:3px solid var(--lre-accent);font:var(--lre-fs-md)/1.5 var(--lre-font)}
.rpe-feed [data-board-detail] pre{white-space:pre-wrap;overflow-wrap:anywhere}
.rpe-feed .rf-detail .rf-actions{padding-inline:0;font-size:var(--lre-fs-sm)}
@media(pointer:coarse){.rpe-feed button{min-width:min(100%,var(--lre-tap-lg));min-height:var(--lre-tap-lg)}}
@media(prefers-reduced-motion:reduce){.rpe-feed .rf-scroll{scroll-behavior:auto}}
`;
