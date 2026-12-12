---
description: How the tools for vehicles are called - vehicles_classes, vehicles_drive, vehicle_refuel and vehicle_service. It says how to call them, not when. Delete this file and an agent that finds one of them by search is given no such guide.
---
vehicles_classes reads and changes nothing: `domain` (road, offroad, marine or air) and `search` words narrow it. Each class comes with its id, its names, its make and model and its price used and new, from cheap to dear; a class of air is listed only in a world that plays air. vehicles_drive takes the `vehicle` and the place `to`, with `driver` (left out, the player's character) and `riders`, each by name or id, and `park` where it is left when that is elsewhere. The vehicle, its driver and its riders arrive together. Only what you give is recorded: `fuel_pct` left, `miles` and `hours` added; `sums` true also records, as filled in, what the world's tables work out for what you left out. It passes no time. vehicle_refuel takes the `vehicle` and its `fuel_pct` after; vehicle_service takes the `vehicle`, the `work` (service or repair), its `status` (ok, needs_service or broken) and `condition` after, and `serviced` true to count the next service from now. Either charges nothing unless you name a `payer`, and then the `cost` you give. A trip or a change the world's rules would refuse (no way there, no fuel, a breakdown) is made all the same, and the answer reports it. Each also takes `source`, and `precision` and `standing` where you know them.

    tool_use {"name": "vehicles_drive", "args": {"vehicle": "Old van", "to": "The Far Road", "driver": "Bram", "riders": ["Odile"], "source": {"from": "prose", "message": "m-12"}}}
    tool_use {"name": "vehicles_classes", "args": {"domain": "road", "search": "van"}}

A vehicle is read with world_query in tiers: with no `tier`, what it is, where it is, who drives it and whether it runs; with `tier` details, its details; with `tier` full, its specifications and its service history. Its tires, its fluids and its service records are fields of its own, set like any field.

    world_query {"at": "Old van", "tier": "details"}
