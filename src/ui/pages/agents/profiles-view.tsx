// Profiles on the Agents page (Q5): the profile in force for every chat and for the chat open; the table saved as a profile; and each
// profile with its rows (an agent's, a lane's, a tier's, or every agent's), a row added or taken away, the profile copied, renamed or
// removed. A rename or a removal is the server's, which finds every level that names the profile (every character's and every chat's,
// open or not): renamed, each names the new name; removed, each is named before he confirms and taken back on the same press.

import type { AgentShown as ListedDefinition } from "../../../shared/api";
import { useContext, useState } from "preact/hooks";
import { Badge, Banner, Button, Disclosure, Section } from "../../../frontend/components";
import type { ConnectionShown, ProfileChanged, ProfileNaming, SettingView } from "../../../shared/api";
import type { JsonValue } from "../../../shared/json";
import { AppContext } from "../../app";
import { EffortSelect, effortsForModel, ModelPicker, type ModelPickerClient, type ModelPickerModel } from "../../model-picker";
import { errorWords } from "../../words";
import { copyWrites, dotProblem, FIELDS, type Field, type LevelWrites, levelsWords, type ManyWrite, PROFILE_KEY, profileNameProblem, profileSetAt, profilesOf, type RowFields, rowKey, savedWrites, selectorProblem, selectorWords } from "./profiles";

export interface ProfilesSectionProps {
  client?: ModelPickerClient;
  chat: string | null;
  agents: readonly ListedDefinition[];
  settings: readonly SettingView[];
  connections: readonly ConnectionShown[];
  onWrite(writes: readonly LevelWrites[]): Promise<readonly ListedDefinition[]>;
  /** Renames a profile (`to` its new name) or removes it (`to` null), with every level that names it. */
  onProfile(profile: string, to: string | null): Promise<ProfileChanged>;
  /** Every level that names a profile as the one in force, whichever chat it is. */
  naming(profile: string): Promise<ProfileNaming[]>;
}

