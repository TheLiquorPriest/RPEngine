# How RPE keeps a story

Suppose a letter is passed across a table. One person reads it. Someone by the door notices the seal. Another person remembers only the silence that followed. The same event has a place in the world, a telling in the Chronicle and a different meaning for each witness. RPE keeps those records apart so that later scenes can draw on the right one.

## The world and its branches

A **world** gives a story its places, people, openings and rules. An opening can start a branch with a particular scene and point of view. Within a branch, changes advance a numbered position in history. The current position is the branch’s head.

A new branch inherits its parent’s state at the chosen point. Later edits on one path stay on that path. This is copy-on-write. Opening a branch can share the history that led to the fork without copying every earlier record. If the letter is burned on one path, it can remain legible on another.

The **Chronicle** holds turns, their takes and the beats within a take. A receipt records the effect of a world change. Looking at the prose answers what the reader saw. Looking at the receipt can answer who received the letter and what changed hands.

## What happens during a turn

1. **Play** submits the player’s action, speech, inner thought, direction and out-of-character material as distinct channels. The request identifies the branch and expected head. A stale request needs a fresh look at the current story.
2. The engine checks the scene, relevant lore and what participants can perceive. Positions, walls, openings and conditions can affect what reaches each person. Hearing a conversation does not establish that every word was clear.
3. RPE uses [RPHarness](https://github.com/TheLiquorPriest/RPHarness) for model connections, sessions and the roles working on the scene. Roles have their own guidance, tools and view of the story. The player keeps control over the choices reserved to their character.
4. The reply can reach the reader in parts. The later work of reconciling events, updating memories and indexing material can continue after the prose is visible. **Live** and **Stage** help the owner follow that work.
5. A revision or a new take can change what comes next. **Another Telling** keeps settled outcomes. **Replay Afresh** allows a new outcome. Starting a branch preserves the other course of events for comparison.

## Who can know a fact?

The world can hold the letter’s contents. Its reader can remember them. A witness might infer that the seal came from an official and turn out to be wrong. Someone arriving later may learn the story secondhand.

**Stage → Epistemics** is where the host can investigate who witnessed a beat. **Wiki** gives readers articles and links under a chosen perspective. **Macro Lab** lets an author preview names, facts and secret passages for different readers. A player invitation ties actual access to the granted seat and branch. Before sharing a screen, check whose view is open.

## Rules, guidance and review

A **Blueprint** defines structured parts of the world. It can declare fields, actions, event hooks and panels. The current branch determines which Blueprints are active. An author can run a simulation, examine how an amendment would affect existing records and inspect the receipt after applying it. A guest rule that exceeds its execution budget can have its changes rolled back. Read the fault before deciding how to amend the rule.

[Guidance](behaviour.md) gives each role its directions. Shipped files form the base. The owner can put an override at the user, world or branch level. A [macro](EXPRESSIONS.md) resolves a value for the intended reader. [Workshop](world.md) keeps proposed imports and changes available for review before they become part of the story.

## Where the work happens

| Surface | Responsibility |
|---|---|
| Standalone Studio | The Library, Play, Stage, Wiki, Workshop, Assistant and System |
| Lumiverse Story Companion | A 356 px view of the paired scene, live activity and Assistant, with a link back to Studio |
| `rpe` | Starts the server and manages installation, storage, keys and permissions |
| `lumirpengine` | Reads and changes stories, exports material, runs scenarios and bridges standard input and output to MCP |
| `/api/v1` and `/mcp` | The application HTTP API and the scoped external client endpoint |

Studio connects to the server for both requests and live updates. The supervisor routes work to persistent actors and workers for bounded operations. The database holds the durable story. Closing the browser leaves that history on the server.

## What to keep

PostgreSQL 17 holds the `rpe_v5` schema and the harness’s own records. The data folder also holds local files, media and access settings. Keep both in mind when moving a server. A portable world is useful for sharing selected material. A Chronicle export is for reading. Keep a private installation backup for recovery.

See [installation](install.md), [backups and upgrade checks](migration.md), [access and privacy](security.md) and the [API reference](api.md).
