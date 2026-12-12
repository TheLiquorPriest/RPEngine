---
name: places-and-maps
description: Every moment's place is in the world, with its way, its grid and everyone and everything on it. Building a moment's place whole in one call, promising what the moment does not stand on and delivering it; a place on a way, and a vehicle's inside; how the grid counts; a room grid over a map too coarse for one; moves and changes recorded; distance, reach and sight measured instead of guessed.
brief: >-
  Wherever a moment happens is a place the world holds, with its way, its grid and everyone and
  everything on it, and the Author, the people and the telling act on that picture: keep it whole and
  true. Build a moment's place in one call with `stage` where the moment stands on it: look first
  (`near`), make it from what the lore says, and promise what the moment does not stand on. Every
  Promise is delivered in full after the reply, and sooner by whoever stands on the thing first.
  Record each move. Measure distance, reach and sight with `map_measure` instead of guessing. The
  whole skill is for staging a place, promising or delivering one, laying a grid, or recording a
  change: it gives what each call takes, a place on a way, a vehicle's inside, how the grid counts, a
  room grid over a map too coarse for it, and which tool records which change.
---
# Places and the map

Everything the story tells of happens somewhere, and that somewhere is in the world: the place, inside the right place; a way to it; its room as a grid, with its ways in and its fixtures; and everyone and everything there on a square or in a zone. The Author, the people and the telling act on that picture. Where it is missing or wrong, they are wrong.

## A moment's place, built whole

`stage`, an operation of `world_apply`, builds a moment's place in one call. Give it:

- what it is for: `beat`, or `table`;
- where it lies: `in` a place; or `way`, a way by its name, and `along`, how far along it; or `vehicle`, for a vehicle's inside;
- its `name` and its `kind`;
- its `size`: a width and a height in squares, or small, medium or large;
- its `ways` in and out, each to which place, with its minutes where the world's tables do not give them;
- its `features`: each fixture, with where it stands;
- who and what is `present`, each with where: a `square`, `beside` someone, a `zone`, or `on` a thing;
- its `sources`: what of the lore and the story it is made from.

It uses the place where one of that name and kind already stands there, and otherwise makes it. It lays the grid, with its ways in and its fixtures. It joins the place by a way where none joins it, and puts it on the world's map where the place it lies in is drawn on one. It puts on the grid those you gave as present. Whatever of a whole place you did not give it, it does not make up: it marks that promised. It never refuses for want of detail.

1. **Look first.** Where nothing you were handed carries the lore's word for the place, ask with `near` before you build: the same call with `near` makes nothing, and answers what stands near and what the lore and the story say that bears on it.
2. **Make it from that.** Where the lore describes the place, follow the description, and name its entries in `sources`. Where it does not, the lore still says what this country is and what such a place would be here and now: make it from that, so that it could only belong to this world. People stand where their business is; things lie where they are used. Twelve by eight squares is a large room.
3. **A person is in one place.** Give `present` only for a moment at the hour the clock stands at. The people of a later table are put on its grid by its referee, at that table's own hour.
4. **What you made up is marked improvised,** with what it was made from, as the improvising rule says. The player sees it, and can drag anything to where it belongs.

## What a moment does not stand on: a Promise

A stop that is told in a line, the rooms beyond the one played in, a person named in passing: promise it (`world_apply`, operation `promise`), with its name, its kind, where it lies, and what is settled of it: what the outline and the play said of it, and what of the lore it is to be made from. A Promise stands in the place of the thing. Every read finds the thing by its name, with what is settled of it and what is owed.

A Promise is kept. The Clerk delivers each in full after the reply. Whoever stands on a promised thing first delivers it then: nobody is seated in a room that is only promised, and nothing is measured in one. `deliver` takes what `stage` takes for a place, and for a person or a thing its fields and where it is. It builds the thing from what is settled and what you give, and takes the mark away. Build nothing against what is settled. `promises` lists what is outstanding.

## A place on a way, and a vehicle's inside

A place the story makes along a way (a diner on a road, a camp by a river) is made on that way: `way` with the way's name, and `along` with how far along it, as a share of its length or a distance from one end. It lies in the region the way crosses and is joined to the way, so that travel passes it. A vehicle moved to such a spot stands on the road at that point; its arrival stays due as its journey has it, and a second call moves it along.

