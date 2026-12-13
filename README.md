# RPE

Single-prompt AI roleplay fails for a structural reason: one model call is asked to be the world, the clock, the rules, every character in the room, and the narrator all at once. Stuff character cards, keyword-triggered lorebook entries, and raw chat history into a single completion window and the failure modes arrive on schedule. Distinct voices flatten into one house style. Secrets leak to characters who were never in the room. Clocks, locations, money, and inventory drift out from under the prose until you either stop tracking them or spend half your session hand-editing prompts to hold the story together.

RPE replaces that single prompt with a persistent world, cast, and narrative engine driven by a coordinated company of specialized agent sessions over an event-sourced, branch-aware SQLite store (`rpe.db`). Story direction, character agency, simulation, and prose run in separate standing sessions that persist across turns, hold only what belongs to them, and answer to an inspectable record of what actually happened.

## How a turn runs

When you send a message, the **Author** wakes first. The Author is a standing session for the chat that reads your intent, picks a workflow depth (`line`, `scene`, `production`, `skip`, or `ruling`, or follows the one you chose beside the composer), and directs four specialized lanes:

| Lane | Agents | What the lane owns |
|---|---|---|
| Story | `co-writer`, `keeper` | Story shape, arcs, lore, told beats, continuity indexing, and cast records |
| Roleplay | `director`, table referees, `character`, `ensemble` | Played scene tables, off-stage life, a standing session for every principal, and group sessions for supporting cast |
| Simulation | `gm`, `co-gm`, `clerk` | Rulings, the clock, realities, staged spots, world bookkeeping, Promises, and building places further |
| Prose | `narrator`, `editor` | Writing the reply in one voice, and reviewing drafts before release |

### Perceptual secrecy and character agency

Every principal character runs in a standing session of its own across turns, and supporting cast share standing `ensemble` sessions. Each session holds only what that person actually witnessed, heard, or remembers. RPE never hands a character an omniscient dump of hidden lore or another character's private thoughts. When a scene plays out at a table, each participant reads their spot through visibility rules and sightlines, reacts from their own memory and motives, and keeps private asides private. Character voices stay distinct because each principal is a separate mind with a separate history.

### Reply-first orchestration and post-reply settling

A turn does not hold your reply hostage to heavy world construction or archival bookkeeping. Before the reply streams out, the company does only the work the prose directly stands on. Staged places and lightweight **Promises** let dialogue, movement, and played tables move immediately without waiting on a full 2D floorplan build-out. Once the reply releases, your chat is free while the `keeper` indexes continuity, the `clerk` settles the world ledger and delivers Promises, the `director` runs off-stage character tables, and character sessions process memory through `take-in` and `dream` passes in the background.

If a turn starts heading the wrong way while agents are still working, live **Steer** controls let you redirect the Author mid-turn, or pass course-correction directions when resuming a stopped turn.

### Branch-exact state

Every world change, story beat, perception, and cast update is recorded against the turn that made it. When you swipe a reply, edit an earlier message, or branch a chat, RPE rolls back or forks both the event-sourced world, story, and cast folds and the standing agent sessions to that exact point. Alternate timelines never contaminate each other.

### File-driven behavior

Zero prompt prose is hardcoded in TypeScript. Every instruction file, workflow, rule, skill, tool description, and agent definition lives in plain markdown and YAML under `guidance/`, with layered overrides globally, per character, and per chat. Because each agent definition splits structured config from prose, changing one model, effort setting, or note never forks the whole agent or blocks future updates. See [How behaviour lives in files](docs/behaviour.md).

## Platform-agnostic architecture

RPE is not a plugin welded to a single chat frontend. The engine, world store, agent company, web UI, and `lumirpengine` CLI and MCP layer sit behind a host-adapter boundary. A host passes messages, prompt parts, and UI hooks across that seam; the world, the cast, and the company live in RPE.

```mermaid
flowchart LR
  subgraph Hosts["Host Adapters"]
    Lumi["Lumiverse (shipped today)"]
    ST["SillyTavern (planned)"]
    FVTT["Foundry VTT (planned)"]
    Native["Native Writing & Sim App (planned)"]
  end

  subgraph RPE["RPE"]
    Company["Agent Company"]
    Store["Event-Sourced World, Cast & Story DB"]
    Surfaces["Build Studio, Drawer & Web UI, CLI / MCP"]
  end

  subgraph Harness["RPH (rp-harness)"]
    Core["Creative Writing AI Harness"]
  end

  Providers["Model Providers"]

  Hosts <--> RPE
  RPE <--> Harness
  Harness <--> Providers
```

Lumiverse ships today; the rest of the host roadmap builds on the same adapter seam:

