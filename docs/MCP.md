# Command lines and MCP

Two programs ship with RPE. Use **rpe** to run and maintain the server. Use **lumirpengine** to work on a story or connect an MCP client. If the commands are absent from your path, use `bun dist/rpe.js` and `bun dist/lumirpengine.js` from the installation directory.

## Connect a client to a story

1. As the owner, open **System → External Tools → Connected External Harnesses**. Choose **Pair a client · /mcp**.
2. Name the client and select the intended world, branch, seat role and write policy. Start with **Read-Only** for a reader.
3. Choose **Create scoped token**. Copy it into that client’s private configuration before leaving this step. You can also copy the displayed client configuration. Treat both as private.
4. Use **Check session** after connecting. Verify the client’s name, role and access. Use **Revoke** when access should end.

| Policy | What to expect |
|---|---|
| Read-Only | The client can inspect material visible to its role. |
| Draft-Only | The client can prepare supported changes for review as previews. |
| Confirmed Writes | A proposed write waits in **Pending External Requests** for the owner’s decision. Check the source and field changes before choosing **Approve** or **Deny**. |

A pending request is still waiting. Keep its request ID and check the decision before sending another change.

### Streamable HTTP

Use the server’s `/mcp` endpoint. For the default local installation this is `http://127.0.0.1:7891/mcp`. Configure the client’s `Authorization` header with `Bearer ` followed by the scoped token. Use the URL from Studio when running under a different base address.

Start a session and request the tool list. Tools vary by role, branch and installed Blueprints. Refresh discovery when rules change. The [agent guide](AGENT-GUIDE.md) walks through a read and a proposed change.

### Standard input and output

For a client that launches a command, configure `lumirpengine` with the single argument `mcp`. Alternatively run `bun` with the absolute path to `dist/lumirpengine.js` and then `mcp` as arguments. Give the child process the following private environment.

| Setting | Value |
|---|---|
| `RPE_URL` | The server base, for example `http://127.0.0.1:7891`. The bridge adds `/mcp`. |
| `RPE_TOKEN` | The scoped MCP token for this client. |

The bridge reads JSON-RPC over standard input and writes replies to standard output. It accepts line-delimited messages and Content-Length framing. It connects to a running server.

## Use the story CLI

The story commands use the HTTP API under `/api/v1`. For an owner’s terminal, supply the server base in `RPE_URL` and an owner credential in `RPE_TOKEN` privately. Keep this environment separate from the scoped MCP client. Replace `WORLD_ID` and `ARTICLE_SLUG` with values from your own story.

```sh
lumirpengine status
lumirpengine world list --json
lumirpengine chronicle read --world WORLD_ID --branch main --limit 10
lumirpengine search "the crossing" --world WORLD_ID --branch main
lumirpengine wiki get ARTICLE_SLUG --world WORLD_ID --branch main
```

Use `--seat` for a character’s view. `RPE_WORLD`, `RPE_BRANCH` and `RPE_SEAT` supply defaults. The branch defaults to `main`. Pass the returned cursor to `chronicle read --cursor` for another page. For a local installation that is stopped, `lumirpengine world list --offline --data ./story-data` starts a local server for the command and closes it afterwards.

### Make a deliberate change

`chronicle send` adds a turn. Check the head sequence first and pass it with `--head` to prevent a stale submission. `chronicle revise` accepts `--preview`. `wiki put` creates or updates the article at the supplied slug. Pipe in text to preserve multiple lines or use `--input` with a JSON file.

```sh
lumirpengine chronicle revise 12 "Keep the same outcome and focus on the ferryman." --preview --world WORLD_ID --branch main
lumirpengine wiki simulate-activation "The ferry approaches the landing." --world WORLD_ID --branch main
```

For downloads and imports, see [backups and exports](migration.md). Run `lumirpengine --help` for the full argument list.

### Test a Blueprint or scenario

Use `lumirpengine blueprint validate draft.json` to check the bundle and dependencies. `blueprint sandbox` and `blueprint test` run a temporary world. Supply a `bundle`, any required `peers`, starting `entities`, `ticks` and a reproducible `seed`. Add `expect` for fields you want checked. The test command can read several cases from `tests`.

A `playtest` uses the selected API server. A write step changes that server, so review the file first. For a read-only example, save the following as `ready.json` and run `lumirpengine playtest ready.json`.

```json
{"steps":[{"method":"GET","path":"/status","expect":{"ready":true}}]}
```

Paths are relative to `/api/v1`. Each step checks the requested fields in its response. An approval request stops the sequence and returns the pending result.

## Let RPE use another server

This direction has a separate control. In **System → External Tools**, choose **Add server** and configure the web address or local command. Inspect the target and arguments on the server machine. For a trusted configuration, use the `rpe allow mcp-command` command and fingerprint displayed under **Technical IDs**, with the correct data folder. Then choose **Discover tools**. A changed target requires fresh approval. See [access and privacy](security.md).
