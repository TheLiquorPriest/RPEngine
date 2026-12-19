// GM → Entities → Create Person or Item (DESIGN §7, §8): someone or something new in the chat's world, as the GM's own edit with its Undo: its
// kind, its name, its tier, where it starts and whether it lives its own day. What is left as the world gives it (the tier, its
// own day) is not sent, so the engine fills it as a spawn in play is filled.

import { useId, useState } from "preact/hooks";
import type { EditOp } from "../../shared/edit-ops";
import type { GmView } from "../../shared/state-view";
import { Button, Field, Section } from "../components";
import { placesMatching } from "../requests";
import type { Editor } from "./editor";

/** The Spawn form as filled in: "" for a choice left as the world gives it; `agent` null likewise. */
export interface SpawnForm {
  kind: string;
  name: string;
  tier: string;
  place: string;
  agent: boolean | null;
}

/** The `spawn` operation the form asks for; null until it names a kind and a name. */
export function spawnOp(form: SpawnForm): EditOp | null {
  const name = form.name.trim();
  if (form.kind === "" || name === "") return null;
  return { op: "spawn", kind: form.kind, name, ...(form.tier === "" ? {} : { tier: form.tier }), ...(form.place === "" ? {} : { place: form.place }), ...(form.agent === null ? {} : { agent: form.agent }) };
}

/** The form a new one starts from: no kind or name yet, at the player character's place. */
export function blankSpawn(gm: Pick<GmView, "entities">): SpawnForm {
  return { kind: "", name: "", tier: "", place: gm.entities.find((e) => e.pov)?.place ?? "", agent: null };
}

/** The Spawn form; `spawned` hears the name of one the engine took. */
export function SpawnSection(props: { editor: Editor; spawned?(name: string): void }) {
  const { editor } = props;
  const [form, setForm] = useState<SpawnForm>(() => blankSpawn(editor.gm));
  const [search, setSearch] = useState("");
  const ids = { kind: useId(), name: useId(), tier: useId(), place: useId(), agent: useId() };
  const op = spawnOp(form);
  const found = placesMatching(editor.gm.places, search);
  // The place chosen stays offered while the search narrows past it.
  const places = form.place === "" || found.some((p) => p.id === form.place) ? found : [...editor.gm.places.filter((p) => p.id === form.place), ...found];
  const set = (patch: Partial<SpawnForm>) => setForm({ ...form, ...patch });
  return (
    <Section title="New person or item">
      <span class="lre-field-help">Someone or something new in this chat's world. It is your own edit: its Undo takes it away again.</span>
      <Field label="Kind" for={ids.kind}>
        <select id={ids.kind} class="lre-input" value={form.kind} onChange={(event) => set({ kind: event.currentTarget.value })}>
          <option value="">Choose a kind…</option>
          {editor.gm.kinds.map((k) => (
            <option key={k.id} value={k.id}>
              {k.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Name" for={ids.name}>
        <input id={ids.name} class="lre-input" value={form.name} onInput={(event) => set({ name: event.currentTarget.value })} />
      </Field>
      <Field label="Tier" for={ids.tier} help="How deeply the engine simulates it.">
        <select id={ids.tier} class="lre-input" value={form.tier} onChange={(event) => set({ tier: event.currentTarget.value })}>
          <option value="">As the world spawns one</option>
          {editor.gm.tiers.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Where it starts" for={ids.place} help="Type to narrow the places, then pick one.">
        <input class="lre-input" type="search" placeholder="Search places" aria-label="Search places" value={search} onInput={(event) => setSearch(event.currentTarget.value)} />
        <select id={ids.place} class="lre-input" value={form.place} onChange={(event) => set({ place: event.currentTarget.value })}>
          <option value="">Nowhere yet</option>
          {places.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Lives its own day" for={ids.agent} help="Agendas and plans of its own.">
        <select id={ids.agent} class="lre-input" value={form.agent === null ? "" : String(form.agent)} onChange={(event) => set({ agent: event.currentTarget.value === "" ? null : event.currentTarget.value === "true" })}>
          <option value="">As its tier gives</option>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </select>
      </Field>
      <Button
        variant="primary"
        icon="plus"
        disabled={editor.busy || op === null}
        onClick={() => {
          if (op === null) return;
          const name = form.name.trim();
          void editor.edit([op]).then((applied) => {
            if (!applied) return;
            setForm(blankSpawn(editor.gm));
            props.spawned?.(name);
          });
        }}
      >
        Create
      </Button>
    </Section>
  );
}
