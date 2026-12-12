// GM → People (plan §14, the GM view; DESIGN §7, §8): everyone and everything in the chat's world, secrets and the removed included,
// found by a search and a kind; what the player claimed into being, to find and remove; Spawn; and one opened (the page's address
// names it) on its own page (`EntityPage`): its fields, sheet, place, relations, simulation, life, classes and tags, and Remove or
// Restore, each Save one edit with its Undo.

import { useEffect, useState } from "preact/hooks";
import { Banner, Button, Disclosure, Empty, Field, List, ListRow, SearchField, Section, Seg, type SegOption } from "../../../frontend/components";
import { claimedThings, findEntities, nameOf } from "../../../frontend/gm/editor";
import { EntityBadges, EntityPage } from "../../../frontend/gm/entity";
import { thinEntity } from "../../../frontend/gm/parts";
import { SpawnSection } from "../../../frontend/gm/spawn";
import { GM_ROSTER } from "../../../shared/gm-parts";
import type { GmEntity } from "../../../shared/state-view";
import type { GmPageSection, GmSectionView } from "./section";

/** Which of the roster the list shows. */
type Who = "people" | "things" | "all";

const WHO: readonly SegOption<Who>[] = [
  { value: "people", label: "People" },
  { value: "things", label: "Things" },
  { value: "all", label: "Everyone and everything" },
];

/** One opened by the address: its full entry asked for while it shows, Loading… until it lands. */
function Opened(props: GmSectionView & { entity: string }) {
  const { editor, entity: id } = props;
  useEffect(() => editor.need({ entities: [id] }), [id]);
  const entity = editor.gm.entities.find((e) => e.id === id);
  if (entity === undefined) {
    return (
      <Banner tone="warn" icon="alert" title="Not in this chat's world" actions={<Button onClick={() => props.open(null)}>Back to People</Button>}>
        <span>{`Nothing in this chat's world has the id ${id}.`}</span>
      </Banner>
    );
  }
  if (thinEntity(entity)) return <Empty icon="hourglass">{`Reading ${entity.name}…`}</Empty>;
  return <EntityPage key={entity.id} entity={entity} editor={editor} onBack={() => props.open(null)} />;
}

/** Where one is, as a row says it: one who travelled from this reality is away from where they stood (the row's badge names the reality they went to), else held, at a place, or nowhere. */
function whereOf(props: GmSectionView, entity: GmEntity): string {
  if (entity.away !== undefined) return entity.place === null ? "away" : `away from ${nameOf(props.editor.gm, entity.place)}`;
  if (entity.holder !== null) return `held by ${nameOf(props.editor.gm, entity.holder)}`;
  if (entity.place !== null) return `at ${nameOf(props.editor.gm, entity.place)}`;
  return "nowhere";
}

function People(props: GmSectionView) {
  const { editor } = props;
  const [query, setQuery] = useState("");
  const [who, setWho] = useState<Who>("people");
  const [kind, setKind] = useState("");
  if (props.id !== null) return <Opened {...props} entity={props.id} />;
  const label = (id: string): string => editor.gm.kinds.find((k) => k.id === id)?.label ?? id;
  const tier = (id: string): string => editor.gm.tiers.find((t) => t.id === id)?.label ?? id;
  const group = editor.gm.entities.filter((e) => who === "all" || e.person === (who === "people"));
  const kinds = [...new Set(group.map((e) => e.kind))].sort((a, b) => label(a).localeCompare(label(b)));
  const found = findEntities(group, query, kinds.includes(kind) ? kind : "");
  const claimed = claimedThings(editor.gm);
  return (
    <div class="lre-stack" data-lre-gm-people>
      <Disclosure summary="Spawn someone or something">
        <SpawnSection
          editor={editor}
          spawned={(name) => {
            setWho("all");
            setKind("");
            setQuery(name);
          }}
        />
      </Disclosure>
      {claimed.length === 0 ? null : (
        <Section title="Claimed by the player">
          <span class="lre-field-help">What the player said they had, made real for their actions, still in the world. Open one to remove it.</span>
          <List>
            {claimed.map(({ entity, where }) => (
              <ListRow key={entity.id} row={entity.id} id={entity.id} title={entity.name} subtitle={`${label(entity.kind)} · ${where}`} chevron onClick={() => props.open(entity.id)} />
            ))}
          </List>
        </Section>
      )}
      <Section title="Everyone in the world">
        <Seg<Who> label="Show" value={who} options={WHO} onChange={setWho} />
        <SearchField label="Search by name" placeholder="Search by name" value={query} status={`${found.length} found`} onInput={setQuery} />
        <Field label="Kind">
          <select class="lre-input" aria-label="Kind" value={kinds.includes(kind) ? kind : ""} onChange={(event) => setKind(event.currentTarget.value)}>
            <option value="">Every kind</option>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {label(k)}
              </option>
            ))}
          </select>
        </Field>
        {found.length === 0 ? (
          <p class="lre-gm-none">{query.trim() === "" ? "None." : "Nothing by that name."}</p>
        ) : (
          <List>
            {found.map((e) => (
              <ListRow key={e.id} row={e.id} id={e.id} title={e.name} subtitle={`${label(e.kind)} · ${tier(e.tier)} · ${whereOf(props, e)}`} badge={<EntityBadges entity={e} />} chevron onClick={() => props.open(e.id)} />
            ))}
          </List>
        )}
      </Section>
    </div>
  );
}

export const section: GmPageSection = {
  id: "people",
  title: "People",
  order: 10,
  parts: [GM_ROSTER, "kinds", "tiers", "lifeStates", "domains", "classifications", "places", "relationTypes"],
  component: People,
};
