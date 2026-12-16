export const RUNTIME_PAGE_CSS = `
.rpe-page[data-page=runtime] .lre-section-head{flex-wrap:wrap}
.rpe-page[data-page=runtime] .lre-btn{white-space:normal;overflow-wrap:anywhere;min-height:var(--lre-tap);height:auto;max-width:100%}
.rpe-page[data-page=runtime] [data-section=builds]>.lre-section-body{display:flex;flex-direction:column;gap:var(--lre-s3)}
.rpe-page[data-page=runtime] [data-section=builds] .rpe-meta{margin:0}
.rpe-identity,.rpe-notes,.rpe-cautions{min-width:0;overflow-wrap:anywhere}
.rpe-identity code{white-space:normal;overflow-wrap:anywhere}
.rpe-identity>div>strong{font-size:var(--lre-fs-lg)}
.rpe-pair{margin-top:var(--lre-s2);padding-inline-start:var(--lre-s2);border-inline-start:2px solid var(--lre-border);font-size:var(--lre-fs-sm)}
.rpe-pair a{display:flex;align-items:center;min-height:var(--lre-tap);color:inherit;text-decoration:underline}
.rpe-build-copies{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr));gap:var(--lre-s3)}
.rpe-notes{border-top:1px solid var(--lre-border);padding-block-start:var(--lre-s2)}
.rpe-note-body{margin-block-start:var(--lre-s2)}
.rpe-note-body p{white-space:pre-wrap}
.rpe-cautions{background:var(--lre-warn-soft);border-inline-start:3px solid var(--lre-warn);padding:var(--lre-s3);border-radius:var(--lre-r)}
.rpe-cautions .rpe-notes{margin-top:var(--lre-s2)}
`;
