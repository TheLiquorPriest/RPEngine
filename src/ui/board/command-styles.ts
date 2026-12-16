// Live §5.4, §5.6. Keep the terminal prompt small and the sheet reachable.
export const commandStyles = `
.rpe-command, .rpe-quick, .rpe-command label, .rpe-command .lre-input {
  min-width: 0; max-width: 100%; overflow-wrap: anywhere;
}
.rpe-command-entry { display: flex; flex-wrap: wrap; gap: .375rem; align-items: center }
.rpe-command-entry textarea { flex: 1 1 12rem; font: inherit; resize: vertical }
.rpe-command-panel, .rpe-command-text {
  overflow: auto; white-space: pre-wrap; max-height: 55dvh; margin: 0; padding: .5rem;
}
.rpe-command-panel { border: 1px solid currentColor; border-radius: .5rem; white-space: normal }
.rpe-command :focus-visible, .rpe-command:focus-visible { outline: 2px solid currentColor; outline-offset: 2px }
.rpe-command .rpe-model-picker [data-load-models] { display: none }
.rpe-quick { padding-bottom: max(.75rem, env(safe-area-inset-bottom)); overflow-y: auto }
.rpe-quick .lre-btn, .rpe-quick select { min-height: 44px; white-space: normal; max-width: 100% }
.rpe-quick .rpe-command-entry textarea { flex-basis: 100% }
.rpe-quick .rpe-command-entry .lre-btn { flex: 1 }
`;
