// UX §2. Embed CSS as text in the extension's isolated shadow roots.
declare module "*hud.css" { const text: string; export default text; }
declare module "*studio.css" { const text: string; export default text; }
