// UX §§2.2, 5.4, 11, 13.2, 13.8 and API ch. 11. Preview the draft without changing the reader.
import { useState } from "preact/hooks";
import { Dialog } from "../components";
import { explain } from "../workshop/http";
import { useAction } from "../workshop/state";
import type { Ink, Mode } from "../tokens";

export interface Reading {
  font: "editorial" | "serif" | "ui" | "dyslexia";
  size: number;
  leading: number;
  measure: number;
  ink: Ink;
  dialogueVoice?:"optical"|"match"|"humanist";
  diegeticCards?:"styled"|"plain";
  portraits: boolean;
  displayStyles: boolean;
  mode: Mode | "world" | "system";
  presentation: { parchment: boolean; redactions: boolean };
}
export interface Snippet { id: string; label: string; text: string }
export type Settings = Record<string, unknown>;
export const initialReading: Reading = {
  font: "editorial", size: 16, leading: 1.65, measure: 66, ink: "vivid", dialogueVoice:"optical", diegeticCards:"styled", mode: "world",
  portraits: true, displayStyles: true, presentation: { parchment: true, redactions: true },
};

// Keep the comfortable slider range while preserving wider values saved in System.
const sliders = [
  { key: "size", label: "Font size", min: 14, max: 24, step: 1, unit: "px", bounds: [13, 24] },
  { key: "leading", label: "Line height", min: 1.45, max: 2, step: 0.01, unit: "", bounds: [1.2, 2.2] },
  { key: "measure", label: "Measure", min: 58, max: 80, step: 1, unit: "ch", bounds: [52, 82] },
] as const;

export function readComfort(values: Settings): Reading {
  const reading = { ...initialReading };
  const pick = <T extends string>(key: string, options: T[], fallback: T) => {
    const value = values["ui.reading." + key] as T;
    return options.includes(value) ? value : fallback;
  };
  for (const { key, bounds: [min, max] } of sliders) {
    const n = values["ui.reading." + key];
    if (typeof n === "number" && n >= min && n <= max) reading[key] = n;
  }
  reading.font = pick("font", ["editorial", "serif", "ui", "dyslexia"], reading.font);
  reading.ink = pick("ink", ["off", "subtle", "vivid"], reading.ink);
  reading.dialogueVoice=pick("dialogueVoice",["optical","match","humanist"] as const,"optical");
  reading.diegeticCards=pick("diegeticCards",["styled","plain"] as const,"styled");
  reading.mode = pick("mode", ["world", "light", "dark", "system"], reading.mode);
  const portraits = values["ui.reading.portraits"];
  if (typeof portraits === "boolean") reading.portraits = portraits;
  const styles = values["ui.reading.displayStyles"];
  if (typeof styles === "boolean") reading.displayStyles = styles;
  const rules = values["ui.presentationRules"] as Partial<Reading["presentation"]> | undefined;
  if (typeof rules?.parchment === "boolean" && typeof rules.redactions === "boolean")
    reading.presentation = { parchment: rules.parchment, redactions: rules.redactions };
  return reading;
}

export const dialogueLabels: Record<Ink, string> = {
  vivid: "Colored Dialogue", subtle: "Subtle Bar + Name", off: "Plain Narration",
};

export function ReadingPreview({ reading, compact = false }: { reading: Reading; compact?: boolean }) {
  const { ink, font, size, leading, measure, dialogueVoice } = reading;
  return <article class={compact ? "reading-preview" : "reading-preview sys-line"} aria-label="Dialogue preview"
    style={{ fontFamily: font === "serif" ? "serif" : "var(--font-" + font + ")",
      fontSize: size + "px", lineHeight: leading, maxWidth: measure + "ch" }}>
    {!compact && <p>A window on the hill still held the last light of the evening. The ferryman stopped winding the rope.</p>}
    <span class="play-quote" data-ink={ink} data-dialogue-voice={ink === "off" ? undefined : dialogueVoice ?? "optical"}
      style={{ "--speaker": "var(--accent)", color: ink === "vivid" ? "var(--accent)" : "var(--fg-primary)",
        borderInlineStartColor: ink === "subtle" ? "var(--accent)" : "transparent",
        ...(ink === "vivid" && { fontWeight: 480, letterSpacing: "0.005em" }) }}>
      {ink === "subtle" && <span class="play-speaker">Ferryman </span>}“See that? Someone’s waiting for us.”
    </span>
  </article>;
}