A vehicle's inside is a place like any other: `stage` with `vehicle` lays its grid, and the map's tools take a vehicle as they take a place.

## The grid

- Squares. A read of a place prints its grid's scale: how wide a square is and how much time one step on it takes. A grid laid in play takes the scale the settings give; a map the player built keeps the cell size it was drawn with.
- A position is a square, written (column, row), counted from the top left.
- A diagonal move is counted as the grid is set to count it; `map_measure` does the counting. No cutting across the corner of a wall.
- Something larger than one square has a footprint. Something on a table is *on* the table and shares its square.
- A grid counts time in its own step. A room grid counts in rounds of a few seconds, so a fight does not run the clock forward.

## When the place's only map is coarser than a room

A map the player built may count a whole block or a stretch of road as one square. Nobody can be placed in a room on it. Do not put people a block apart.

1. Stage the room (`stage`, `in` the place), or lay a room grid alone with `map_lay`, over the place's square on the larger map (`over` and `square`): that square then opens onto the room grid.
2. Put everyone on the room grid.
3. Keep the larger map for travel between places. A place the story makes that travel needs on it is put on that map with `world_map_place` and joined to its neighbors with `world_map_link`, by how long each way of traveling takes; `places_route` reads the way between two places. Find all three with `tool_search`.

## A place the story makes

A place alone, with no room to play in yet (a district, a building, a region), is made with `world_apply` and a `place` operation. `spawn` makes people and things, never places. Give its `name` and its `kind`, and `at` for the place it is inside. Asked with `near`, the call makes nothing and answers what stands near; without it, the place is made and the answer carries the same list. What it was not given of a whole place, it marks promised.

- `kind: "place"` is a place of this world's own, inside another or in none. `room`, `spot` and `venue` are made in play inside a place, so they need `at`.
- Where lore describes it, name the entries it comes from in `sources`, each with the aspect of the place it defines (its layout, its history), and give its words as `base`. Lore stays the authority for what it defines: the base is marked older than an entry that changed after it was drawn.
- A place of that name already inside the same place is told of in the answer, not taken for the new one.
- `place_label` renames a place or gives it other names. `place_remove` takes one out once nobody and nothing is in it and no place is inside it. `world_path` lays a way between two places with its minutes and distance by each way of travel (walk, road, offroad, water, air); a way a map draws is changed on the map. Find all three with `tool_search`.
- A grid laid for a place belongs to this chat until the world takes it in: `world_keep` (found with `tool_search`) copies it into the world's draft, which the player commits in Build. A grid laid in error is taken out again with `map_lay`'s `remove`.

## What the story changes at a place

Record it as a `fact` about the place with a `part`: `since` for what the story changed there (a wall broken, a fire lit), `feature` for what the place has, `access` for who may enter and how it stands. Name the beat that caused it in `beat`. `world_query` at the place shows the newest few of each part, with the query that reads the rest whole (`part`).

## How a change is recorded

- A move: `world_apply` with a `move` operation. Give the square, or "next to" someone, or a zone. The engine's own moves are the actions `go` (`to`, and `with` for those who go along) and `step` (`x`, `y`, a square of the grid the doer stands on), carried out with the operation `act`; `who` is the one who goes. A player's press on Go to or Walk here names one. The answer gives the minutes the way takes, and passing them is yours (`act` passes no time). A requirement that does not hold is told in the answer, and the action is carried out all the same (`SIMULATION.md`). `world_query` at `ruleset` lists every action the world has.
- Something put down, picked up, opened, closed or locked: `world_apply` with `place`, or `map_door`.
- The place itself changing (a wall broken, a door barred): `map_edit`. A fixture that starts to move (a table overturned) is no longer drawn: `map_edit`'s `things` makes it a thing with a square of its own in the same call, so that it is placed, moved and measured like any other thing.

## Measure, do not guess

Use `map_measure` for distance, for the path and how long it takes, for whether one square can see another, for cover, and for who is inside an area. Cover and areas follow the world's ruleset, which says how an area is counted and how much cover is half, three-quarters or total; `map_measure` gives the degree and what gives it. A closed door blocks the way and the view. Give the Author the numbers.

## What a tool tells you

A tool applies what you give it and reports what does not add up: a square inside a wall, no way through. `SIMULATION.md` says what to do with a report.
