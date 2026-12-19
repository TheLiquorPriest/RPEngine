// The World page's Browse (plan §14): the world a sort at a time. Tabs by sort (people, places, things, groups,
// records, quests), each a list of rows read a page at a time from the tree at the chosen turn or at the head,
// narrowed by what is here, what is within a place, what one holds, a tier and whether it is gone; a search box
// that asks the world's own search (the one the Author's `world_search` runs) in their place; and a row opens the
// detail of the thing (`detail.tsx`), or its level in the tree. It reads everything, secrets included.

import { Skeleton } from "../../../frontend/skeleton";
import { useRef, useState } from "preact/hooks";
import type { WorldKindRow, WorldSearchReply } from "../../../shared/api";
import { Badge, Banner, Button, Disclosure, Seg, type SegOption } from "../../../frontend/components";
import { useApp } from "../../app";
import { usePaged, useRead } from "../../reading";
import { useUiSetting } from "../../ui-settings";
import { counted } from "../../words";
import { DetailPane, type DetailActions, type DetailTarget } from "./detail";
import { type GoneShown, KIND_OF_FOUND, type KindsFilter, type KindTab, NO_FILTER, readKinds, readSearch, type SearchKind } from "./read";

export const KIND_TABS: readonly SegOption<KindTab>[] = [
  { value: "people", label: "People" },
  { value: "places", label: "Places" },
  { value: "things", label: "Things" },
  { value: "groups", label: "Groups" },
  { value: "records", label: "Records" },
  { value: "quests", label: "Quests" },
];

/** The sorts a search can be held to (it finds no records: they are what is none of the others). */
export const SEARCH_TABS: readonly SegOption<SearchKind | "any">[] = [
  { value: "any", label: "Any sort" },
  { value: "person", label: "People" },
  { value: "place", label: "Places" },
  { value: "thing", label: "Things" },
  { value: "group", label: "Groups" },
  { value: "quest", label: "Quests" },
];

/** What one of a sort is called, and several of them. */
const KIND_WORDS: Readonly<Record<KindTab, readonly [string, string]>> = { people: ["person", "people"], places: ["place", "places"], things: ["thing", "things"], groups: ["group", "groups"], records: ["record", "records"], quests: ["quest", "quests"] };

const GONE_CHOICES: readonly SegOption<GoneShown>[] = [
  { value: "no", label: "Not gone" },
  { value: "only", label: "Only gone" },
  { value: "also", label: "Both" },
];

/** A row of a list, as the thing it stands for. */
export const targetOfRow = (row: WorldKindRow, kind: KindTab): DetailTarget => ({ ref: row.ref, name: row.name, kind, row });

/** A hit of the search, as the thing it stands for. */
export const targetOfHit = (hit: WorldSearchReply["hits"][number]): DetailTarget => ({ ref: hit.ref, name: hit.name, kind: KIND_OF_FOUND[hit.kind], row: null });

/** How many of the filters narrow the list. */
function narrowing(filter: KindsFilter): number {
  return [filter.at.trim() !== "", filter.held.trim() !== "", filter.here, filter.tier.trim() !== "", filter.gone !== "no"].filter((on) => on).length;
}

/** Where a row sits: the level it is in, and the place above that where it is not the same. */
function whereWords(row: Pick<WorldKindRow, "where" | "whereName" | "place" | "placeName">): string {
  const level = row.whereName ?? row.where;
  const place = row.place !== null && row.place !== row.where ? (row.placeName ?? row.place) : null;
  return [level === null ? null : `in ${level}`, place === null ? null : `at ${place}`].filter((w): w is string => w !== null).join(", ");
}

