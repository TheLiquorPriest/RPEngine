# Troubleshooting Studio

Start on the machine running RPE. Replace `./story-data` with the same folder you used to start the server.

```sh
bun dist/rpe.js status --data ./story-data --json
bun dist/rpe.js check --data ./story-data --json
```

Read the first error before changing anything. Keep the data folder and original database intact.

## Studio won’t open

- Open [the local Studio page](http://127.0.0.1:7891/ui/) on the server machine. If you changed the port, change the address too. On another device, `127.0.0.1` points back to that device.
- If you started `rpe serve` in a terminal, check that it is still running. For a managed instance, check `rpe status` before using `rpe up`. Two servers should never share the same data folder.
- If the server answers and the page is missing, check for `dist/ui/index.html` and the other shipped files. Replace the distribution as a unit. In a source checkout, run `bun run build`.

## I can’t sign in or my world is missing

Check the address, data folder and PostgreSQL connection used at startup. A different folder can have its own key and a new Library. Owners can obtain the key privately with `rpe key --data ./story-data`. Players should follow their current invitation and check the seat.

In the **World & Story Library**, expand the existing world and look for the branch you last played. Starting another opening creates another path. If you just upgraded, check **System → Upgrade** and the [verification steps](migration.md#verify-the-result).

## PostgreSQL didn’t start

Check free disk space and whether the server account can read and write the data folder. The local setup needs PostgreSQL 17 binaries. Allow the initial installation to finish. If you supply a database URL, check that the service uses the intended database and can create tables there. Keep the URL private.

If the report mentions pgvector, check the extension’s availability and version with the database owner. The vector index supports semantic matching. Check article visibility and exact keyword matches separately. For a migration error, keep the original data, review the first failed check and follow [the upgrade guide](migration.md).

## A reply stops or never begins

1. Check **System → Connections** and the provider’s sign-in. `rpe connection list --data ./story-data` shows configured connections. `rpe connection test CONNECTION_ID --data ./story-data` tests the one you select.
2. Check that the relevant roles have a model under **Agents & Profiles**. Look in **Jobs** for work still in progress. In **Stage → Campfire**, check for a pause or an objection waiting for a decision.
3. If your browser reconnected, reopen the same branch and check the last turn before sending again. A reply may already be there while memories or Wiki entries are still being processed.
4. If a Blueprint reports a fault, inspect the named rule and its receipt. Rehearse a correction in the [sandbox](RECIPES.md#change-a-rule-without-guessing-at-the-result) before applying it.

## The Companion is offline or shows the wrong scene

Open Studio first. The Lumiverse extension uses the local server at port 7891. Check that Lumiverse and RPE are on the same machine. Pair again using a fresh link from the intended branch’s **Play** page, including the fragment after `#`. Check the optional character reference and pairing key. [Pairing instructions](install.md#pair-the-lumiverse-companion).

## A client has no tools or a change is waiting

For HTTP, check the `/mcp` endpoint. For `lumirpengine mcp`, set `RPE_URL` to the server base and use the scoped token. Check the role and branch under **System → External Tools**, then refresh discovery. See **Pending External Requests** before repeating a write. For a tool RPE calls, check its server-side permission separately. [MCP setup](MCP.md).

## What to include in a problem report

Include the build, the action you took, the first error and whether the issue affects one branch or the whole installation. Describe the symptom using an invented example if possible. Remove personal paths, story text, tokens, connection strings and invitation links.