| Host | Status | Role |
|---|---|---|
| [Lumiverse](https://github.com/prolix-oc/Lumiverse) via [LumiRPEngine](https://github.com/TheLiquorPriest/LumiRPEngine) | Shipped today | Light extension providing prompt slicing, lore secrecy filtering, in-chat HUD and composer controls, and RPE's full UI mounted in Lumiverse's drawer, alongside RPE's standalone web app |
| SillyTavern | Planned | Adapter bringing RPE's world store, agent company, and workspace to SillyTavern |
| Foundry VTT | Planned | Tabletop adapter connecting RPE's world simulation and cast sessions to Foundry scenes and actors |
| Dedicated native writing and world simulation app | Planned | First-party host built natively around RPE and RPH, without compromises inherited from a chat frontend |

## Powered by RPH

Software engineering got purpose-built agent harnesses like Claude Code, engineered around repositories, diffs, and verification loops. Creative writing and roleplay got none of it. Writers and roleplayers were left trying to bend stateless completion boxes or code harnesses into telling stories.

RPE runs on [RPHarness](https://github.com/TheLiquorPriest/RPHarness) (`rp-harness`), built on Pi's agent runtime (`@earendil-works/pi-ai` and its sibling packages) as the first purpose-built AI harness for creative writing, fiction, and multi-agent roleplay. Instead of treating each turn as a disposable text completion, RPH maintains standing multi-turn character and writer sessions with swipe-aware conversation forks in per-chat `rph.sqlite` stores, coordinates lanes through shared multi-agent windows (`outline`, `sandbox`, `told`, `reply`), and handles multi-part prose drafting with in-place editorial passes. Smart context doors and low-cost reader sub-agents inspect oversized lore, history, and world lookups out of the writer's main context so prompt caches stay clean, while declarative rules and per-connection throttling keep long runs disciplined.

RPH powers RPE today. Its broader horizon is straightforward: to be the core harness for writing and roleplay with LLMs.

## What ships today

RPE serves the same workspace inside Lumiverse's **RPE** drawer tab and in its own standalone web app, beside the in-chat HUD, composer controls, and reply markers in Lumiverse ([full page guide](docs/install.md#the-pages)).

| Surface | What it covers |
|---|---|
| **Build** | World builder, revision history, map editor, live linting, model jobs, lore secrecy tools, and starter worlds |
| **Play** | Live scene controls, world map, money, inventory, gear, vehicles, organizations, quests, and journal |
| **Live** | Mobile-safe live turn ledger, on-demand piece and job trace inspection, inline Author steering, and post-reply settling monitor |
| **Turns** | Per-turn history, timings, token and USD spend, past-turn revisions, and **Settle now** |
| **Sessions** | Scene sessions and standing company and cast sessions, held token counts, and **Housekeeping now** |
| **Cast** | Principal sheets, supporting groups, memories, casting, understudy controls, and per-character session management |
| **World, Places, Quests** | Inspectable world tree at any turn, place grids, active Promises, and quest and agenda state |
| **Story, Lore, Prompt** | Chapters, scenes, and beats, chat bootstrap, lore index and story overlays, and preset prompt slicing |
| **Talk** (Assistant) | Direct assistant threads over your worlds and chats, beside **Jobs**, **Agents**, **Rules**, **Files**, **Connections**, **Settings**, **Runtime**, **Storage**, **Migration**, and **Chats** (web app) |

### What is not in this build

The `lumirpengine` command line and MCP server for outside harnesses live in this repository with their full tool specification in [docs/MCP.md](docs/MCP.md), while the live commands that read or change worlds and chats return in a later build. Until then, worlds are authored and edited in **Build** and chats are worked through RPE's pages (including **Talk** / **Assistant**).

### Read-only respect for user lorebooks

RPE never writes to your Lumiverse lorebooks on its own. An entry changes only on your explicit word, when you approve a lore proposal or trigger a Build lore action. Each write verifies that the entry has not changed since it was read, saves its prior text, and appears on the **Lore** page with one-click **Put it back**. An optional RPE-managed projection book stays off until you enable `lore.projection`.

## Quickstart (Lumiverse + RPE)

### What you need

- [Bun](https://bun.sh) 1.4 or later on the machine that runs Lumiverse.
- A Lumiverse instance you can sign in to, and an admin to approve the extension's five permissions.
- A model connection: an account and key with a provider (DeepSeek, OpenAI, Anthropic, OpenRouter, and others), a provider sign-in, or a local provider that needs no key.
- For a background service that starts on its own: Linux with systemd. Anywhere else (macOS, Windows, or a container), run RPE in the foreground or under your system's service manager ([how](docs/install.md#keep-it-running-on-macos-windows-and-in-a-container)).

### From nothing to a first reply

In these steps, `rpe` stands for `bun <the folder of this repository>/dist/rpe.js`. Lumiverse keeps an installed extension's copy in `<Lumiverse's data folder>/extensions/lumi_rp_engine/repo`, so use that copy once the extension is installed.

1. **Install the extension.** In Lumiverse, open **Extensions**, tap **Add Extension**, choose **Install from Source**, enter `https://github.com/TheLiquorPriest/LumiRPEngine` and the branch `alpha`, and install it. An admin approves its five permissions ([why each one](docs/install.md#the-extension-and-its-five-permissions)). Switch it on.
2. **Start RPE and sign it in to Lumiverse.** On the machine that runs Lumiverse:

   ```sh
   bun <Lumiverse's data folder>/extensions/lumi_rp_engine/repo/dist/rpe.js up --url <Lumiverse's address> --user <your Lumiverse username> --systemd
   ```

   It asks for your Lumiverse password once and never keeps it. It creates a connection called "RPE" in Lumiverse, starts RPE as a user service, and prints a numbered list of what remains. Without `--systemd`, it starts RPE in the foreground until you press Ctrl-C; leave it running and use another terminal for the next step. To start it again later, run `rpe serve` or `rpe up`.
3. **Add a model connection to RPE.** For example:

   ```sh
   rpe connection add --name deepseek --provider deepseek --model deepseek-v4-flash
   ```

   It asks for the provider's key without showing it. You can also add connections on the **Connections** page inside Lumiverse's drawer or in RPE's web app.
4. **Switch a chat to RPE.** In Lumiverse, open a chat, choose the "RPE" connection, and write a message. RPE plays the turn, and the **Live** page shows what the agents are doing as they work.

`rpe status` reports whether RPE answers, which builds are running, and which keys are set. If a reply fails, see [Troubleshooting](docs/troubleshooting.md).

### Already using the previous build?

Do not install over it. Read [Moving from the previous build](docs/migration.md) first. Rehearse the move, run it for real, and only then switch the extension over with Lumiverse's branch switch. Your chats and their connection keep working. Going back to the previous build from GitHub is no longer possible because its branch, `before-standalone`, was removed.

## Documentation

- [Install and run](docs/install.md): the service, the extension, RPE's connection in Lumiverse, the pages, the web app and its key, updating, and every `rpe` command.
- [Moving from the previous build](docs/migration.md): the rehearsal, the real run, the switch, and the report.
- [How behaviour lives in files](docs/behaviour.md): instruction files, workflows, rules, skills, agent folders, and layered overrides.
- [Worlds in RPE](docs/world.md): what a world is, Build, attaching one to a chat, the packs, formulas, and recipes.
- [CLI and MCP server](docs/MCP.md): the `lumirpengine` command line and MCP tool specification for outside harnesses.
- [Settings](docs/settings.md): every setting, its default, and what it does.
- [Security](docs/security.md): keys, tokens, and what RPE never does by itself.
- [Troubleshooting](docs/troubleshooting.md): what a failed reply's reason means and what to do.
- [The engine's operations](docs/operations.md): every tool the agents call on the world, story, and cast.
- [Changelog](CHANGELOG.md): what each build added, changed, and fixed, and what to know before you update.

## Building and testing

Lumiverse installs RPE from `https://github.com/TheLiquorPriest/LumiRPEngine`, which holds the prebuilt files (`dist/`), so installing the extension or running `dist/rpe.js` there needs no local build. The source repository is `https://github.com/TheLiquorPriest/RPEngine`.

From a clone of the source repository:

```sh
bun install
bun run build
```

`bun run build` compiles everything into `dist/`. `bun run test` runs the test suite, and `bun run typecheck` checks types. `scripts/release.sh` cuts a build in a clean checkout, verifies reproducibility and privacy checks, and writes the built files to the install repository on its channel branch.

## Credits

Parts of the engine are adapted from [Warp](https://github.com/japolino/warp) by japolino, used with the author's permission for this non-commercial project. File-by-file details are in [NOTICE](NOTICE).

The agents run on [RPHarness](https://github.com/TheLiquorPriest/RPHarness) (`rp-harness`), built on Pi's agent runtime.

## License

Copyright (c) 2026 TheLiquorPriest. All rights reserved.

You may download, install, and run unmodified copies of RPE free of charge for personal, non-commercial use. You may configure settings, build worlds, layer local overrides on your own installation, and retain full ownership of your own stories, worlds, characters, and data. Commercial use, hosted or monetized deployments, redistribution, and unauthorized derivative projects or extractions of RPE's architecture and shipped guidance are not permitted without prior written permission from the author.

See [LICENSE](LICENSE) for full terms. Third-party components and adapted works remain governed by their own licenses as documented in [NOTICE](NOTICE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