/** One row of a sort: its name, what it is, its tier and whether it is gone, where it sits, and the ways into it. */
function KindRowView(props: { row: WorldKindRow; kind: KindTab; onDetail(target: DetailTarget): void; onTree(ref: string): void }) {
  const { row, kind } = props;
  const where = whereWords(row);
  return (
    <li class="rpe-entry" data-ref={row.ref}>
      <div class="lre-spread">
        <span class="lre-stack">
          <span class="lre-inline rpe-wrap">
            <span class="rpe-strong">{row.name}</span>
            {row.what === null ? null : <Badge>{row.what}</Badge>}
            {row.tier === null ? null : <Badge>{row.tier}</Badge>}
            {row.away !== undefined ? <Badge tone="warn">{`away in ${row.away}`}</Badge> : row.gone ? <Badge tone="warn">gone</Badge> : null}
            {row.open === null ? null : <Badge tone={row.open ? "accent" : "neutral"}>{row.open ? "open" : "closed"}</Badge>}
          </span>
          {row.stage === null && where === "" ? null : <span class="rpe-meta">{[row.stage === null ? null : `stage: ${row.stage}`, where === "" ? null : where].filter((w) => w !== null).join(" · ")}</span>}
        </span>
        <span class="lre-inline rpe-wrap">
          <Button size="sm" onClick={() => props.onDetail(targetOfRow(row, kind))}>
            Details
          </Button>
          {kind === "quests" ? null : (
            <Button size="sm" variant="ghost" onClick={() => props.onTree(row.ref)}>
              In Hierarchy
            </Button>
          )}
        </span>
      </div>
    </li>
  );
}

/** What narrows a sort's list: what is here, within a place, held by one, of a tier, and whether it is gone; what does not apply to a sort is not offered. */
export function Filters(props: { kind: KindTab; filter: KindsFilter; onFilter(next: KindsFilter): void }) {
  const { kind, filter } = props;
  const active = narrowing(filter);
  const text = (label: string, key: "at" | "held" | "tier", hint: string) => (
    <label class="lre-field" data-filter={key}>
      <span class="label">{label}</span>
      <input key={`${key}${filter[key]}`} class="lre-input" defaultValue={filter[key]} placeholder={hint} spellcheck={false} autoComplete="off" onChange={(event) => props.onFilter({ ...filter, [key]: event.currentTarget.value })} />
    </label>
  );
  return (
    <Disclosure summary={active === 0 ? "Filters" : `Filters (${active})`}>
      <div class="lre-stack" data-filters>
        <label class="lre-check" data-filter="here">
          <input type="checkbox" checked={filter.here} onChange={(event) => props.onFilter({ ...filter, here: event.currentTarget.checked })} /> <span>Only what is in the scene's place</span>
        </label>
        {text("Within a level", "at", kind === "quests" ? "a place or person the quest names" : "a place or thing, by its ref or id")}
        {kind === "quests" ? null : text("Held by", "held", "who or what holds it, by ref or id")}
        {kind === "places" || kind === "quests" ? null : text("Tier", "tier", "a tier's id")}
        {kind === "quests" ? null : <Seg label="Gone" value={filter.gone} options={GONE_CHOICES} onChange={(gone) => props.onFilter({ ...filter, gone })} />}
        {active === 0 ? null : (
          <Button size="sm" variant="ghost" onClick={() => props.onFilter(NO_FILTER)}>
            Clear the filters
          </Button>
        )}
      </div>
    </Disclosure>
  );
}

export interface BrowseViewProps {
  kind: KindTab;
  onKind(kind: KindTab): void;
  filter: KindsFilter;
  onFilter(next: KindsFilter): void;
  /** The words typed in the search box, and the words searched (empty: the sort's list is shown). */
  draft: string;
  onDraft(words: string): void;
  words: string;
  onSearch(): void;
  onClear(): void;
  searchKind: SearchKind | "any";
  onSearchKind(kind: SearchKind | "any"): void;
  list: { items: readonly WorldKindRow[]; total: number | null; more: boolean; loading: boolean; problem: string | null; onMore(): void };
  found: { reply: WorldSearchReply | null; loading: boolean; problem: string | null; onAll(): void };
  onDetail(target: DetailTarget): void;
  onTree(ref: string): void;
  /** Where the search does not reach, the reason in words, and no search box: it finds in the scene's reality alone. */
  noSearch?: string;
}