/** A field of a row as its cell says it: what it sets, `~` as the next row's, nothing set as a dash. */
function cellWords(value: JsonValue | undefined): string {
  if (value === undefined) return "—";
  if (value === null) return "as the next row says";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** The tiers or the agent's lanes the definitions in force name in their headers, each once, by name: what a profile's tier: and lane: rows select by. */
export function namedOf(agents: readonly ListedDefinition[], key: "tier" | "lane"): string[] {
  return [...new Set(agents.flatMap((a) => (a[key] === undefined ? [] : [a[key]])))].sort();
}

/** A name typed for a profile, with what is wrong with it said beside the field as it is typed. */
function NameField(props: { label: string; value: string; onInput(value: string): void }) {
  const dot = dotProblem(props.value);
  return (
    <label class="lre-field">
      <span class="label">{props.label}</span>
      <input class="lre-input" value={props.value} spellcheck={false} aria-invalid={dot === null ? undefined : "true"} onInput={(e) => props.onInput((e.currentTarget as HTMLInputElement).value)} />
      {dot === null ? null : <span class="lre-neg rpe-meta">{dot}</span>}
    </label>
  );
}

/** One profile opened: its rows, a row added, and the profile copied, renamed or removed. */
function ProfileOpen(props: ProfilesSectionProps & { name: string; rows: ReadonlyMap<string, RowFields>; names: ReadonlySet<string>; press(what: string, writes: () => LevelWrites[], done: string): void; act(what: string, go: () => Promise<string>): void; busy: string | null }) {
  const app = useContext(AppContext);
  const pickerClient = props.client ?? app?.client;
  const { name, rows } = props;
  const [selector, setSelector] = useState("");
  const [row, setRow] = useState<Record<Field, string>>({ connection: "", model: "", effort: "" });
  const [loadedModels, setLoadedModels] = useState<readonly ModelPickerModel[]>([]);
  const [copyAs, setCopyAs] = useState("");
  const [renameTo, setRenameTo] = useState("");
  // Asked to remove it: the levels that name it, once read (null while they are read).
  const [asking, setAsking] = useState<{ levels: ProfileNaming[] | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const tiers = namedOf(props.agents, "tier");
  const lanes = namedOf(props.agents, "lane");
  const fallbackModels: ModelPickerModel[] = [...new Set(props.connections.flatMap((c) => (c.model === undefined ? [] : [c.model])))].sort().map((id) => ({ id, name: id }));
  const ask = (): void => {
    setAsking({ levels: null });
    props.naming(name).then(
      (levels) => setAsking({ levels }),
      (error: unknown) => {
        setAsking(null);
        setProblem(errorWords(error));
      },
    );
  };
  const add = (): void => {
    const wanted = selector.trim();
    const why = selectorProblem(wanted) ?? (FIELDS.every((f) => row[f].trim() === "") ? "Set at least one of its connection, model and effort." : null);
    setProblem(why);
    if (why !== null) return;
    const writes = FIELDS.flatMap((f): ManyWrite[] => (row[f].trim() === "" ? [] : [{ key: rowKey(name, wanted, f), value: row[f].trim() }]));
    props.press(`add:${name}`, () => [{ level: "global", writes }], `The row for ${wanted} is written in ${name}.`);
    setSelector("");
    setRow({ connection: "", model: "", effort: "" });
  };
  const named = (wanted: string, then: (to: string) => void): void => {
    const why = profileNameProblem(wanted.trim(), props.names);
    setProblem(why);
    if (why === null) then(wanted.trim());
  };
  return (
    <div class="lre-stack" data-profile-open={name}>
      <div class="rpe-set-tablewrap">
        <table class="rpe-set-table" data-profile-rows={name}>
          <thead>
            <tr>
              <th scope="col">Row</th>
              <th scope="col">Connection</th>
              <th scope="col">Model</th>
              <th scope="col">Effort</th>
              <th scope="col">
                <span class="rpe-meta">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {[...rows].map(([sel, fields]) => (
              <tr key={sel} data-profile-row={sel}>
                <th scope="row">
                  <span class="lre-stack">
                    <code>{sel}</code>
                    <span class="rpe-meta">{selectorWords(sel)}</span>
                  </span>
                </th>
                {FIELDS.map((f) => (
                  <td key={f}>{cellWords(fields[f])}</td>
                ))}
                <td>
                  <span class="lre-inline">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSelector(sel);
                        setRow({
                          connection: typeof fields.connection === "string" ? fields.connection : "",
                          model: typeof fields.model === "string" ? fields.model : "",
                          effort: typeof fields.effort === "string" ? fields.effort : "",
                        });
                        setProblem(null);
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="close"
                      label={`Take away the row ${sel}`}
                      busy={props.busy === `row:${name}:${sel}`}
                      onClick={() => props.press(`row:${name}:${sel}`, () => [{ level: "global", writes: FIELDS.flatMap((f): ManyWrite[] => (fields[f] === undefined ? [] : [{ key: rowKey(name, sel, f), value: null, remove: true }])) }], `The row ${sel} is taken out of ${name}.`)}
                    />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div class="lre-inline rpe-wrap" data-row-add>
        <label class="lre-field">
          <span class="label">A row for</span>
          <input class="lre-input" list={`rpe-selectors-${name}`} value={selector} spellcheck={false} placeholder="an agent, lane:…, tier:… or *" onInput={(e) => setSelector((e.currentTarget as HTMLInputElement).value)} />
          <datalist id={`rpe-selectors-${name}`}>
            {["*", ...tiers.map((t) => `tier:${t}`), ...lanes.map((l) => `lane:${l}`), ...props.agents.map((a) => a.name)].map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </label>
        <label class="lre-field">
          <span class="label">Connection</span>
          <select class="lre-input" value={row.connection} onChange={(e) => setRow({ ...row, connection: (e.currentTarget as HTMLSelectElement).value })}>
            <option value="">not set</option>
            <option value="default">your default connection</option>
            {props.connections.map((c) => (
              <option key={c.id} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <div class="lre-field">
          <span class="label">Model</span>
          <ModelPicker
            client={pickerClient}
            connection={row.connection || "default"}
            useDefaultWhenEmpty
            value={row.model}
            placeholder="not set"
            ariaLabel="Model"
            fallbackModels={fallbackModels}
            onModelsLoaded={setLoadedModels}
            onInput={(next) => setRow({ ...row, model: next })}
          />
        </div>
        <label class="lre-field">
          <span class="label">Effort</span>
          <EffortSelect
            value={row.effort}
            emptyLabel="not set"
            supported={effortsForModel(loadedModels, row.model.trim() || props.connections.find(c =>
              !row.connection || row.connection === "default" ? c.default : c.name === row.connection)?.model || "")}
            onChange={(next) => setRow({ ...row, effort: next })}
          />
        </label>
        <Button size="sm" busy={props.busy === `add:${name}`} onClick={add}>
          Write the row
        </Button>
      </div>
      <p class="rpe-meta" data-named>
        {`A row for an agent stands over its lane's, its tier's and every agent's. A row written again for the same agent replaces the fields it sets. `}
        {tiers.length + lanes.length === 0
          ? "No definition in force names a tier or a lane in its header, so a tier: or lane: row matches no agent here."
          : `The definitions in force name the tiers ${tiers.join(", ") || "none"} and the agent's lanes ${lanes.join(", ") || "none"}.`}
      </p>
      <div class="lre-inline rpe-wrap">
        <NameField label="Copy it as" value={copyAs} onInput={setCopyAs} />
        <Button size="sm" variant="ghost" busy={props.busy === `copy:${name}`} onClick={() => named(copyAs, (to) => props.press(`copy:${name}`, () => copyWrites(rows, to), `${name} is copied as ${to}.`))}>
          Copy
        </Button>
        <NameField label="Rename it to" value={renameTo} onInput={setRenameTo} />
        <Button
          size="sm"
          variant="ghost"
          busy={props.busy === `rename:${name}`}
          onClick={() =>
            named(renameTo, (to) =>
              props.act(`rename:${name}`, async () => {
                const changed = await props.onProfile(name, to);
                return `${name} is now ${to}. ${changed.levels.length === 0 ? "No level named it." : `Moved to ${to}: ${levelsWords(changed.levels)}.`}`;
              }),
            )
          }
        >
          Rename
        </Button>
        {asking !== null ? null : (
          <Button size="sm" variant="ghost" onClick={ask}>
            Remove it
          </Button>
        )}
      </div>
      {asking === null ? null : (
        <Banner tone="warn" icon="alert" title={`Remove the profile ${name}?`}>
          <span data-naming>{asking.levels === null ? "Reading which levels name it…" : asking.levels.length === 0 ? "Its rows go. No level names it." : `Its rows go, and ${levelsWords(asking.levels)} ${asking.levels.length === 1 ? "names" : "name"} it: each is taken back to no profile on the same press.`}</span>
          <div class="lre-inline">
            <Button
              variant="danger"
              disabled={asking.levels === null}
              busy={props.busy === `remove:${name}`}
              onClick={() =>
                props.act(`remove:${name}`, async () => {
                  const changed = await props.onProfile(name, null);
                  return `${name} is removed. ${changed.levels.length === 0 ? "No level named it." : `Taken back to no profile: ${levelsWords(changed.levels)}.`}`;
                })
              }
            >
              Remove
            </Button>
            <Button variant="ghost" onClick={() => setAsking(null)}>
              Keep it
            </Button>
          </div>
        </Banner>
      )}
      {problem === null ? null : <p class="lre-neg rpe-meta">{problem}</p>}
    </div>
  );
}

export function ProfilesSection(props: ProfilesSectionProps) {
  const profiles = profilesOf(props.settings);
  const names = new Set(profiles.keys());
  const set = profileSetAt(props.settings);
  const global = set.find((at) => at.level === "global")?.value;
  const own = set.find((at) => at.level === "chat")?.value;
  const inForce = props.agents[0]?.runsOn.profile ?? null;
  const [saveAs, setSaveAs] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const act = (what: string, go: () => Promise<string>): void => {
    if (busy !== null) return;
    setBusy(what);
    setSaid(null);
    setProblem(null);
    go().then(
      (done) => {
        setBusy(null);
        setSaid(done);
      },
      (error: unknown) => {
        setBusy(null);
        setProblem(errorWords(error));
      },
    );
  };
  const press = (what: string, writes: () => LevelWrites[], done: string): void =>
    act(what, async () => {
      await props.onWrite(writes().filter((lw) => lw.writes.length > 0));
      return done;
    });
  const inForceAt = (level: "global" | "chat", value: string): void => {
    const write: ManyWrite = value === "" ? { key: PROFILE_KEY, value: null, remove: true } : value === "~" ? { key: PROFILE_KEY, value: null } : { key: PROFILE_KEY, value };
    const where = level === "global" ? "every chat" : "this chat";
    press(`in-force:${level}`, () => [{ level, writes: [write] }], value === "" ? (level === "global" ? "No profile is in force for every chat." : "This chat takes every chat's profile.") : value === "~" ? "No profile is in force for this chat." : `${value} is in force for ${where}.`);
  };
  const save = (): void => {
    const name = saveAs.trim();
    const why = profileNameProblem(name, names);
    setProblem(why);
    if (why !== null) return;
    press("save", () => [{ level: "global", writes: savedWrites(name, props.agents) }], `The table is saved as ${name}: a row for each of its ${props.agents.length} agents. Choose it below to put it in force.`);
    setSaveAs("");
  };
  return (
    <Section id="profiles" title="Profiles">
      <p class="rpe-meta">A profile sets the connection, model and effort of many agents at once: a row for an agent, a lane, a tier, or * for every agent. An agent's own setting stands over it; where a row sets nothing, the next row, then the agent's definition, holds.</p>
      <div class="lre-inline rpe-wrap" data-in-force>
        <label class="lre-field">
          <span class="label">In force for every chat</span>
          <select class="lre-input" value={typeof global === "string" ? global : ""} disabled={busy !== null} onChange={(e) => inForceAt("global", (e.currentTarget as HTMLSelectElement).value)}>
            <option value="">no profile</option>
            {[...names].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
            {typeof global === "string" && !names.has(global) ? <option value={global}>{`${global} (no such profile)`}</option> : null}
          </select>
        </label>
        {props.chat === null ? null : (
          <label class="lre-field">
            <span class="label">In force for this chat</span>
            <select class="lre-input" value={own === undefined ? "" : own === null ? "~" : String(own)} disabled={busy !== null} onChange={(e) => inForceAt("chat", (e.currentTarget as HTMLSelectElement).value)}>
              <option value="">as every chat</option>
              <option value="~">no profile</option>
              {[...names].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
              {typeof own === "string" && !names.has(own) ? <option value={own}>{`${own} (no such profile)`}</option> : null}
            </select>
          </label>
        )}
        <span class="rpe-meta" data-profile-now>
          {inForce === null ? "No profile is in force here now." : `In force here now: ${inForce}.`}
        </span>
      </div>
      <div class="lre-inline rpe-wrap" data-save-profile>
        <NameField label="Save the table as a profile named" value={saveAs} onInput={setSaveAs} />
        <Button size="sm" busy={busy === "save"} disabled={props.agents.length === 0} onClick={save}>
          Save as a profile
        </Button>
      </div>
      {names.size === 0 ? <p class="lre-muted rpe-line">No profile yet. Save the table as one, or set the agents first and save it then.</p> : null}
      {[...profiles].map(([name, rows]) => (
        <Disclosure
          key={name}
          summary={
            <span class="lre-inline">
              <strong>{name}</strong>
              <span class="rpe-meta">{`${rows.size} ${rows.size === 1 ? "row" : "rows"}`}</span>
              {inForce === name ? <Badge tone="pos">in force here</Badge> : null}
            </span>
          }
        >
          <ProfileOpen {...props} name={name} rows={rows} names={names} press={press} act={act} busy={busy} />
        </Disclosure>
      ))}
      {said === null ? null : (
        <Banner tone="info" icon="check" title="Done">
          <span data-said>{said}</span>
        </Banner>
      )}
      {problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Nothing was written">
          <span data-problem>{problem}</span>
        </Banner>
      )}
    </Section>
  );
}
