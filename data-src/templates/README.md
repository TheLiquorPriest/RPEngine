# Starter world templates (neutral format)

These `lre-template/v1` JSON files describe three example settings in detail. The tables below inventory the raw material. Players choose **The Last Sack of Flour**, **The Eighth Place** or **One More Summer** in Studio. Each of those stories has its own opening, cast and rules in [`src/blueprints/starters/`](../../src/blueprints/starters/).

| File | World | Genre | Realism preset | Calendar | Data |
|---|---|---|---|---|---|
| `fantasy-town.json` | **Brindlemere**, a river-ford market town on the eve of harvest | low-magic fantasy | Story | custom: 13 moons of 28 days, seven named weekdays | coins (bits, marks, crowns) |
| `mystery-manor.json` | **Harrowmere Hall**, a storm-bound fenland country house, October 1934 | golden-age whodunit | Grounded | Gregorian, 1934 | pre-decimal pounds, shillings and pence |
| `modern-slice-of-life.json` | **Port Alder**, a Lake Michigan harbor town, September 2026 | slice of life | Simulation | Gregorian, 2026 | Modern US tables, Michigan (`mi`) |

## Check an edit

Run `bun run tables` from the repository root. The command validates both sources in memory. Editing a JSON file here leaves the playable worlds unchanged.

- For each template, keep `schema` equal to `lre-template/v1`, `id` equal to the file name without `.json`, a nonempty `name` and an integer `version`. Give each place, character, item and route a unique ID within its collection. All four collections need entries. The starting place and both ends of every route must exist.
- For a playable starter, edit its manifest. Check the mounted Blueprints and their dependencies, viewpoint character, voice, sovereignty, origins, openings, portals and initial component values. Run `bun test test/blueprints/packs-rules-starters.test.ts` to exercise the playable worlds.

## Contents

| | Fantasy | Mystery | Modern |
|---|---|---|---|
| Places | 13 | 15 | 17 |
| Routes (modes) | 12 (4) | 15 (3) | 14 (4) |
| Grid | town square 14×10, 54 blocked cells, 9 zones | manor ground floor 23×13, 115 blocked, 15 zones | marina 18×11, 24 blocked, 10 zones |
| Characters | POV + 9 NPCs, 3 agents | POV + 10 NPCs, 4 agents | POV + 9 NPCs, 5 agents |
| Schedule blocks / regard entries | 48 / 39 | 56 / 54 | 43 / 38 |
| Items / containers / kits / vehicles | 22 / 4 / 2 / 3 | 22 / 5 / 2 / 2 | 18 / 6 / 1 / 6 |
| Accounts / flows / prices | 7 / 4 / 20 | 7 / 3 / 14 | 21 / 34 / 0 (catalog) |
| Cards / households / money records | 0 / 0 / 1 | 0 / 1 / 1 | 2 / 1 / 10 |
| Organizations / positions / delegations | 2 / 3 / 0 | 0 / 4 / 2 | 0 / 1 / 0 |
| Tracks | 2 quests, 1 secret, 1 puzzle, 3 agendas | 2 quests, 1 secret, 1 puzzle (with `puzzle.answer`), 4 agendas | 2 quests, 1 secret, 1 puzzle, 5 agendas |
| Clues | n/a | 11 (9 progress, 2 red herrings) | n/a |
| Rules / actions | 8 / 8 | 10 / 10 | 10 / 13 |
| Climates | 1 | 1 (also Saltreach) | 2 (Lakeshore County, Chicago) |
| Lore entries | 24 | 21 | 26 |

## Conventions

- **Ids** are lower snake_case and unique across the whole file, whatever the collection. Track stages are unique inside their track and written `track.stage` when referenced from text. Groups (`town_cast`, `household`) are ids too.
- **Plain-language text with links.** Predicates (`when`, `gate`, `fail.when`, rule `when`/`trigger`) and effect text are written in plain language. Wrap every reference in double square brackets: `[[pov_toolbox]]`, `[[flag:ferry_running]]`, `[[s_quiet_bell.rumor]]`. A condition with no entity is just prose. `"always"` means no condition.
- **Time.** `HH:MM` clock times; an `end` of `24:00` means midnight. Date-times are `YYYY-MM-DDTHH:MM`. For the custom fantasy calendar the month is the month's number (Goldmoon is month 8), the day is its day, and every month has 28 days and begins on Hearthday.
- **Money** is integer base units: bits (fantasy), pence (mystery), cents (modern).
- **Secrets.** Secret truth appears in exactly one place, a track stage's `truth`. `leakTerms` (at least two per truth, each occurring in it) name distinctive phrases that must not appear in lore, place or character text, visible items or the blurb. Items and clues that exist only after discovery are marked `hidden: true` in the source.
- **No real people.** Every person, business, bank and town is fictional. Real places appear only as setting: Michigan, Lake Michigan, Chicago, Illinois, London and, in one rail fare, Peterborough.

## Reading a template

| What you want to change | Where to look |
|---|---|
| The first scene | `start.place`, `start.at`, `start.scene` and `start.summary`. Check local time against `calendar` and the cast’s schedules. |
| What someone can reach | `places` give the hierarchy. Trace a `routes` entry from `from` to `to`, including its modes and direction, then check the grid for blocked cells. |
| Who is present | A character’s `home`, weekly `schedule` and dated `trips`. The point of view also has a starting location. |
| What a person carries | Follow an item’s `owner` and `in` separately. Check kit counts and the load and volume of each container. |
| How people earn and spend | Match jobs to employers, accounts to owners and scheduled flows to their endpoints. The modern template uses the [US source tables](../README.md) for occupations, prices, regions, gear and vehicles. |
| What the player knows | Keep public lore and cues separate from track truths and later clues. Read the opening as a newcomer before revealing a secret. |
| What changes over time | Read each rule’s trigger, condition and effects together with the flags, routes, tracks and weather it touches. |

The structural checks cover the IDs and links listed above. Review timing, story logic and spoilers by hand. When carrying an idea into a playable starter, test it in a fresh world so earlier changes on a saved branch do not obscure the opening.