/** Browse as drawn from a page of one sort of the world, or from what a search found. */
export function BrowseView(props: BrowseViewProps) {
  const { list, found, words } = props;
  const label = KIND_TABS.find((tab) => tab.value === props.kind)?.label.toLowerCase() ?? props.kind;
  return (
    <div class="lre-stack" data-view="browse">
      {props.noSearch !== undefined ? (
        <p class="rpe-meta" data-no-search>
          {props.noSearch}
        </p>
      ) : (
        <form
          class="rpe-point"
          data-search
          onSubmit={(event) => {
            event.preventDefault();
            props.onSearch();
          }}
        >
          <label class="lre-field">
            <span class="label">Search the world</span>
            <input class="lre-input" type="search" value={props.draft} placeholder="a name, a word of its description, a fact" spellcheck={false} autoComplete="off" onInput={(event) => props.onDraft(event.currentTarget.value)} />
          </label>
          <button type="submit" class="lre-btn" disabled={props.draft.trim() === ""}>
            Search
          </button>
          {words === "" ? null : (
            <Button variant="ghost" onClick={props.onClear}>
              Clear
            </Button>
          )}
        </form>
      )}
      {words === "" ? (
        <>
          <Seg label="Sort of thing" value={props.kind} options={KIND_TABS} onChange={props.onKind} />
          <Filters kind={props.kind} filter={props.filter} onFilter={props.onFilter} />
          {list.problem === null ? null : (
            <Banner tone="neg" icon="alert" title="The list could not be read">
              <span>{list.problem}</span>
            </Banner>
          )}
          {list.items.length === 0 ? (
            list.loading ? (
              <Skeleton label="Loading results" />
            ) : list.problem === null ? (
              <p class="rpe-meta" data-empty>{narrowing(props.filter) === 0 ? `The world holds no ${label}.` : `None of the ${label} fits the filters.`}</p>
            ) : null
          ) : (
            <>
              <p class="rpe-meta" data-total>{list.total === null ? "" : list.total > list.items.length ? `${list.items.length} of ${counted(list.total, ...KIND_WORDS[props.kind])}` : counted(list.total, ...KIND_WORDS[props.kind])}</p>
              <ul class="rpe-plain lre-stack" data-rows={props.kind}>
                {list.items.map((row) => (
                  <KindRowView key={row.ref} row={row} kind={props.kind} onDetail={props.onDetail} onTree={props.onTree} />
                ))}
              </ul>
            </>
          )}
          {list.more ? (
            <Button busy={list.loading} onClick={list.onMore}>
              More
            </Button>
          ) : null}
        </>
      ) : (
        <>
          <Seg label="Sort of thing searched" value={props.searchKind} options={SEARCH_TABS} onChange={props.onSearchKind} />
          {found.problem === null ? null : (
            <Banner tone="neg" icon="alert" title="The search could not be read">
              <span>{found.problem}</span>
            </Banner>
          )}
          {found.reply === null ? (
            found.loading ? (
              <p class="lre-muted rpe-line">Searching…</p>
            ) : null
          ) : found.reply.hits.length === 0 ? (
            <p class="rpe-meta" data-empty>{`Nothing in the world matches “${found.reply.words}”.`}</p>
          ) : (
            <>
              <p class="rpe-meta" data-total>{`${counted(found.reply.hits.length + found.reply.more, "match", "matches")} for “${found.reply.words}”, best first.`}</p>
              <ul class="rpe-plain lre-stack" data-hits>
                {found.reply.hits.map((hit) => (
                  <li key={hit.ref} class="rpe-entry" data-ref={hit.ref}>
                    <div class="lre-spread">
                      <span class="lre-stack">
                        <span class="lre-inline rpe-wrap">
                          <span class="rpe-strong">{hit.name}</span>
                          <Badge>{hit.kind}</Badge>
                          {hit.what === "" || hit.what === hit.kind ? null : <Badge>{hit.what}</Badge>}
                        </span>
                        <span class="rpe-meta">{[`matched ${hit.matched}`, hit.whereName === null ? (hit.where === null ? null : `in ${hit.where}`) : `in ${hit.whereName}`].filter((w) => w !== null).join(" · ")}</span>
                      </span>
                      <span class="lre-inline rpe-wrap">
                        <Button size="sm" onClick={() => props.onDetail(targetOfHit(hit))}>
                          Details
                        </Button>
                        {hit.kind === "quest" ? null : (
                          <Button size="sm" variant="ghost" onClick={() => props.onTree(hit.ref)}>
                            In Hierarchy
                          </Button>
                        )}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
              {found.reply.more === 0 ? null : (
                <Button busy={found.loading} onClick={found.onAll}>
                  {`Show the ${counted(found.reply.more, "more match", "more matches")}`}
                </Button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Browse of a chat: a sort of its world a page at a time, or a search of it, and the detail of what is opened. `reality` is another the
 * page looks into than the scene's (null: the scene's): its sorts are read there, and the search, which finds in the scene's alone, is not offered.
 */
export function BrowsePane(props: DetailActions & { chat: string; turn: string | null; reality: string | null; detail: DetailTarget | null; onDetail(target: DetailTarget | null): void }) {
  const app = useApp();
  const { chat, turn, reality } = props;
  const perPage = useUiSetting("rowsAtOnce");
  const [kind, setKind] = useState<KindTab>("people");
  const [filter, setFilter] = useState<KindsFilter>(NO_FILTER);
  const [draft, setDraft] = useState("");
  const [typed, setWords] = useState("");
  // A search finds in the scene's reality, so none is made while another is looked into.
  const words = reality === null ? typed : "";
  const [searchKind, setSearchKind] = useState<SearchKind | "any">("any");
  const [limit, setLimit] = useState<number | undefined>(undefined);
  // The count of rows the filters leave comes with each page; it is held beside the rows it counts.
  const total = useRef<number | null>(null);
  const list = usePaged(
    words === ""
      ? (cursor) =>
          readKinds(app.client, chat, kind, filter, turn, perPage, cursor, reality).then((page) => {
            total.current = page.total;
            return { items: page.items, next: page.next };
          })
      : null,
    [chat, kind, filter, turn, perPage, words === "", reality],
  );
  const found = useRead(words === "" ? null : () => readSearch(app.client, chat, words, searchKind === "any" ? undefined : searchKind, limit, turn), [chat, words, searchKind, limit, turn]);
  if (props.detail !== null) {
    const { onLevel, onQuest, onPlace, onCast, onEdit } = props;
    return <DetailPane chat={chat} turn={turn} reality={reality} target={props.detail} onBack={() => props.onDetail(null)} onOpen={props.onDetail} onLevel={onLevel} onQuest={onQuest} onPlace={onPlace} onCast={onCast} onEdit={onEdit} />;
  }
  return (
    <BrowseView
      kind={kind}
      onKind={setKind}
      filter={filter}
      onFilter={setFilter}
      draft={draft}
      onDraft={setDraft}
      words={words}
      onSearch={() => {
        setLimit(undefined);
        setWords(draft.trim());
      }}
      onClear={() => {
        setDraft("");
        setWords("");
        setLimit(undefined);
      }}
      searchKind={searchKind}
      onSearchKind={(next) => {
        setLimit(undefined);
        setSearchKind(next);
      }}
      list={{ items: list.items, total: total.current, more: list.more, loading: list.loading, problem: list.problem, onMore: list.older }}
      found={{ reply: found.value, loading: found.loading, problem: found.problem, onAll: () => setLimit((found.value?.hits.length ?? 0) + (found.value?.more ?? 0)) }}
      onDetail={props.onDetail}
      onTree={props.onLevel}
      {...(reality === null ? {} : { noSearch: "Search finds in the scene's reality: pick it to search. Here, pick a sort of thing to list it." })}
    />
  );
}
