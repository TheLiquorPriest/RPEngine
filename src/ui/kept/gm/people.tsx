// GM → Entities (plan §14, the GM view; DESIGN §7, §8): everyone and everything in the chat's world, secrets and the removed included,
// found by a search and a kind; what the player claimed into being, to find and remove; Create Person or Item; and one opened (the page's address
// names it) on its own page (`EntityPage`): its fields, sheet, place, relations, simulation, life, classes and tags, and Remove or
// Restore, each Save one edit with its Undo.

import { useEffect, useRef, useState } from "preact/hooks";
import { Banner, Button, Disclosure, Field, List, ListRow, SearchField, Section, Seg, type SegOption } from "../../../frontend/components";
import { claimedThings, findEntities, nameOf } from "../../../frontend/gm/editor";
import { EntityBadges, EntityPage } from "../../../frontend/gm/entity";
import { useApp } from "../../../frontend/app";
import { useGmParts } from "../../../frontend/gm/use-gm-parts";
import { Skeleton } from "../../../frontend/skeleton";
import { usePaged, useRead } from "../../reading";
import { SpawnSection } from "../../../frontend/gm/spawn";
import type { GmEntity } from "../../../shared/state-view";
import { withEditorGm } from "../editor";
import type { GmPageSection, GmSectionView } from "./section";

/** Which of the roster the list shows. */
type Who = "people" | "things" | "all";

const WHO: readonly SegOption<Who>[] = [
  { value: "people", label: "People" },
  { value: "things", label: "Things" },
  { value: "all", label: "All" },
];

/** Unkeyed reads are slim. Only an opened entity gets a full entry. */
function useRoster(props: GmSectionView, query: string, kind: string, includeGone: boolean, searchOnly = false) {
  const app = useApp();
  const [q, search] = useState(query.trim());
  useEffect(() => {
    if (query.trim() === q) return;
    const timer = setTimeout(() => search(query.trim()), 200);
    return () => clearTimeout(timer);
  }, [query, q]);
  const paging = useRef(false);
  const page = usePaged(searchOnly && !q ? null : async after => {
    paging.current = after !== undefined;
    const reply = await app.request({ type: "lre.gm.part", chatId: props.chat, part: "entities",
      limit: 50, after, includeGone, q, kind: kind || undefined });
    if (!reply || reply.same || reply.part !== "entities" || !("next" in reply) ||
        (reply.next !== null && typeof reply.next !== "string")) throw Error("Could not load entities.");
    // Keep the visible rows in place when the next slice arrives.
    return { items: findEntities(reply.value, q, ""), next: reply.next };
  }, [props.chat, props.editor.reloadKey, q, kind, includeGone]);
  return { ...page, retry: paging.current ? page.older : page.again, loading: page.loading || query.trim() !== q };
}

function More({ page }: { page: ReturnType<typeof useRoster> }) {
  if (page.loading) return <Skeleton label="Loading entities" />;
  if (page.problem) return <Banner tone="warn" title={page.problem} actions={<Button onClick={page.retry}>Retry</Button>} />;
  return page.more ? <Button onClick={page.older}>Load more</Button> : null;
}

