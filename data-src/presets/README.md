# Genre starter presets

A preset selects systems and reading preferences for a new world. It leaves the people, places, events, currency and calendar to the world you create.

| Preset | First workspace | What it keeps in view |
| --- | --- | --- |
| [Contemporary drama](contemporary_drama.json) | Messages and broadcasts | Calls, relationships, banking and home life |
| [Fantasy intrigue](fantasy_intrigue.json) | Organizations, governance and people | Alliances, oaths, travel and craft |
| [Science fiction frontier](scifi_frontier.json) | Fleet and transit | Travel, crew, supplies and transmissions |
| [Noir mystery](noir_mystery.json) | Caseboard, vows and calendar | Firsthand clues, competing accounts and favors |
| [Pure literary](pure_literary.json) | Caseboard, vows and calendar | Promises, dates and customs |

## Reading a preset

- `presetId` matches the filename without its extension. The chooser uses `title`, `tagline` and `description`.
- `surfaceVoice` selects the reading style. `defaultPacingPosture` starts at `adaptive`. `defaultGranularity` sets the starting level of detail for the selected systems.
- `blueprintIds` names the packs in the [first-party catalog](../../src/blueprints/packs/index.ts). Keep providers before their extensions. Banking depends on the core economy.
- `eraVocabularySkins` maps concepts to display words. A house and a crew can use different terms while keeping the same underlying records.
- `enabledArtifactArchetypes` lists formats that can appear in prose. A letter can appear even in a story with no inbox. Seeing a format here grants nobody knowledge of its contents.
- `recommendedStarterWorkspaceOrder` lists each selected workspace once. Several packs can contribute to a single workspace.

These files describe choices for a new world. Applying them to existing characters, personal settings or saved records is outside their scope.
