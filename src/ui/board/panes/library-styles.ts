// The Live owner installs this with its board styles, inside either host.
export const libraryStyles = `
.rpe-library{position:relative;inset:auto;display:flex;flex-direction:column;inline-size:100%;max-inline-size:100%;min-inline-size:0;
  block-size:100%;max-block-size:100%;min-block-size:0;margin:0;padding:0;color:var(--lre-fg);background:var(--lre-surface);
  border:1px solid var(--lre-border);border-radius:var(--lre-r);font:var(--lre-fs-sm)/1.5 var(--lre-mono);
  overflow-wrap:anywhere;overflow:hidden}
.rpe-library[data-full=true]{position:fixed;inset:0;inline-size:100%;block-size:100dvh;max-block-size:100dvh;border:0;border-radius:0;
  padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
.rpe-library :where(*,button){min-inline-size:0;max-inline-size:100%}
.rpe-library .lib-body,.rpe-library .lib-bar{padding:var(--lre-s2);overflow:auto;overscroll-behavior:contain;scroll-padding:var(--lre-s2)}
.rpe-library .lib-body{flex:1 1 auto;display:flex;flex-direction:column;gap:var(--lre-s2)}
.rpe-library .lib-body>*{flex-shrink:0}
.rpe-library .lib-body:focus-visible{outline-offset:-3px}
.rpe-library .lib-bar{flex:none;max-block-size:40%;background:var(--lre-bar-bg);border-block-end:1px solid var(--lre-border)}
.rpe-library .lib-actions{display:flex;flex-wrap:wrap;align-items:center;gap:var(--lre-s1)}
.rpe-library .lib-actions:empty{display:none}
.rpe-library :is(h3,h4,p){margin:0}
.rpe-library h3{font:bold var(--lre-fs-lg)/1.35 var(--lre-font)}
.rpe-library h4{font-size:var(--lre-fs-md)}
.rpe-library .lib-row,.rpe-library .lib-field,.rpe-library label{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--lre-s2)}
.rpe-library .lib-row{background:var(--lre-card);border:1px solid var(--lre-border);padding:var(--lre-s2);border-radius:var(--lre-r-sm)}
.rpe-library .lib-field{border-inline-start:2px solid var(--lre-border);padding-inline-start:min(3%,var(--lre-s2))}
.rpe-library .lib-timeline{display:grid;gap:var(--lre-s2);border-inline-start:2px solid var(--lre-accent);padding-inline-start:var(--lre-s2)}
.rpe-library :is(input,select,textarea,button){border-radius:var(--lre-r-sm);background:var(--lre-well);border:1px solid var(--lre-border);
  font:inherit;color:var(--lre-fg);padding:var(--lre-s1) var(--lre-s2)}
.rpe-library :is(input,select,textarea){width:100%;font-family:var(--lre-font);font-size:var(--lre-fs-lg)}
.rpe-library option{background:var(--lre-surface);color:var(--lre-fg)}
.rpe-library textarea{resize:vertical}
.rpe-library :is(button,input,select,summary){min-block-size:var(--lre-tap);white-space:normal;overflow-wrap:anywhere}
.rpe-library :is(button,summary){cursor:pointer;text-align:start}
.rpe-library summary{padding-block:var(--lre-s2)}
.rpe-library button svg{vertical-align:middle;margin-inline-end:var(--lre-s1)}
.rpe-library button:is([aria-pressed=true],[aria-expanded=true]){background:var(--lre-accent-soft);border-color:var(--lre-accent);
  box-shadow:inset 0 -2px var(--lre-accent);font-weight:bold}
.rpe-library :is(pre,.lib-text,.rpe-meta){white-space:pre-wrap;overflow-wrap:anywhere}
.rpe-library .lib-text{font:var(--lre-fs-md)/1.55 var(--lre-font)}
.rpe-library [role=alert]{border-inline-start:3px solid var(--lre-neg);padding:var(--lre-s2);background:var(--lre-neg-soft)}
.rpe-library[data-layout=mobile]{font:var(--lre-fs-md)/1.5 var(--lre-font);--lre-tap:var(--lre-tap-lg)}
.rpe-library[data-layout=mobile] .lib-bar{order:1;border-block:1px solid var(--lre-border);padding-bottom:max(var(--lre-s2),env(safe-area-inset-bottom))}
.rpe-library[data-layout=mobile] nav button{flex:1 1 7em;text-align:center}
@media (prefers-reduced-motion:reduce){.rpe-library *{scroll-behavior:auto}}
`;
