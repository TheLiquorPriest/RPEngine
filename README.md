# RPEngine

RPE is a standalone roleplaying studio. Pick a character, write what they do and see how the world responds. You can play alone, run a table with other people or direct the cast of a book. Each story keeps its own history, so you can explore a different choice without losing the first telling.

## Start a story

1. [Install and start RPE](docs/install.md). Open [Studio](http://127.0.0.1:7891/ui/) on the server machine and sign in with your owner key.
2. Open **System → Connections** to add a provider. Choose the models for the roles in **Agents & Profiles**.
3. Choose **Play a Story** and a starter. Try **The Eighth Place** for a mystery, **The Last Sack of Flour** for a fantasy or **One More Summer** for a borrowed boat and a long weekend.
4. Write your character’s first move in **Play**. Open **Wiki** when you need to look something up. Your world is in the **World & Story Library** when you return.

Already have a story? Read the [upgrade guide](docs/migration.md) before starting on an existing data folder. To bring in a book, character sheet or chat, choose **Import Existing Story or World** and review the material in the Workshop.

## What happens at the table

A door can keep a conversation private while still letting someone in the hall hear a raised voice. RPE tracks where characters stand, what each can perceive and which memories belong to them. The story can keep a fact that your character has yet to discover.

**Play** keeps the prose and your character’s point of view together. **Stage** lets a host follow the cast and inspect what happened. **Workshop** is where you build places, try rules and rehearse changes. A branch shares the earlier history of its parent and keeps later changes separate. See [how a turn works](docs/DESIGN.md).

Studio runs in a browser. If you also use Lumiverse, its thin **356 px Story Companion** shows the scene, live activity and Assistant. **Open Full Studio** takes you back to the story. [Pair the Companion](docs/install.md#pair-the-lumiverse-companion).

## Guides

| I want to… | Start here |
|---|---|
| Play, host or revise a scene | [User guide](docs/USER-GUIDE.md) |
| Make a world or test a rule | [Worlds](docs/world.md) · [Recipes](docs/RECIPES.md) |
| Adjust how a role behaves | [Guidance](docs/behaviour.md) · [Macros](docs/EXPRESSIONS.md) |
| Connect an outside client | [MCP and command line](docs/MCP.md) · [Agent guide](docs/AGENT-GUIDE.md) |
| Manage access or resolve a problem | [Access and privacy](docs/security.md) · [Troubleshooting](docs/troubleshooting.md) |
| Find a particular control or interface | [Settings](docs/settings.md) · [API](docs/api.md) · [Operations](docs/operations.md) · [Blueprint reference](docs/REFERENCE.md) |

## Running from source

Use Bun 1.4.5 or later and Node.js 22.23.0 or later. From the repository root, run

```sh
bun install --frozen-lockfile
bun run build
bun dist/rpe.js serve --data ./story-data
```

RPE starts PostgreSQL 17 locally by default. It keeps its story tables in the `rpe_v5` schema. Keep your data folder private and outside the distribution. The [installation guide](docs/install.md) covers the owner key, a dedicated database and backups.

The build includes two command lines. `rpe` runs and manages the server. `lumirpengine` works with stories, tests Blueprints and bridges a client to `/mcp`. The [install repository](https://github.com/TheLiquorPriest/LumiRPEngine) carries the built files.

For a source change, run `bun run typecheck` and the tests for the area you changed. `bun run tables` checks the data sources and playable starters. `bun run test` runs the full suite in separate processes using a shared test cluster and isolated databases.


## Credits

Parts of the engine are adapted from [Warp](https://github.com/japolino/warp) by japolino, used with the author's permission for this non-commercial project. File-by-file details are in [NOTICE](NOTICE).

The agents run on [RPHarness](https://github.com/TheLiquorPriest/RPHarness) (`rp-harness`), built on Pi's agent runtime.

## License

Copyright (c) 2026 TheLiquorPriest. All rights reserved.

You may download, install, and run unmodified copies of RPE free of charge for personal, non-commercial use. You may configure settings, build worlds, layer local overrides on your own installation, and retain full ownership of your own stories, worlds, characters, and data. Commercial use, hosted or monetized deployments, redistribution, and unauthorized derivative projects or extractions of RPE's architecture and shipped guidance are not permitted without prior written permission from the author.

See [LICENSE](LICENSE) for full terms. Third-party components and adapted works remain governed by their own licenses as documented in [NOTICE](NOTICE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
