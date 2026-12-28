// UX §15.2. Each character editor shares the same two choices and visible labels.
import type { CharacterGender } from "../../kernel/types";

const labels = { male: "Male", female: "Female" } satisfies Record<CharacterGender, string>;
export function genderLabel(gender: CharacterGender) {
  return labels[gender];
}

export function GenderChoice({ value, change, disabled }: {
  value: CharacterGender; change(gender: CharacterGender): void; disabled?: boolean;
}) {
  return <div class="stack" role="group" aria-label="Gender">
    <strong>Gender</strong>
    <div class="segments" style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8, maxWidth: "22rem" }}>
      {(["male", "female"] as const).map(gender =>
        <button key={gender} type="button" disabled={disabled} aria-pressed={gender === value}
          onClick={() => { if (gender !== value) change(gender); }}>{genderLabel(gender)}</button>)}
    </div>
  </div>;
}
