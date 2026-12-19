// The pages' styles: today's design tokens and atoms (`src/frontend/styles/`), which follow Lumiverse's
// theme inside its drawer and fall back to their own dark values in the web shell, then the new pages'
// own rules, all under `rpe-`. Two width rules decide the web shell's navigation (frame.tsx's bars): below
// 1400 px, where the bar across the top cannot hold every page and still name the chat, it keeps the pages
// used most and More; below 680 px it gives way to the bar at the bottom. The drawer always has its own.

import { COMPONENTS_CSS } from "./styles/components";
import { TOKENS_CSS } from "./styles/tokens";
import { SETTINGS_PAGE_CSS } from "./pages/settings/styles";
import { RUNTIME_PAGE_CSS } from "./pages/runtime/styles";
import { USAGE_PAGE_CSS } from "./pages/usage/styles";

const OWN_CSS = `
.rpe{min-width:0}
.rpe-line{margin:0;overflow-wrap:anywhere}
/* A page lays itself out by its own width, never the window's: the drawer is a narrow column in a wide window. */
.rpe-page{gap:var(--lre-s3);container-type:inline-size}
/* The Turn page's heading: where its titles (the status badge never breaks) and its buttons do not fit side by side, the buttons go to a line of their own under them, at the right; on a wide page nothing moves. */
.rpe-page[data-page=turn]>.lre-page-header{flex-wrap:wrap;row-gap:var(--lre-s1)}
.rpe-page[data-page=turn]>.lre-page-header>.lre-page-titles{flex:1 1 12rem;min-width:auto}
.rpe-page[data-page=turn]>.lre-page-header>.lre-page-actions{flex-wrap:wrap;justify-content:flex-end;margin-left:auto;max-width:100%}
.rpe-meta{font-size:var(--lre-fs-sm);color:var(--lre-muted);overflow-wrap:anywhere}
.rpe-caption{font-size:var(--lre-fs-xs);font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--lre-muted)}
.rpe-stats{display:flex;flex-wrap:wrap;gap:var(--lre-s1) var(--lre-s3);font-size:var(--lre-fs-sm);color:var(--lre-muted)}
.rpe-notices:empty{display:none}
.rpe-road{display:flex;flex-wrap:wrap;align-items:center;gap:var(--lre-s2);font-size:var(--lre-fs-sm);color:var(--lre-muted);min-width:0}
.rpe-road .lre-disclosure>summary{min-height:var(--lre-tap)}
.rpe-runhead{display:flex;flex-direction:column;gap:var(--lre-s2);min-width:0}
.rpe-runhead-title{font-size:var(--lre-fs-lg);overflow-wrap:anywhere}
.rpe-pre{margin:0;padding:var(--lre-s2) var(--lre-s3);border-radius:var(--lre-r-sm);background:var(--lre-well);font:var(--lre-fs-sm)/1.5 var(--lre-mono);white-space:pre-wrap;overflow-wrap:anywhere;max-height:min(60vh,520px);overflow:auto;overscroll-behavior:contain}
.rpe-pre.prose{font:var(--lre-fs-md)/1.55 var(--lre-font)}
.rpe-stream::after{content:"";display:inline-block;width:.5em;height:1em;margin-left:2px;vertical-align:text-bottom;background:var(--lre-accent);animation:rpe-caret 1s steps(2,start) infinite}
@keyframes rpe-caret{to{visibility:hidden}}
.rpe-progress,.rpe-reports{margin:0;padding-left:1.2em;font-size:var(--lre-fs-sm);overflow-wrap:anywhere}
.rpe-progress{color:var(--lre-muted)}
.rpe-files{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:var(--lre-s1) var(--lre-s2);min-width:0}
.rpe-files>li{display:inline-flex;align-items:center;gap:var(--lre-s1);min-width:0;max-width:100%}
.rpe-files .lre-btn{max-width:100%;overflow-wrap:anywhere;text-align:left;height:auto}
.rpe-point{display:flex;align-items:flex-end;gap:var(--lre-s2);min-width:0}
.rpe-point>.lre-field{flex:1}
.rpe-wrap{flex-wrap:wrap}
.rpe-note{font-style:italic}
.rpe-fact{padding-left:var(--lre-s3);font-size:var(--lre-fs-sm)}
.rpe-plain{list-style:none;margin:0;padding:0}
.rpe-tree{display:flex;flex-direction:column;gap:var(--lre-s2);min-width:0}
.rpe-agent{border:1px solid var(--lre-hairline);border-radius:var(--lre-r-lg);background:var(--lre-surface);min-width:0}
.rpe-agent>summary{display:flex;flex-wrap:wrap;align-items:center;gap:var(--lre-s1) var(--lre-s2);min-height:var(--lre-tap);padding:var(--lre-s2) var(--lre-s3);cursor:pointer;list-style:none}
.rpe-agent>summary::-webkit-details-marker{display:none}
.rpe-agent>summary:focus-visible{outline-offset:-2px}
.rpe-agent-name{font-weight:600;overflow-wrap:anywhere}
.rpe-agent-body{display:flex;flex-direction:column;gap:var(--lre-s2);padding:0 var(--lre-s3) var(--lre-s3);min-width:0}
.rpe-steps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:var(--lre-s2);min-width:0}
.rpe-step{border-top:1px solid var(--lre-hairline);padding-top:var(--lre-s2);min-width:0}
.rpe-step-head{display:flex;flex-wrap:wrap;align-items:center;gap:var(--lre-s1) var(--lre-s2);min-width:0}
.rpe-step-head>.lre-icon{color:var(--lre-muted)}
.rpe-step-title{font-weight:600;overflow-wrap:anywhere}
.rpe-children{display:flex;flex-direction:column;gap:var(--lre-s2);margin-top:var(--lre-s1);padding-left:var(--lre-s2);border-left:2px solid var(--lre-accent-soft);min-width:0}
.rpe-todo{list-style:none;margin:0;padding:var(--lre-s2) var(--lre-s3);border-radius:var(--lre-r);background:var(--lre-well);display:flex;flex-direction:column;gap:2px;font-size:var(--lre-fs-sm)}
.rpe-todo li{display:flex;gap:var(--lre-s2);align-items:flex-start;overflow-wrap:anywhere}
.rpe-todo li>.lre-icon{margin-top:2px}
.rpe-todo li[data-done=true]{color:var(--lre-muted);text-decoration:line-through}
.rpe-written{max-height:min(60vh,520px);overflow:auto;overscroll-behavior:contain}
.rpe-signin{width:100%;max-width:440px;margin:var(--lre-s5) auto}
.rpe-file .lre-btn{max-width:100%;overflow-wrap:anywhere;text-align:left;height:auto}
.rpe-open{padding:var(--lre-s2) 0 var(--lre-s2) var(--lre-s3);border-left:2px solid var(--lre-accent-soft);min-width:0}
.rpe-editor{min-height:min(50vh,420px)}
.rpe-codeeditor{min-width:0;min-height:min(50vh,420px);border:1px solid var(--lre-hairline);border-radius:var(--lre-r-sm);overflow:hidden}
.rpe-tabs{display:flex;flex-wrap:nowrap;gap:var(--lre-s1);overflow-x:auto;overscroll-behavior-x:contain;max-width:100%;padding-bottom:2px}
.rpe-tab{display:inline-flex;flex:none;align-items:stretch;border:1px solid var(--lre-hairline);border-radius:var(--lre-r-lg);background:var(--lre-surface)}
.rpe-tab[aria-current=true]{background:var(--lre-accent-soft);border-color:var(--lre-accent)}
.rpe-tab>button{border:0;background:transparent;color:inherit;min-height:var(--lre-tap);padding:0 var(--lre-s2);font:inherit;white-space:nowrap}
.rpe-tab>.rpe-tab-close{padding:0 var(--lre-s2);color:var(--lre-muted)}
.rpe-unsaved{color:var(--lre-warn)}
.rpe-open-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--lre-s3);min-width:0}
.rpe-open-grid>*{min-width:0}
@container (min-width:1000px){
.rpe-open-grid{grid-template-columns:minmax(0,3fr) minmax(260px,1fr);align-items:start}
}
.rpe-draft{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--lre-s3);min-width:0}
.rpe-draft>*{min-width:0}
@container (min-width:900px){
.rpe-draft[data-beside=yes]{grid-template-columns:repeat(2,minmax(0,1fr));align-items:start}
}
.rpe-diff-added{color:var(--lre-pos)}
.rpe-diff-removed{color:var(--lre-neg)}
.rpe-strong{font-weight:600}
.rpe-suggestion{border-top:1px solid var(--lre-hairline);padding-top:var(--lre-s3);min-width:0}
.rpe-suggestion:first-child{border-top:0;padding-top:0}
.rpe-migrated{border-top:1px solid var(--lre-hairline);padding-top:var(--lre-s2);min-width:0}
.rpe-migrated:first-child{border-top:0;padding-top:0}
.rpe-hash{font-size:var(--lre-fs-xs);overflow-wrap:anywhere;word-break:break-all}
.rpe-entry{border-top:1px solid var(--lre-hairline);padding-top:var(--lre-s2);min-width:0}
.rpe-entry:first-child{border-top:0;padding-top:0}
.rpe-pick{display:flex;align-items:center;min-width:0}
.rpe-pick>.lre-listrow-hit{flex:1 1 auto;min-width:0}
.rpe-struck{text-decoration:line-through;color:var(--lre-muted)}
.rpe-fields{margin:0;display:flex;flex-direction:column;gap:var(--lre-s1);font-size:var(--lre-fs-sm);min-width:0}
.rpe-field{display:flex;flex-wrap:wrap;gap:0 var(--lre-s2);min-width:0}
.rpe-field>dt{flex:none;color:var(--lre-muted);font-weight:600}
.rpe-field>dd{margin:0;flex:1 1 12em;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere}
.rpe-opened{border-left:3px solid var(--lre-accent);padding-left:var(--lre-s2)}
.rpe-files-split{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--lre-s3);min-width:0}
.rpe-files-split>*{min-width:0}
.rpe-files-split[data-open=yes]>.rpe-files-browser{display:none}
@container (min-width:900px){
.rpe-files-split[data-open=yes]{grid-template-columns:minmax(260px,2fr) minmax(0,3fr);align-items:start}
.rpe-files-split[data-open=yes]>.rpe-files-browser{display:flex}
}
.rpe-log-filters{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:var(--lre-s2);min-width:0}
.rpe-log-head{display:inline-flex;flex-wrap:wrap;align-items:baseline;gap:var(--lre-s1) var(--lre-s2);min-width:0}
.rpe-log-text{overflow-wrap:anywhere}
.rpe-timings{display:flex;flex-direction:column;min-width:0}
.rpe-timings-row{display:grid;grid-template-columns:minmax(0,1fr);gap:0 var(--lre-s3);padding:var(--lre-s2) 0;border-top:1px solid var(--lre-hairline);font-size:var(--lre-fs-sm);min-width:0}
.rpe-timings-row:first-child{border-top:0}
.rpe-timings-head{display:none}
.rpe-timings-part{font-weight:600;overflow-wrap:anywhere}
@container (min-width:900px){
.rpe-timings-row{grid-template-columns:minmax(0,3fr) repeat(4,minmax(0,1fr));align-items:baseline}
.rpe-timings-head{display:grid;color:var(--lre-muted);font-weight:600}
.rpe-timings-label{display:none}
}
.rpe-gauge{display:flex;height:8px;border-radius:4px;background:var(--lre-well);overflow:hidden;min-width:0}
.rpe-gauge-held{background:var(--lre-accent)}
.rpe-gauge-reserve{background:var(--lre-hairline)}
.rpe-window[data-full=yes] .rpe-gauge-held{background:var(--lre-warn)}
.rpe-open-session{min-width:0}
.rpe-set-table.rpe-skills-table td{vertical-align:top}
.rpe-skill-cell{min-width:10em;max-width:16em}
/* The skill column is as wide as its words need, and opaque over the agents that scroll under it (a card's colour may be see-through).
   Doubled class: the Settings page's table rules, which this table takes, come later in the sheet. */
.rpe-set-table.rpe-skills-table th[scope=row],.rpe-set-table.rpe-skills-table thead th:first-child{min-width:0;max-width:none;z-index:2;background:linear-gradient(var(--lre-card),var(--lre-card)),var(--lre-bar-bg)}
.rpe-set-table.rpe-skills-table th[scope=row]{vertical-align:top}
.rpe-skill-name{width:17em;max-width:60vw}
.rpe-skill-about{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
/* The Agents table's tier and lane headings: across the row, their words held at the left while the columns scroll under them. */
.rpe-group-row>th{background:var(--lre-well);font-weight:400}
.rpe-group-head{position:sticky;left:var(--lre-s2);display:inline-flex}
.rpe-group-lane{padding-left:var(--lre-s3)}
/* An agent's form: a long list of boxes or skills scrolls in its own box; the limits sit side by side as wide as the column lets them. */
.rpe-picks{border:0;margin:0;padding:0;min-width:0}
.rpe-pick-box{max-height:min(40vh,320px);overflow:auto;overscroll-behavior:contain;border:1px solid var(--lre-hairline);border-radius:var(--lre-r-sm);padding:var(--lre-s2);min-width:0}
.rpe-limit{flex:1 1 10em;min-width:9em}
.rpe-web-main:has([data-active-tab] .rpe-rph-desk){max-width:none}
.rpe-measure{container-type:inline-size;min-width:0}
.rpe-measure-modes{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--lre-s3);min-width:0}
.rpe-measure-mode{min-width:0;padding:var(--lre-s3);border:1px solid var(--lre-hairline);border-radius:var(--lre-r-lg)}
.rpe-measure-title{margin:0;display:flex;align-items:center;flex-wrap:wrap;gap:var(--lre-s2);font-size:var(--lre-fs-lg)}
.rpe-measure-repeats{margin:0;padding-left:1.2em;min-width:0}
.rpe-measure-turns{max-width:100%;overflow-x:auto;overscroll-behavior:contain}
.rpe-measure-table{border-collapse:collapse;font-size:var(--lre-fs-sm);width:max-content}
.rpe-measure-table th,.rpe-measure-table td{padding:var(--lre-s1) var(--lre-s2);border-top:1px solid var(--lre-hairline);text-align:right;white-space:nowrap}
.rpe-measure-table thead th{color:var(--lre-muted);font-weight:600}
.rpe-measure-table tbody th{text-align:left}
@container (min-width:900px){
.rpe-measure-modes{grid-template-columns:repeat(3,minmax(0,1fr))}
}
.rpe-beat{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--lre-s2) var(--lre-s3);min-width:0}
.rpe-beat>*{min-width:0}
@container (min-width:900px){
.rpe-beat{grid-template-columns:minmax(0,3fr) minmax(0,2fr);align-items:start}
}
.rpe-grid-pane{max-width:100%;max-height:70vh;overflow:auto;border:1px solid var(--lre-hairline);border-radius:var(--lre-r-sm);background:var(--lre-well);overscroll-behavior:contain}
.rpe-grid{display:grid;width:max-content;font:var(--lre-fs-sm)/1 var(--lre-mono)}
.rpe-square{display:flex;align-items:center;justify-content:center;width:var(--rpe-square,1.7em);height:var(--rpe-square,1.7em);border:1px solid var(--lre-hairline);box-sizing:border-box;user-select:none;cursor:pointer}
.rpe-square.wall{background:var(--lre-muted);color:var(--lre-surface)}
.rpe-square.held{background:var(--lre-accent-soft);color:var(--lre-accent-text);font-weight:700}
.rpe-square.picked{outline:2px solid var(--lre-accent);outline-offset:-2px}

.rpe-web{min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;background:var(--lre-surface)}
.rpe-web-top{position:sticky;top:0;z-index:6;display:flex;align-items:center;gap:var(--lre-s2) var(--lre-s3);padding:env(safe-area-inset-top,0px) var(--lre-s4) 0;background:var(--lre-bar-bg);border-bottom:1px solid var(--lre-hairline);min-width:0}
.rpe-web-brand{flex:none;font-weight:700;font-size:var(--lre-fs-lg);letter-spacing:.02em}
.rpe-web-nav{position:relative;flex:0 1 auto;min-width:0;display:flex;gap:var(--lre-s1)}
.rpe-web-nav>button{display:inline-flex;align-items:center;gap:var(--lre-s1);min-height:var(--lre-tap);padding:0 var(--lre-s2);border:0;border-radius:var(--lre-r-lg);background:transparent;color:var(--lre-muted);font-weight:500;white-space:nowrap;transition:background-color var(--lre-fast),color var(--lre-fast)}
.rpe-web-nav>button:hover:not(:disabled){background:var(--lre-hover);color:var(--lre-fg)}
.rpe-web-nav>button[aria-current=page]{background:var(--lre-accent-soft);color:var(--lre-accent-text);font-weight:600}
.rpe-web-chat{flex:1;min-width:0;text-align:right;font-size:var(--lre-fs-sm);color:var(--lre-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rpe-web-top>.lre-btn{flex:none;white-space:nowrap}
.rpe-web-main{flex:1;width:100%;max-width:1040px;margin:0 auto;padding:var(--lre-s4);display:flex;flex-direction:column;gap:var(--lre-s3);min-width:0}
.rpe-web-bottom{display:none}
.rpe-transport{color:var(--lre-muted);font-size:var(--lre-fs-sm)}
.rpe-web-top .lre-btn,.rpe-web-nav>button{min-height:34px;padding-block:0}
.rpe-update{align-self:center;display:flex;align-items:center;gap:4px;max-width:100%;padding:0 6px 0 12px;border-radius:16px;white-space:nowrap;font-size:12px;color:var(--lre-warn);background:color-mix(in srgb,currentColor 10%,transparent)}
.rpe-update>span{overflow:hidden;text-overflow:ellipsis}
.rpe .rpe-update>button{border:0;background:none;font:inherit;font-weight:600;color:inherit;min-height:24px;min-width:24px;padding:0 3px}
.rpe .rpe-update>button:last-child{font-size:17px}
.rpe-update>button:hover{text-decoration:underline}
@media (width < 780px){
.rpe-web-top{padding-left:var(--lre-s3);padding-right:var(--lre-s3)}
.rpe-web-nav{display:none}
.rpe-web-main{padding:var(--lre-s3) var(--lre-s3) calc(72px + env(safe-area-inset-bottom,0px))}
.rpe .rpe-web-bottom{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:6}
}

.rpe-drawer{container:drawer / inline-size;display:flex;flex-direction:column;gap:var(--lre-s3);padding-bottom:var(--lre-s4);min-width:0}
.rpe-drawer-bar{position:sticky;top:var(--lre-stick-top,0px);z-index:20;display:flex;flex-direction:column;gap:var(--lre-s1);padding:var(--lre-s1) 0;background:var(--lre-bar-bg)}
.rpe-drawer-nav{position:relative;z-index:20;min-width:0}
.rpe .rpe-web-main{gap:2px;padding-top:2px}
.rpe.rpe-drawer{gap:2px}
.rpe .rpe-drawer-bar{padding:0;gap:2px}
.rpe-drawer-nav>.lre-tabs{flex-wrap:nowrap;gap:2px;padding:0}
.rpe .rpe-drawer-nav>.lre-tabs>button{flex:1 0 auto;padding:0 4px;min-width:0;min-height:32px;font-size:12px;white-space:nowrap}
@container drawer (width < 310px){.rpe .rpe-drawer-nav>.lre-tabs>button{font-size:11px;padding-inline:2px}}
.rpe .rpe-web-top button{min-height:34px}
.rpe .rpe-web-top .rpe-more-list button{min-height:var(--lre-tap)}
.rpe-more-list>strong{padding:8px 12px;color:var(--lre-accent-text);font-size:12px;border-bottom:1px solid var(--lre-border)}
.rpe-more-list::after{content:"↓";position:sticky;bottom:0;align-self:end;margin-top:-22px;flex:none;width:22px;text-align:center;pointer-events:none;background:var(--lre-accent-fill);color:var(--lre-accent-fg);border-radius:100%}
.rpe-more-list[data-end]::after{visibility:hidden}
.rpe .rpe-chat-row{display:flex;gap:8px;padding:10px;align-items:center}
.rpe-chat-row .lre-listrow-text{flex:1;min-width:0}
.rpe-chat-row[aria-current]{background:var(--lre-accent-soft)}
.rpe-chat-row .lre-listrow-title{overflow-wrap:anywhere}
.rpe-web-bottom>.lre-bottomnav{position:static;width:100%;overflow-x:auto;scrollbar-width:none;overscroll-behavior-x:contain}
.rpe-web-bottom>.lre-bottomnav>button,.rpe-play .lre-play>.lre-bottomnav>button{flex:1 0 auto;min-width:44px}
.rpe-play .lre-play>.lre-bottomnav{overflow-x:auto;scrollbar-width:none}
.rpe-drawer,.rpe-drawer .lre{--lre-tap:var(--lre-tap-lg)}
@media (width < 680px),(pointer:coarse){
.rpe-web,.rpe-web .lre{--lre-tap:var(--lre-tap-lg)}
}
.rpe button,.rpe summary{min-height:var(--lre-tap);min-width:var(--lre-tap)}
.rpe .lre-btn{overflow-wrap:break-word}
.rpe .lre-seg>button{min-width:var(--lre-tap);flex-basis:auto}
@container (width < 680px){
.lre-listrow-content{flex-wrap:wrap}
.lre-listrow-text{flex-basis:min(100%,10rem)}
.lre-page-header{flex-wrap:wrap}
.lre-page-titles{flex-basis:min(100%,9rem)}
.lre-page-actions{max-width:100%;flex-wrap:wrap}
}

.rpe-frame{display:grid;min-width:0}
.rpe-frame>.rpe-frame-page,.rpe-frame>.rpe-frame-block{grid-area:1/1;min-width:0}
.rpe-frame[data-blocked=yes]>.rpe-frame-page{visibility:hidden}
.rpe-frame-block{align-self:start;display:flex;flex-direction:column;gap:var(--lre-s3);background:var(--lre-surface)}
.rpe-drawer-nav .lre-tabs>button[aria-current=page]{background:var(--lre-accent-soft);color:var(--lre-accent-text);border-color:color-mix(in srgb,var(--lre-accent) 35%,transparent);font-weight:600}

.rpe-more-away{position:fixed;inset:0;z-index:-1}
.rpe-more-list{position:absolute;scrollbar-color:var(--lre-muted) transparent;scrollbar-gutter:stable;right:0;top:calc(100% + var(--lre-s1));z-index:1;display:flex;flex-direction:column;min-width:200px;max-width:calc(100vw - 2 * var(--lre-s2));max-height:calc(var(--rpe-more-room,100vh) - var(--lre-s2) - env(safe-area-inset-bottom,0px));overflow-y:auto;overscroll-behavior:contain;padding:var(--lre-s1);border:1px solid var(--lre-border);border-radius:var(--lre-r-lg);background:var(--lre-bar-bg);box-shadow:var(--lre-shadow-lg)}
.rpe-web-bottom>.rpe-more-list{top:auto;right:var(--lre-s1);bottom:calc(100% + var(--lre-s1));max-height:calc(var(--rpe-more-room,100vh) - var(--lre-s2) - env(safe-area-inset-top,0px))}
.rpe-more-list>button{display:flex;flex:none;align-items:center;gap:var(--lre-s2);min-height:var(--lre-tap-lg);padding:0 var(--lre-s3);border:0;border-radius:var(--lre-r);background:transparent;color:inherit;font-weight:500;text-align:left;transition:background-color var(--lre-fast)}
.rpe-more-list>button:hover:not(:disabled){background:var(--lre-hover)}
.rpe-more-list>button[aria-current=page]{background:var(--lre-accent-soft);color:var(--lre-accent-text);font-weight:600}

.rpe-web-main[data-page=live]{max-width:none}
/* PLAN §2B. The scene comes first in a narrow drawer. */
.rpe-web-main .gathering>.rpe-rph-desk{--desk-room:calc(100dvh - 10rem)}
@media(max-width:679px){.rpe-web-main .gathering>.rpe-rph-desk{--desk-room:calc(100dvh - 22rem)}}
.gathering{display:grid;grid-template-columns:minmax(0,1fr);overflow-wrap:anywhere}
.gathering :is(.g-head,nav,.g-roster,.g-actions,footer,form,.g-trial,.g-check):not(.rpe-rph-desk *){
  display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.gathering :is(.g-head,.g-check){justify-content:space-between}
.gathering .g-head h1{margin:0;font-size:21px}
.g-status{color:var(--lre-muted);font-size:13px}
.g-perspectives{position:relative;max-width:100%}
.g-perspectives summary{display:flex;align-items:center;color:var(--lre-accent-text);cursor:pointer;padding-inline:6px}
.g-perspectives>div{display:flex;flex-direction:column;width:min(18rem,100%);max-height:34dvh;overflow:auto;padding:6px;border:1px solid var(--lre-border);border-radius:12px;background:var(--lre-surface)}
.g-perspectives input{position:sticky;top:0;width:100%;background:var(--lre-surface);color:inherit;border:1px solid var(--lre-border);padding:10px}
.g-roster>span{font-size:12px;color:var(--lre-muted);margin-left:auto}
.g-columns .g-direction{border-left:3px solid var(--lre-accent-text);background:var(--lre-accent-soft)}
.g-columns .g-whisper>small{display:inline-block;padding:4px 8px;border:1px solid currentColor;border-radius:16px}
.gathering :is(button,select,input,textarea):not(.rpe-rph-desk *){
  min-width:0;max-width:100%;background:var(--lre-well);color:inherit;font:inherit;
  border:1px solid var(--lre-border);border-radius:9px;min-height:38px;padding:7px 11px}
.gathering button:not(.rpe-rph-desk *){font-size:13px;font-weight:550}
.gathering :is(.g-head,.g-roster,footer) button{border-color:transparent;background:none}
.gathering button:is([aria-pressed=true],:enabled:hover):not(.rpe-rph-desk *){
  background:var(--lre-accent-soft);color:var(--lre-accent-text);border-color:var(--lre-accent)}
.gathering .g-roster{border-block:1px solid var(--lre-border);padding-block:6px}
.gathering small:not(.rpe-rph-desk *),.g-direction label{
  font:600 var(--lre-fs-xs) var(--lre-font);text-transform:uppercase;letter-spacing:.11em;color:var(--lre-muted)}
.gathering .g-roster small{margin-right:6px}
.g-columns,.g-stack,.g-review{display:grid;align-items:start;gap:14px;grid-template-columns:minmax(0,1fr)}
.g-columns{grid-template-columns:minmax(0,1.45fr) minmax(0,1fr)}
.g-columns section{min-width:0;background:var(--lre-card);border:1px solid var(--lre-border);padding:18px;border-radius:15px}
.g-columns article,.g-check{margin-block:13px 0}
.g-columns article:last-child p{margin-bottom:0}
.g-columns h2{font:600 23px/1.2 Georgia,serif;margin:5px 0 10px}
.g-columns p{white-space:pre-wrap;margin:3px 0 10px;font:17px/1.48 Georgia,serif}
.g-columns article strong{color:var(--lre-accent-text);font-size:13px}
.g-columns .g-whisper{background:linear-gradient(135deg,var(--lre-gm-soft),transparent);border-color:color-mix(in srgb,var(--lre-gm) 35%,transparent)}
.g-columns .g-whisper :is(small,article strong){color:var(--lre-gm-text)}
.lre .g-trial{display:flex;align-items:center;background:var(--lre-pos-soft);padding:13px 16px;gap:16px;border-radius:10px;margin-top:13px;color:var(--lre-pos)}
.g-die{display:grid;place-items:center;border:1px solid;border-radius:8px;transform:rotate(-7deg);min-width:38px;min-height:38px;font:bold 18px Georgia,serif}
.g-trial p,.g-review button p,.g-map p{font:13px/1.4 var(--lre-font);margin:2px 0 0;color:var(--lre-muted)}
.g-columns .g-log{max-height:36dvh;overflow:auto;scrollbar-width:thin}
.g-log article:first-child{margin-top:0}
.g-columns form{margin-top:14px}
.g-columns form input{flex:1}
.g-columns textarea{display:block;width:100%;margin-block:8px;resize:vertical}
.gathering .g-direction textarea{font:14px/1.5 var(--lre-font)}
.g-check span{color:var(--lre-muted)}
.g-map{display:grid;overflow:auto;gap:5px;margin-block:18px;
  background:radial-gradient(var(--lre-border) 1px,transparent 1px) 0 0 / 12px 12px;padding:10px}
.g-map>div>div{background:var(--lre-surface);padding:12px 8px;border:1px dashed var(--lre-border);border-radius:9px;text-align:center}
.g-map .g-person{border:1px solid var(--lre-accent);color:var(--lre-accent-text)}
.g-review button{text-align:left}
@container(max-width:740px){
  .g-columns{grid-template-columns:minmax(0,1fr)}
  .g-columns section{padding:13px}
  .gathering .g-head nav[aria-label]{order:1;width:100%;display:grid;grid-template-columns:auto auto auto}
  .gathering .g-head nav button:last-child{grid-column:2 / -1}
  .gathering :is(.g-roster,.g-actions,nav) button{padding-inline:7px}
  .g-columns p:not(.g-trial p,.g-review p,.g-map p){font-size:16px}
  .g-columns :is(input,textarea){font-size:16px}
  .gathering .g-roster{gap:3px}
}
.rpe-page[data-page=live]{max-width:100%;overflow-x:clip}
.rpe-lane{display:flex;flex-direction:column;gap:var(--lre-s2);min-width:0}
.rpe-session{border:1px solid var(--lre-hairline);border-left:3px solid var(--lre-accent-soft);border-radius:var(--lre-r-lg);background:var(--lre-surface);min-width:0}
.rpe-session>summary{display:flex;flex-wrap:wrap;align-items:center;gap:var(--lre-s1) var(--lre-s2);min-height:var(--lre-tap);padding:var(--lre-s2) var(--lre-s3);cursor:pointer;list-style:none}
.rpe-session>summary::-webkit-details-marker{display:none}
.rpe-session>summary:focus-visible{outline-offset:-2px}
.rpe-standing{padding:var(--lre-s2) var(--lre-s3);border:1px solid var(--lre-hairline);border-radius:var(--lre-r-lg);background:var(--lre-surface);min-width:0;overflow-wrap:anywhere}
.rpe-model-picker{display:flex;flex-direction:column;gap:var(--lre-s1);min-width:0;width:100%}
.rpe-model-picker-row{display:flex;flex-wrap:wrap;align-items:center;gap:var(--lre-s1);min-width:0}
.rpe-model-picker-row>.rpe-model-select{flex:1 1 12rem;min-width:0}
.rpe-model-picker-row>button{flex:none}
.rpe-effort-select{display:flex;flex-direction:column;gap:2px;min-width:0}
`;

export const UI_CSS = [TOKENS_CSS, COMPONENTS_CSS, OWN_CSS, SETTINGS_PAGE_CSS, USAGE_PAGE_CSS, RUNTIME_PAGE_CSS].join("\n");
