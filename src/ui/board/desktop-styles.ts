// Live §5.4. Scoped rules for the shared page sheet in either shell.
export const desktopStyles = `
.rpe-desktop{position:relative;display:flex;flex-direction:column;min-width:0;width:100%;height:100%;min-height:18em;overflow:auto;isolation:isolate;background:var(--lre-surface);color:var(--lre-fg);font:var(--lre-fs-sm)/1.45 var(--lre-mono);font-variant-numeric:tabular-nums;overflow-wrap:anywhere;border-radius:var(--lre-r)}
.rpe-desktop :where(.desk-line,.desk-tools,.desk-lane,.desk-session,.desk-tabs,.desk-size){display:flex;align-items:center;gap:var(--lre-s1) var(--lre-s2);min-width:0;flex-wrap:wrap}
.rpe-desktop :where(.desk-line,.desk-tools,.desk-lane,.desk-session,.desk-tabs)>*{min-width:0;max-width:100%}
.rpe-desktop .desk-key,.rpe-desktop .desk-tools select{display:inline-flex;align-items:center;justify-content:center;gap:var(--lre-s1);max-width:100%;min-width:min(100%,2.5em);min-height:2.5em;flex-wrap:wrap;color:var(--lre-fg);font:inherit;white-space:normal;overflow-wrap:anywhere;background:var(--lre-card);border:1px solid var(--lre-border);border-radius:var(--lre-r-sm);padding:var(--lre-s1) var(--lre-s2)}
.rpe-desktop .desk-tools select{background:var(--lre-surface);margin-inline-start:var(--lre-s1);max-width:min(24em,100% - var(--lre-s1))}
.rpe-desktop .desk-key:hover{background:var(--lre-hover)}
.rpe-desktop .desk-key[aria-pressed=true]{font-weight:600;border-color:var(--lre-accent);background:var(--lre-accent-soft);box-shadow:inset 0 -2px var(--lre-accent)}
.rpe-desktop .desk-error{color:var(--lre-neg);background:var(--lre-neg-soft)}
.rpe-desktop .desk-warn{color:var(--lre-warn);background:var(--lre-warn-soft)}
.rpe-desktop .desk-head,.rpe-desktop .desk-foot,.rpe-desktop .desk-tools{position:sticky;flex:none;z-index:2;overflow:auto;max-height:26%;background:var(--lre-bar-bg);padding:var(--lre-s1) var(--lre-s2);border-bottom:1px solid var(--lre-border)}
.rpe-desktop .desk-head{top:0}
.rpe-desktop .desk-foot{bottom:0;border-top:1px solid var(--lre-border);border-bottom:0;padding-bottom:max(var(--lre-s1),env(safe-area-inset-bottom,0px))}
.rpe-desktop .desk-foot:empty{display:none}
.rpe-desktop .desk-foot fieldset,.rpe-desktop .desk-head fieldset{margin:0;min-width:0;padding:0;border:none}
.rpe-desktop .desk-tabs{flex-wrap:nowrap;overflow:auto;scroll-padding-inline:var(--lre-s1);padding-block:var(--lre-s1);gap:var(--lre-s1)}
.rpe-desktop .desk-tabs .desk-key{flex:none;max-width:min(100%,24em)}
.rpe-desktop .desk-head .desk-line:first-child strong{margin-inline-end:auto}
.rpe-desktop .desk-tools{max-height:20%;background:var(--lre-well)}
.rpe-desktop .desk-tools label{flex:1}
.rpe-desktop .desk-work{flex:1;display:grid;grid-template-rows:minmax(0,1fr);min-height:9em;min-width:0}
.rpe-desktop :where(.desk-main,.desk-band,.desk-column,.desk-cell,.desk-side,.desk-content){min-width:0;min-height:0;display:flex;flex-direction:column}
.rpe-desktop .desk-main,.rpe-desktop .desk-column,.rpe-desktop .desk-side,.rpe-desktop .desk-content{flex:1;overflow:auto}
.rpe-desktop .desk-rail{display:flex;flex:1;min-height:0;min-width:0;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;overflow-anchor:none}
.rpe-desktop .desk-band{flex:none;position:relative}
.rpe-desktop .desk-lane{position:sticky;left:0;overflow:auto;max-height:28%;flex:none;background:var(--lre-card);border-block-end:1px solid var(--lre-border);padding:var(--lre-s1)}
.rpe-desktop .desk-lane>strong{letter-spacing:.05em;text-transform:uppercase}
.rpe-desktop .desk-cells{display:flex;min-height:0;flex:1}
.rpe-desktop .desk-cell{box-sizing:border-box;flex:none;border-inline-end:1px solid var(--lre-border)}
.rpe-desktop .desk-fold{flex:1;writing-mode:vertical-rl;text-align:start;overflow:auto;justify-content:flex-start;flex-wrap:nowrap}
.rpe-desktop .desk-session{flex:none;position:sticky;top:0;z-index:1;max-height:32%;overflow:auto;background:var(--lre-bar-bg);padding:var(--lre-s1)}
.rpe-desktop .desk-session>.desk-key{flex:1;justify-content:start}
.rpe-desktop .desk-session details[open]{flex-basis:100%}
.rpe-desktop :where(.desk-session,.desk-head,.desk-lane) summary{min-height:2.5em;padding:var(--lre-s1);cursor:pointer}
.rpe-desktop .desk-column[data-current=yes]{box-shadow:inset 3px 0 var(--lre-accent)}
.rpe-desktop .desk-list{flex:1;min-height:var(--lre-tap-lg);min-width:0}
.rpe-desktop .desk-side{border-inline-start:1px solid var(--lre-border);background:var(--lre-well)}
.rpe-desktop .desk-side-head{position:sticky;top:0;z-index:1;flex:none;max-height:44%;overflow:auto;background:var(--lre-bar-bg);border-bottom:1px solid var(--lre-border);padding:var(--lre-s1) var(--lre-s2)}
.rpe-desktop .desk-size{margin-inline-start:auto;flex:1}
.rpe-desktop .desk-size input{min-width:0;width:6em;max-width:100%;min-height:var(--lre-tap);accent-color:var(--lre-accent)}
.rpe-desktop .desk-facts,.rpe-desktop .desk-content>.desk-line{padding:var(--lre-s2);border-block-end:1px solid var(--lre-border)}
.rpe-desktop .desk-content>*{flex-shrink:0}
.rpe-desktop .desk-content>.desk-column{flex:1;min-height:8em}
.rpe-desktop .desk-pane{flex:1 0 auto;min-width:0;font:var(--lre-fs-md)/1.45 var(--lre-font)}
.rpe-desktop .desk-legend{position:absolute;inset:var(--lre-s2);z-index:3;overflow:auto;background:var(--lre-bar-bg);padding:var(--lre-s3);border:1px solid var(--lre-border);border-radius:var(--lre-r)}
.rpe-desktop .desk-legend dl>div{display:flex;gap:var(--lre-s2);flex-wrap:wrap;padding:var(--lre-s2);border-top:1px solid var(--lre-hairline)}
.rpe-desktop .desk-legend dt{font-weight:bold;flex:0 0 10em}
.rpe-desktop .desk-legend dd{margin:0;flex:1 1 14em}
.rpe-desktop:focus-visible,.rpe-desktop :focus-visible{outline:2px solid var(--lre-fg);outline-offset:-2px}
@media(pointer:coarse){.rpe-desktop .desk-key,.rpe-desktop .desk-tools select,.rpe-desktop .desk-size input,.rpe-desktop :where(.desk-head,.desk-lane,.desk-session) summary{min-height:var(--lre-tap-lg);min-width:min(100%,var(--lre-tap-lg))}}
@media(prefers-reduced-motion:reduce){.rpe-desktop,.rpe-desktop *{scroll-behavior:auto!important;animation:none!important;transition:none!important}}
`;
