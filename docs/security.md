# Access and privacy

A story can hold private notes, characters’ secrets and other people’s writing. Decide who should see each part before inviting anyone or connecting an outside tool.

## Choose the right kind of access

| Who is connecting | What to use |
|---|---|
| The person managing the installation | An owner key in Studio’s sign-in form |
| Another player at your table | An invitation to the intended world, branch and seat |
| Your own Lumiverse drawer | [Pairing](install.md#pair-the-lumiverse-companion) with the Play link and a private pairing key |
| An outside application reading a story | A dedicated [MCP grant](MCP.md) scoped to the story and role |

Keep the owner key on a trusted machine. It gives broad access to the installation. A player’s invitation limits the session to the granted seat. Keep invitation links private as well. A spoiler-safe preview helps you check what you intend to share. Use the player’s own session when handing over a device.

## Manage owner keys

Run these commands on the server with the same data folder as the running instance.

| Command | Result |
|---|---|
| `rpe key --data ./story-data` | Displays the primary owner key. Run privately. |
| `rpe key list --data ./story-data` | Lists identifiers so you can select a key. |
| `rpe key create --data ./story-data` | Creates an additional owner key. Store the returned value privately. |
| `rpe key revoke KEY_ID --data ./story-data` | Revokes the selected key. Revoking the primary key replaces it. |

If a key is exposed, revoke it and review existing sessions separately. Sign out on shared devices. If an external client loses its token, revoke that client under **System → External Tools** before pairing again.

## Keep the server and data private

The default address is `127.0.0.1:7891`. It serves Studio at `/ui/`, the HTTP API under `/api/v1` and external clients at `/mcp`. Leave the default listener in place for local use. A loopback link opens on the device that follows it. When sharing an installation over a network, use a trusted, access-controlled connection and protect traffic in transit.

Limit access to the data directory and PostgreSQL database. The folder can hold owner keys, provider credentials, media and personal overrides. Keep backups, exports and provider settings out of public folders. Check passages, article names and file metadata for spoilers before sharing an export.

A provider receives material needed for the roles or operations you ask it to run. Check the selected provider before using a private story or importing a source. Keep keys out of story text, macros, screenshots and support logs.

## Control external tools

Pairing a client lets it ask RPE for actions in its grant. Review **Pending External Requests** before approving any write. For the other direction, check the server or command that RPE would call before authorizing it on the server machine.

`rpe switches --data ./story-data` lists recorded permissions. Compare the requested capability and fingerprint with the exact target in Studio. Grant only the intended capability with `rpe allow`. Use `rpe deny CAPABILITY --data ./story-data` to withdraw it. Review changed commands or endpoints again before approving them.