export function ReadingComfort({ reading, save, close }: {
  reading: Reading; save(values: Settings): Promise<void>; close(): void;
}) {
  const [draft, update] = useState(reading);
  const { run, busy, error } = useAction();
  const change = <K extends keyof Reading>(key: K, value: Reading[K]) => update(old => ({ ...old, [key]: value }));
  return <Dialog title="Reading Comfort" close={close} busy={busy}>
    <form class="stack reading-comfort" onSubmit={e => {
      e.preventDefault();
      void run(async () => {
        const { presentation, ...fields } = draft;
        await save({ ...Object.fromEntries(Object.entries(fields).map(([k, v]) => ["ui.reading." + k, v])),
          "ui.presentationRules": presentation });
        close();
      });
    }}>
      <label>Font family<select value={draft.font} onChange={e => change("font", e.currentTarget.value as Reading["font"])}>
        <option value="editorial">Editorial Serif</option><option value="serif">Classic Serif</option><option value="ui">Clean Sans</option>
        <option value="dyslexia">Dyslexia-Friendly</option>
      </select></label>
      {sliders.map(({ key, label, min, max, step, unit }) =>
        <label key={key}>{label} · {draft[key]}{unit}
          <input type="range" min={Math.min(min, reading[key])} max={Math.max(max, reading[key])} step={step} value={draft[key]} onInput={e => change(key, e.currentTarget.valueAsNumber)} />
        </label>)}
      <label>Dialogue<select value={draft.ink} onChange={e => change("ink", e.currentTarget.value as Ink)}>
        {Object.entries(dialogueLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Dialogue Voice<select value={draft.dialogueVoice} onChange={e=>change("dialogueVoice",e.currentTarget.value as Reading["dialogueVoice"])}>
        <option value="optical">Optical Serif Lift</option><option value="match">Match Narration</option><option value="humanist">Clean Humanist Sans</option>
      </select></label>
      <ReadingPreview reading={draft} compact />
      <label>Diegetic Cards<select value={draft.diegeticCards} onChange={e=>change("diegeticCards",e.currentTarget.value as Reading["diegeticCards"])}>
        <option value="styled">Styled Cards</option><option value="plain">Plain Transcript</option>
      </select></label>
      <label>Color mode<select value={draft.mode} onChange={e => change("mode", e.currentTarget.value as Reading["mode"])}>
        <option value="world">Follow world</option><option value="light">Light</option><option value="dark">Dark</option><option value="system">Follow system</option>
      </select></label>
      <label class="row"><input type="checkbox" checked={draft.portraits}
        onChange={e => change("portraits", e.currentTarget.checked)} />Speaker portraits</label>
      <label class="row"><input type="checkbox" checked={draft.displayStyles}
        onChange={e => change("displayStyles", e.currentTarget.checked)} />Display Styles</label>
      <details><summary>Safe Presentation Rules</summary>
        <p>Read-only effects. Your original prose stays intact.</p>
        {(["parchment", "redactions"] as const).map(key => <label class="row" key={key}>
          <input type="checkbox" checked={draft.presentation[key]} onChange={e =>
            change("presentation", { ...draft.presentation, [key]: e.currentTarget.checked })} />
          {key === "parchment" ? "Frame letters" : "Cover marked redactions"}
        </label>)}
      </details>
      {error && <p role="alert">{explain(error)}</p>}
      <button class="primary" disabled={busy}>Save Reading Comfort</button>
    </form>
  </Dialog>;
}
