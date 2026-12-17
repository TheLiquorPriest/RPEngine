// The pages' styles: today's design tokens and atoms (`src/frontend/styles/`), which follow Lumiverse's
// theme inside its drawer and fall back to their own dark values in the web shell, then the new pages'
// own rules, all under `rpe-`. Two width rules decide the web shell's navigation (frame.tsx's bars): below
// 1400 px, where the bar across the top cannot hold every page and still name the chat, it keeps the pages
// used most and More; below 680 px it gives way to the bar at the bottom. The drawer always has its own.

import { commandStyles } from "./board/command-styles";
import { desktopStyles } from "./board/desktop-styles";
import { feedStyles } from "./board/feed-styles";
import { libraryStyles } from "./board/panes/library-styles";
import { sceneStyles } from "./board/panes/scene-styles";
import { mobileStyles } from "./board/mobile/styles";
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
.rpe-talk>li{min-width:0}
/* His messages in a tinted bubble to the right, the answers on the ground with a quiet line naming whose they are: told apart at a
   glance. The tint is the accent over whatever ground the shell has (Lumiverse's theme, or the web app's), and the words keep the
   shell's own colour over it. */
.rpe-talk-user{align-self:flex-end;max-width:min(88%,42rem);padding:var(--lre-s2) var(--lre-s3);border:1px solid color-mix(in srgb,var(--lre-accent) 40%,transparent);border-radius:var(--lre-r-lg) var(--lre-r-lg) var(--lre-r-sm) var(--lre-r-lg);background:color-mix(in srgb,var(--lre-accent) 16%,transparent)}
.rpe-talk-who{display:block}
[data-talks] .lre-listrow-title{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.rpe-talk-head .lre-page-header{flex-wrap:nowrap;min-height:48px}
.rpe-talk-head .lre-page-titles{flex:1 1 0;min-width:0}
.rpe-talk-head :is(.lre-page-title,.lre-page-sub){min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rpe-talk-head .lre-page-title{font-size:var(--lre-fs-md)}
.rpe-talk-head .lre-page-header>.lre-iconbtn{margin-left:0}
.rpe-talk-menu{position:relative}
.rpe-talk-menu>summary{list-style:none;cursor:pointer}
.rpe-talk-menu>summary::-webkit-details-marker{display:none}
.rpe-talk-menu-list{position:absolute;right:0;top:calc(100% + var(--lre-s1));z-index:7;display:flex;flex-direction:column;width:min(20rem,86vw);padding:var(--lre-s1);border:1px solid var(--lre-hairline);border-radius:var(--lre-r);background:var(--lre-bar-bg);box-shadow:0 6px 24px rgba(0,0,0,.45)}
.rpe-talk-menu-list>button{display:flex;align-items:flex-start;gap:var(--lre-s2);min-height:44px;padding:var(--lre-s2);border:0;border-radius:var(--lre-r-sm);background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.rpe-talk-menu-list>button:hover,.rpe-talk-menu-list>button:focus-visible{background:var(--lre-well)}
.rpe-talk-menu-words{display:flex;flex-direction:column;gap:2px;min-width:0}
/* The web app at full width: the list and the thread each scroll on their own, as tall as the view below the page's head. */
@container (min-width:900px){.rpe-page[data-page=assistant] .rpe-files-split[data-open=yes]{height:var(--rpe-split,70vh);align-items:stretch}.rpe-page[data-page=assistant] .rpe-files-split[data-open=yes]>*{min-height:0;overflow-y:auto;overscroll-behavior:contain}}
.rpe-talk-user .rpe-pre{background:none;padding:0;margin:0}
.rpe-talk-tool{padding:var(--lre-s2) var(--lre-s3);border:1px solid var(--lre-hairline);border-radius:var(--lre-r)}
.rpe-talk-tool-name{font-family:var(--lre-mono);font-weight:600;overflow-wrap:anywhere}
.rpe-talk-change{display:flex;align-items:center;justify-content:space-between;gap:var(--lre-s2);min-width:0}
.rpe-talk-change-words{display:flex;flex-direction:column;min-width:0;overflow-wrap:anywhere}
.rpe-talk-change>.lre-btn{flex:none}
.rpe-talk-change>[data-undone]{flex:0 1 auto;text-align:right}
.rpe-talk-holder{min-width:0}
/* A thread's header with its way back, held under what covers the top of the view (the web app's bar: --rpe-top, measured by the page). */
.rpe-talk-head{position:sticky;top:calc(var(--rpe-top,0px) + var(--lre-stick-top,0px));z-index:3;background:var(--lre-bar-bg)}
.rpe-talk-work>.lre-disclosure>summary{font-family:var(--lre-mono);font-size:var(--lre-fs-sm);color:var(--lre-muted)}
.rpe-talk-work .rpe-talk{padding-top:var(--lre-s2)}
/* Over the rows that scroll beneath it: the bars' ground, opaque in both shells (Lumiverse's surface colour is itself a little see-through).
   It sits on what covers the bottom of the view (the web app's page bar, an on-screen keyboard: --rpe-lift, measured by the page) and
   inside the safe area, and the safe area's own inset is not added where the lift already clears it. */
.rpe-talk-composer{position:sticky;bottom:var(--rpe-lift,0px);z-index:3;gap:var(--lre-s1);padding:var(--lre-s2) 0 max(var(--lre-s2),calc(env(safe-area-inset-bottom,0px) - var(--rpe-lift,0px)));background:var(--lre-bar-bg)}
.rpe-talk-composer fieldset{border:0;margin:0;padding:0}
.rpe-talk-box{display:flex;align-items:flex-end;gap:var(--lre-s2);min-width:0}
textarea.lre-input.rpe-talk-input{flex:1;min-width:0;min-height:44px;max-height:min(45vh,24em);resize:none;overflow-y:auto;overscroll-behavior:contain;font-family:inherit;font-size:var(--lre-fs-md);line-height:1.45}
.rpe-talk-actions{display:flex;flex:none;align-items:flex-end;gap:var(--lre-s1)}
.rpe-talk-actions>.lre-btn{min-height:44px;min-width:44px}
.rpe-talk-under{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--lre-s1) var(--lre-s2);min-width:0}
.rpe-talk-enter{max-width:100%;min-height:32px;padding:0 var(--lre-s2);border:1px solid var(--lre-hairline);border-radius:var(--lre-r-sm);-webkit-appearance:none;appearance:none;background:var(--lre-well);color:inherit;font:inherit;font-size:var(--lre-fs-sm)}
.rpe-talk-actions>.lre-iconbtn{min-height:44px;min-width:44px}
/* Typed on by touch: 16 px or more, so iOS does not zoom the page when the box takes focus, and the narrow controls a thumb can hit. */
@media (pointer:coarse){textarea.lre-input.rpe-talk-input{font-size:max(16px,var(--lre-fs-md))}.rpe-talk-enter{min-height:40px;font-size:max(14px,var(--lre-fs-sm))}}
/* The box opened to take the page: as tall as the view the page measured (--rpe-room), the box filling it, Send and the way back beside it. */
.rpe-talk-drafting>.rpe-talk-composer{position:static;display:flex;flex-direction:column;height:var(--rpe-room,80vh);padding-top:0}
.rpe-talk-drafting .rpe-talk-box{flex:1;min-height:0;align-items:stretch}
.rpe-talk-drafting textarea.lre-input.rpe-talk-input{height:auto;max-height:none}
.rpe-talk-drafting .rpe-talk-actions{flex-direction:column;justify-content:flex-end}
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
.rpe-web-top{position:sticky;top:0;z-index:6;display:flex;align-items:center;gap:var(--lre-s2) var(--lre-s3);padding:calc(var(--lre-s2) + env(safe-area-inset-top,0px)) var(--lre-s4) var(--lre-s2);background:var(--lre-bar-bg);border-bottom:1px solid var(--lre-hairline);min-width:0}
.rpe-web-brand{flex:none;font-weight:700;font-size:var(--lre-fs-lg);letter-spacing:.02em}
.rpe-web-nav{position:relative;flex:0 1 auto;min-width:0;display:flex;flex-wrap:wrap;gap:var(--lre-s1)}
.rpe-web-nav>button{display:inline-flex;align-items:center;gap:var(--lre-s1);min-height:var(--lre-tap);padding:0 var(--lre-s2);border:0;border-radius:var(--lre-r-lg);background:transparent;color:var(--lre-muted);font-weight:500;white-space:nowrap;transition:background-color var(--lre-fast),color var(--lre-fast)}
.rpe-web-nav>button:hover:not(:disabled){background:var(--lre-hover);color:var(--lre-fg)}
.rpe-web-nav>button[aria-current=page]{background:var(--lre-accent-soft);color:var(--lre-accent-text);font-weight:600}
.rpe-web-chat{flex:1;min-width:0;text-align:right;font-size:var(--lre-fs-sm);color:var(--lre-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rpe-web-top>.lre-btn{flex:none;white-space:nowrap}
.rpe-web-main{flex:1;width:100%;max-width:1040px;margin:0 auto;padding:var(--lre-s4);display:flex;flex-direction:column;gap:var(--lre-s3);min-width:0}
.rpe-web-nav>button.rpe-more{display:none}
.rpe-web-bottom{display:none}
@media (max-width:1399px){
.rpe-web-nav>button.rpe-spare{display:none}
.rpe-web-nav>button.rpe-more{display:inline-flex}
}
@media (width < 680px){
.rpe-web-top{padding-left:var(--lre-s3);padding-right:var(--lre-s3)}
.rpe-web-nav{display:none}
.rpe-web-main{padding:var(--lre-s3) var(--lre-s3) calc(72px + env(safe-area-inset-bottom,0px))}
.rpe .rpe-web-bottom{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:6}
}

.rpe-drawer{container:drawer / inline-size;display:flex;flex-direction:column;gap:var(--lre-s3);padding-bottom:var(--lre-s4);min-width:0}
.rpe-drawer-bar{position:sticky;top:var(--lre-stick-top,0px);z-index:20;display:flex;flex-direction:column;gap:var(--lre-s1);padding:var(--lre-s1) 0;background:var(--lre-bar-bg)}
.rpe-drawer-nav{position:relative;z-index:20;min-width:0}
.rpe-drawer-nav>.lre-tabs{flex-wrap:nowrap;overflow-x:auto;gap:2px}
.rpe-drawer-nav>.lre-tabs>button{padding-inline:7px}
.rpe-web-bottom>.lre-bottomnav{position:static;width:100%;overflow-x:auto;scrollbar-width:none;overscroll-behavior-x:contain}
.rpe-web-bottom>.lre-bottomnav>button,.rpe-play .lre-play>.lre-bottomnav>button{flex:1 0 auto;min-width:44px}
.rpe-play .lre-play>.lre-bottomnav{overflow-x:auto;scrollbar-width:none}
.rpe-drawer,.rpe-drawer .lre{--lre-tap:var(--lre-tap-lg)}
@media (width < 680px),(pointer:coarse){
.rpe-web,.rpe-web .lre{--lre-tap:var(--lre-tap-lg)}
}
.rpe button,.rpe summary,.rpe .rpe-talk-enter{min-height:var(--lre-tap);min-width:var(--lre-tap)}
.rpe .lre-btn{overflow-wrap:break-word}
.rpe .lre-seg>button{min-width:var(--lre-tap);flex-basis:auto}
.rpe .rpe-talk-composer fieldset{min-width:0;flex-wrap:wrap}
.rpe [data-talk-where] label{display:inline-flex;align-items:center;gap:var(--lre-s1);min-height:44px}
@container (width < 680px){
.rpe-live-links>.rpe-live-repeat{display:none}
.rpe-talk-change-words{flex:1 1 10rem}
.rpe-talk-actions,.rpe-talk-change,[data-work-pane] .lre-spread{flex-wrap:wrap;min-width:0;max-width:100%}
.rpe-talk-menu-list{width:min(20rem,88cqi);max-height:50dvh;overflow:auto}
.rpe-talk-composer{max-height:calc(var(--rpe-room,90dvh) * .65);overflow-y:auto;overscroll-behavior:contain}
.rpe-talk-drafting>.rpe-talk-composer{max-height:none}
.rpe-talk-drafting .rpe-talk-box{flex-direction:column}
.rpe-talk-drafting .rpe-talk-actions{flex-direction:row}
.rpe-talk-composer:not([data-drafting]){padding-top:0;row-gap:0}
.rpe-talk-under[data-touch] .rpe-talk-enter{display:none}
.rpe-talk-under>.lre-btn{margin-left:auto}
.rpe-talk-enter{min-width:0}
.lre-listrow-content{flex-wrap:wrap}
.lre-listrow-text{flex-basis:min(100%,10rem)}
.lre-page-header{flex-wrap:wrap}
.lre-page-titles{flex-basis:min(100%,9rem)}
.lre-page-actions{max-width:100%;flex-wrap:wrap}
}
@container (width < 520px){
/* The full editor keeps the Enter setting on narrow keyboards and touch screens. */
.rpe-talk-composer:not([data-drafting]) .rpe-talk-enter{display:none}
.rpe-talk-under .lre-btn{padding-inline:var(--lre-s1)}
}
@container (max-width:350px){
.rpe-talk-box{flex-direction:column;align-items:stretch}
.rpe-talk-box textarea.rpe-talk-input{flex:auto}
.rpe-talk-drafting .rpe-talk-box textarea.rpe-talk-input{flex:1}
.rpe-talk-actions{justify-content:flex-end}
.rpe-talk-under>.lre-btn{flex:1 0 auto}
}

.rpe-frame{display:grid;min-width:0}
.rpe-frame>.rpe-frame-page,.rpe-frame>.rpe-frame-block{grid-area:1/1;min-width:0}
.rpe-frame[data-blocked=yes]>.rpe-frame-page{visibility:hidden}
.rpe-frame-block{align-self:start;display:flex;flex-direction:column;gap:var(--lre-s3);background:var(--lre-surface)}
.rpe-drawer-nav .lre-tabs>button[aria-current=page]{background:var(--lre-accent-soft);color:var(--lre-accent-text);border-color:color-mix(in srgb,var(--lre-accent) 35%,transparent);font-weight:600}

.rpe-more-away{position:fixed;inset:0;z-index:-1}
.rpe-more-list{position:absolute;right:0;top:calc(100% + var(--lre-s1));z-index:1;display:flex;flex-direction:column;min-width:200px;max-width:calc(100vw - 2 * var(--lre-s2));max-height:calc(var(--rpe-more-room,100vh) - var(--lre-s2) - env(safe-area-inset-bottom,0px));overflow-y:auto;overscroll-behavior:contain;padding:var(--lre-s1);border:1px solid var(--lre-border);border-radius:var(--lre-r-lg);background:var(--lre-bar-bg);box-shadow:var(--lre-shadow-lg)}
.rpe-web-bottom>.rpe-more-list{top:auto;right:var(--lre-s1);bottom:calc(100% + var(--lre-s1));max-height:calc(var(--rpe-more-room,100vh) - var(--lre-s2) - env(safe-area-inset-top,0px))}
.rpe-more-list>button{display:flex;flex:none;align-items:center;gap:var(--lre-s2);min-height:var(--lre-tap-lg);padding:0 var(--lre-s3);border:0;border-radius:var(--lre-r);background:transparent;color:inherit;font-weight:500;text-align:left;transition:background-color var(--lre-fast)}
.rpe-more-list>button:hover:not(:disabled){background:var(--lre-hover)}
.rpe-more-list>button[aria-current=page]{background:var(--lre-accent-soft);color:var(--lre-accent-text);font-weight:600}

/* The Live page: a run's agents by lane, each standing session a box holding its stretches, your words to it and its agents; the chat's standing sessions and shared windows as cards. All wrap to the column, the drawer's included. */
.rpe-web-main[data-page=live]{max-width:none}
@media (min-width:680px){.rpe-web-main[data-page=live]{padding-inline:0}}
.rpe-page[data-page=live]{max-width:100%;overflow-x:clip}
.rpe-live-links{display:flex;flex-wrap:wrap;align-items:center;gap:var(--lre-s1);overflow-wrap:anywhere}
.rpe-live-links .lre-btn{max-width:100%;white-space:normal}
.rpe-live-card{padding:var(--lre-s3);border:1px solid var(--lre-hairline);border-radius:var(--lre-r-lg);background:var(--lre-surface);display:flex;flex-direction:column;gap:var(--lre-s2);min-width:0}
.rpe-live-steer{display:flex;align-items:flex-end;gap:var(--lre-s2);min-width:0}
.rpe-live-steer>textarea.lre-input{flex:1 1 auto;min-width:0;min-height:38px;resize:vertical}
.rpe-live-steer>.lre-btn{flex:none}
@media (pointer:coarse){.rpe-live-steer>textarea.lre-input{font-size:max(16px,var(--lre-fs-md));min-height:44px}.rpe-live-steer>.lre-btn{min-height:44px}}
.rpe-live-pills{display:flex;flex-wrap:wrap;gap:var(--lre-s1);min-width:0}
.rpe-live-pill{display:inline-flex;flex-wrap:wrap;align-items:center;gap:var(--lre-s1);padding:2px var(--lre-s2);border:1px solid var(--lre-hairline);border-radius:var(--lre-r);background:var(--lre-well);font-size:var(--lre-fs-sm);max-width:100%;overflow-wrap:anywhere}
.rpe-live-owed-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--lre-s1) var(--lre-s2);padding:var(--lre-s1) 0;border-top:1px solid var(--lre-hairline);min-width:0}
.rpe-live-owed-row:first-child{border-top:0;padding-top:0}
.rpe-live-piece-trace{padding:var(--lre-s2);border-top:1px solid var(--lre-hairline);background:var(--lre-well);border-radius:0 0 var(--lre-r-sm) var(--lre-r-sm);min-width:0;overflow-x:auto}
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

export const UI_CSS = [TOKENS_CSS, COMPONENTS_CSS, OWN_CSS, SETTINGS_PAGE_CSS, USAGE_PAGE_CSS, RUNTIME_PAGE_CSS, commandStyles, desktopStyles, mobileStyles, feedStyles, libraryStyles, sceneStyles].join("\n");
