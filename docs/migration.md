# Upgrading, backing up and moving a story

Choose the operation by what you need to keep.

| Goal | Use |
|---|---|
| Continue playing after an update | Start the new build with the existing data folder and database. |
| Recover the installation | A private `.rpe-backup` archive |
| Move a playable world | A portable `.rpe-world` archive |
| Read a chapter outside Studio | A Chronicle export in Markdown, EPUB or JSON |
| Build from an existing book or chat | [Workshop → Drafting & Intake](world.md#bring-in-a-story) |

## Upgrade an existing installation

Before updating, finish active work and make a backup with the current installation. Note the data folder and any dedicated PostgreSQL connection. Keep the originals and backup available through verification. Leave the Lumiverse extension installed if you use the Companion.

Start RPE with the same data folder and database settings. The first eligible startup looks for earlier story data and copies it into the `rpe_v5` schema on PostgreSQL 17. It reads the old sources in place, verifies the result and switches over after the checks succeed. A completed migration or an existing world in the new schema prevents another automatic import on ordinary startup.

If startup reports a migration problem, keep the originals intact. Note the failed check, fix its cause and start again with the same settings. Avoid creating an empty substitute world while investigating. `rpe migrate --data ./story-data` shows the recorded migration history. Startup performs the migration.

## Verify the result

1. Open **System → Upgrade**. Expand **Table verification** to compare the original and copied counts. Look for **All tables verified** and **$0.00 drift verified**.
2. If a count or balance differs, use **Download Checksum Report** and keep it privately with the backup. Investigate before continuing play.
3. Open the **World & Story Library** and check a familiar branch, a recent passage and an earlier scene. Review a character’s possessions and balance where applicable.
4. If attached books are available, select only the ones you want and check the destination before choosing **Import World Books into Living Wiki**. The originals stay in place. Check secret blocks under the intended reader’s view.
5. If Studio offers **Crystallize Legacy Minds**, use it when you are ready to organize the memories carried over for the cast.

## Back up the installation

Use **System → Database & Backups** or run the following against the right data folder.

```sh
rpe status --data ./story-data
rpe backup --data ./story-data --out ./before-update.rpe-backup
```

The archive includes database records, harness history, referenced media and file overrides. Treat it as private. Preserve the machine’s access settings and provider credentials separately. A restore replaces data. Before restoring, confirm the destination and keep a separate backup of its current state. Use `rpe restore ./before-update.rpe-backup --data ./story-data` only for that recovery. Use the running server for an external database.

## Move one world

In an authenticated [story CLI](MCP.md#use-the-story-cli), list the worlds and replace `WORLD_ID` with the chosen ID.

```sh
lumirpengine world list --json
lumirpengine world export WORLD_ID --out ./crossing.rpe-world
```

The portable archive carries selected world records. It leaves out private minds, credentials, raw inputs and session history. Its story material can still contain spoilers. Review what you intend to share.

Point the CLI at the destination, run `lumirpengine world import ./crossing.rpe-world` and check the new world in the Library. Keep an installation backup for recovery of private history.

## Save a reading copy

Use **Export Chapter or Branch** from a turn, or specify the branch and range directly.

```sh
lumirpengine chronicle export --world WORLD_ID --branch main --from 1 --to 12 --format epub --out ./chapter.epub
```

Open the result and check the first and last turns before giving it to another reader.
