---
name: vehicles
description: Cars, carts, boats and anything else people ride in. How to record who is aboard and who drives, where it is left, what a journey takes, and a vehicle bought, damaged or taken. Load it when someone boards, drives, parks or acquires one.
---
# Keeping the vehicles

A vehicle is a thing like any other, with the same four facts (where it is, who has it, whose it is, who may use it), and two more: who is aboard, and who is driving.

## Boarding and leaving

- Someone gets in: `world_apply` with `store`, the person into the vehicle. Say who takes the driver's place.
- Someone gets out: `place`, the person at the place where the vehicle stands.
- What is loaded aboard is stored in it like anything put in a container, and travels with it.

A vehicle that moves takes everyone and everything aboard with it. Move the vehicle, not each passenger.

## A journey

1. Find the way and how long it takes: the world's places are joined by paths, each with its travel mode and time. Search for the route tool with `tool_search` ("route").
2. Drive it. The action `drive` (`vehicle`, `to`; `who` is the driver), carried out with the `world_apply` operation `act`, is the journey as the engine plays it: the vehicle arrives with everyone aboard, and the answer gives the minutes the way takes. `vehicles_drive` (found with `tool_search`) records the same journey when you name the driver and the riders yourself or know the fuel left, the miles and the hours. Either way, do not also `move` the vehicle or anyone aboard.
3. The time the journey took is passed by the GM with the clock, or counted by a referee in its table's own time (the skill `time` says what to do with what that brings due). Neither the action nor the tool passes it.
4. If the journey was the scene (a chase, a breakdown, a talk on the road), the vehicle's inside is the room it is played in: stage it (`stage`, with `vehicle`), with people in their seats. Where the vehicle stops along the way, it stands at a spot on that way (the skill `places-and-maps`).

## Reading one

A read of a vehicle answers in tiers (`tier`): first what it is, where it is, who drives it and whether it runs; then its details; then its full specifications and its service history. Ask for the tier the moment needs. Its tires, its fluids and its service records are fields of their own, so that what was done to it and when is kept and not retold.

## Where it is left

A parked car is at a place, and stays there. When the story comes back to it, look where it was left before you write anyone walking to it. A vehicle has a home like any thing: where it is kept when not in use.

## Whose it is, and who may drive it

Lending the keys is permission to use, not a change of owner. Taking it without leave changes who has it and nothing else. Record what the story did, with `give`, said as lent, taken or sold.

## Getting one

A vehicle is bought like anything costly: one `pay` operation that names it as the goods, so that the money and the vehicle change hands together. A vehicle nothing recorded goes by is `spawn`ed first, earlier in the same call, saying where it comes from. The world lists its classes of vehicle and what each costs (`vehicles_classes`, found with `tool_search`); look before you name a price. Its make, color and plate are part of what it is: give them when it is made, from the story where the story said.

## Harm

Damage, wear, repair and fuel are the vehicle's condition. Change it with the condition tools (find them with `tool_search`), and say what did it. Refuelling, a repair and a service are actions of the engine's too (`refuel`, `repair_vehicle`, `service_vehicle`, each with the `vehicle`), carried out with `act`; each answer gives its own minutes, which you pass with `pass_time`. `world_query` at `ruleset` lists every action the world has. A requirement that does not hold (the vehicle is not here) is told in the answer, and the action is carried out all the same (`SIMULATION.md`).

## What a tool tells you

A tool applies what you give it and reports what does not add up: a driver who is not aboard, a vehicle in two places, a journey with no way between its ends. `SIMULATION.md` says what to do with a report.
