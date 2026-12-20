# Install and run RPE

Studio runs on the machine that keeps your stories. You can use it on its own or add the [Lumiverse Companion](#pair-the-lumiverse-companion).

## Get the program

Use Bun 1.4.5 or later. If you have the [built distribution](https://github.com/TheLiquorPriest/LumiRPEngine), start in its folder. Keep `dist` together with its UI, guidance and workers. If you have the [source](https://github.com/TheLiquorPriest/RPEngine), install Node.js 22.23.0 or later as well and build once from the repository root.

```sh
bun install --frozen-lockfile
bun run build
```

In these guides `rpe` means `bun dist/rpe.js` and `lumirpengine` means `bun dist/lumirpengine.js`. Use those full commands if the short names are unavailable.

## First start

Choose a private folder that will survive updates. The examples use `./story-data`. Run all commands from the same directory or use an absolute path throughout. If you already have a data folder, [read about upgrading](migration.md) first.

```sh
bun dist/rpe.js serve --data ./story-data
```

Leave that terminal open. In a second terminal in the same directory, run

```sh
bun dist/rpe.js status --data ./story-data
bun dist/rpe.js key --data ./story-data
```

The second command prints an owner key. Keep it private. Open [Studio](http://127.0.0.1:7891/ui/) on this machine, enter it in **Owner key** and choose **Sign in**. If you use `--port`, change the port in the address too.

RPE uses `--data`, then `RPE_DATA`, then `~/.local/share/rpe` to find its files. Use the same choice for every command. Opening an empty folder starts a fresh installation.

## Storage

By default RPE prepares a local PostgreSQL 17 cluster. Allow time for the first download and initialization. If you manage PostgreSQL yourself, point `RPH_DATABASE_URL` or `DATABASE_URL` at a dedicated PostgreSQL 17 database before starting. Check the environment of the service too. The user needs permission to create the application’s schemas and tables. RPE keeps its story records in `rpe_v5`.

For vector search the server checks for pgvector. If your database administrator manages extensions, ask them about pgvector 0.8 or later. Keep the data folder even with an external database. It also holds local files and access settings.

## Connect a model

1. Open **System → Connections → Add provider**, enter the connection details and choose **Save connection**. Complete **Sign in** if your provider needs it.
2. Choose **Discover models**. Check the model and rates you want to use.
3. In **Agents & Profiles**, choose a role or select several and choose **Edit selected**. Pick the connection, model and effort, then **Save roles**. Check all the roles you intend to run.
4. Return to the [Library and start a story](USER-GUIDE.md). Model calls can incur provider charges. **System → Usage** shows recorded calls.

## Pair the Lumiverse Companion

The Lumiverse extension connects to RPE at `127.0.0.1:7891` on the same machine. Start Studio there first. Keep the installed extension in place when updating.

1. In Studio, open the branch in **Play** and copy the page address, including the part after `#`.
2. In Lumiverse, open the **Story Companion** drawer. Paste the **Play link**. Fill in **Character reference** if you need a particular seat.
3. On your own trusted installation, enter an owner key in **Pairing key** and choose **Pair with Studio**. Keep the key out of the link and chat. Give another player a table invitation instead.
4. Check the location and cast under **Now**. The 356 px Companion also has **Live** and **Assistant**. Use **Open Full Studio** for the full page and editing controls.

## Running again and backing up

Use `rpe up --data ./story-data` to start a managed instance after stopping the foreground process. `rpe down --data ./story-data` stops the managed instance. Run `rpe status` against the same data folder before starting another process.

Use **System → Database & Backups** to review backups. To save one from the shell while the server is running, choose a new destination outside the distribution.

```sh
bun dist/rpe.js backup --data ./story-data --out ./before-update.rpe-backup
```

Keep backups private. See [moving and upgrading](migration.md) for the differences between backups, world exports and story text. If startup fails, follow the [troubleshooting checks](troubleshooting.md).
