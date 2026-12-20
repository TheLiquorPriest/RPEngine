// UX §§3.1, 3.4, 10 and API §1.4. Preview the invitation without redeeming it or caching the token.
import { useMemo } from "preact/hooks";
import { words } from "../workshop/http";
import { ReadStatus, useAction, useRead } from "../workshop/state";
import { createHttpLibraryClient, destination, enc, type InvitePreview, type JoinedSeat, type LibraryProps } from "./client";

export interface TableJoinProps extends LibraryProps {
  inviteToken: string;
  preview?: InvitePreview;
  onJoined?(seat: JoinedSeat): void;
}

export function TableJoinScreen(props: TableJoinProps) {
  return <Invitation key={props.inviteToken} {...props} />;
}

function Invitation({ inviteToken, preview, client: supplied, onNavigate, onJoined }: TableJoinProps) {
  const client = useMemo(() => supplied ?? createHttpLibraryClient(), [supplied]);
  const read = useRead(async signal => preview ?? await client.get<InvitePreview>("/auth/join/" + enc(inviteToken), signal),
    [client, inviteToken, preview]);
  const action = useAction();
  const name = words(read.data?.characterName ?? "", "");
  const title = words(read.data?.worldTitle ?? "", "");
  return <main class="library library-join wrap">
    <section class="library-card stack">
      <span class="eyebrow">Table invitation</span>
      {!read.data && !read.error ? <ReadStatus {...read} label="Invitation" /> :
        !title || !name ? <>
          <h1>Invitation unavailable</h1><p>Check the link or ask your host for a new invitation.</p>
          <button onClick={read.refresh}>Retry</button>
        </> : <>
          <h1>{title}</h1><h2>Your character · {name}</h2>
          <p>Veil locked. You’ll see only what {name} can perceive, including journal entries and discoveries.</p>
          <button class="primary" disabled={action.busy} onClick={() => void action.run(async () => {
            const seat = await client.redeem(inviteToken);
            if (!seat.authenticated || seat.principalKind !== "seat_player" || !seat.worldId || !seat.branchId || !seat.seatId) {
              throw Error("Incomplete invitation");
            }
            onJoined?.({ authenticated: true, principalKind: seat.principalKind, worldId: seat.worldId,
              branchId: seat.branchId, seatId: seat.seatId });
            onNavigate(destination(seat));
          })}>Enter Table as {name}</button>
          {action.error && <p role="alert">Couldn’t enter the table. Check your connection or ask your host for a new link.</p>}
        </>}
    </section>
  </main>;
}