/** The editor's reference pickers can reach entities beyond the list's current page. */
function Opened(props: GmSectionView & { entity: string; loaded: readonly GmEntity[] }) {
  const app = useApp();
  const { editor, entity: id } = props;
  const [query, setQuery] = useState("");
  const choices = useRoster(props, query, "", false, true);
  const detail = useGmParts(app, props.chat, true, ["lifeStates", "domains", "classifications", "relationTypes"], editor.reloadKey, "idle");
  const read = useRead(async () => {
    const reply = await app.request({ type: "lre.gm.part", chatId: props.chat, part: "entities", ids: [id] });
    if (!reply || reply.same || reply.part !== "entities") throw Error("Could not load this entry.");
    return reply.value.find(e => e.id === id) ?? null;
  }, [props.chat, id, editor.reloadKey]);
  const entity = read.value;
  if (!entity) {
    if (read.loading) return <Skeleton label="Loading entry" />;
    return <Banner tone="warn" title={read.problem ?? "This entry is no longer in the world."}
      actions={<Button onClick={() => props.open(null)}>Back to Entities</Button>} />;
  }
  if (!detail.gm) return <Skeleton label="Loading editor choices" />;
  const { lifeStates, domains, classifications, relationTypes } = detail.gm;
  const entries = new Map([...props.loaded, ...choices.items, entity].map(e => [e.id, e]));
  const gm = { ...editor.gm, lifeStates, domains, classifications, relationTypes, entities: Array.from(entries.values()) };
  return (
    <div class="lre-stack">
      <Disclosure summary="Find more people or items for the editor">
        <SearchField label="Search for choices" value={query} onInput={setQuery} />
        {query && !choices.loading && <p class="lre-field-help">{choices.items.length} matches added to the fields below.</p>}
        <More page={choices} />
      </Disclosure>
      <EntityPage entity={entity} editor={withEditorGm(editor, gm)} onBack={() => props.open(null)} />
    </div>
  );
}

/** Where one is, as a row says it: one who travelled from this reality is away from where they stood (the row's badge names the reality they went to), else held, at a place, or nowhere. */
function whereOf(props: GmSectionView, entity: GmEntity): string {
  if (entity.away !== undefined) return entity.place === null ? "away" : `away from ${nameOf(props.editor.gm, entity.place)}`;
  if (entity.holder !== null) return `held by ${nameOf(props.editor.gm, entity.holder)}`;
  if (entity.place !== null) return `at ${nameOf(props.editor.gm, entity.place)}`;
  return "nowhere";
}

function People(props: GmSectionView) {
  const [gone, setGone] = useState(false);
  const [query, setQuery] = useState("");
  const [who, setWho] = useState<Who>("people");
  const [kind, setKind] = useState("");
  const page = useRoster(props, query, kind, gone);
  const listed = new Set(page.items.map(row => row.id));
  const loaded = [...page.items, ...props.editor.gm.entities.filter(e => !listed.has(e.id))];
  const editor = withEditorGm(props.editor, { ...props.editor.gm, entities: loaded });
  const label = (id: string): string => editor.gm.kinds.find((k) => k.id === id)?.label ?? id;
  const tier = (id: string): string => editor.gm.tiers.find((t) => t.id === id)?.label ?? id;
  const found = page.items.filter((e) => who === "all" || e.person === (who === "people"));
  const kinds = editor.gm.kinds.map(k => k.id).sort((a, b) => label(a).localeCompare(label(b)));
  const claimed = claimedThings({ ...editor.gm, entities: [...page.items] });
  return (
    <>
    {props.id !== null && <Opened key={props.id} {...props} entity={props.id} loaded={loaded} />}
    <div class="lre-stack" data-lre-gm-people style={props.id === null ? undefined : { display: "none" }}>
      <Disclosure summary="Create Person or Item">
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
      <Section title="World directory">
        <Seg<Who> label="Show" value={who} options={WHO} onChange={setWho} />
        <SearchField label="Search by name" placeholder="Search by name" value={query} status={page.loading ? undefined : `${found.length} shown`} onInput={setQuery} />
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
        <label class="lre-inline">
          <input type="checkbox" checked={gone} onChange={event => setGone(event.currentTarget.checked)} /> Include removed
        </label>
        {found.length === 0 ? page.loading || page.problem ? null : (
          <p class="lre-gm-none">{page.more ? "No matches on these pages yet." : "No matching entries."}</p>
        ) : (
          <List>
            {found.map((e) => (
              <ListRow key={e.id} row={e.id} id={e.id} title={e.name} subtitle={`${label(e.kind)} · ${tier(e.tier)} · ${whereOf({ ...props, editor }, e)}`} badge={<EntityBadges entity={e} />} chevron onClick={() => props.open(e.id)} />
            ))}
          </List>
        )}
        <More page={page} />
      </Section>
    </div>
    </>
  );
}

export const section: GmPageSection = {
  id: "people",
  title: "Entities",
  order: 10,
  parts: ["kinds", "tiers", "places"],
  component: People,
};
