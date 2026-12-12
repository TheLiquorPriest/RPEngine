// Turn page — Pictures section (`4.107(c)`): displays every kept picture drawn in a turn, marks
// which went out with the reply, and explicitly reports any paid-for draw that was lost (`not_kept`,
// `unkept`, or a kept file missing from storage).

import { useApp } from "../../../app";
import { Badge, Banner, Row } from "../../../../frontend/components";
import type { TurnReply } from "../../../../shared/api";
import { PictureImage } from "../../../picture-image";
import { bytesWords, counted } from "../../../words";
import type { TurnSection } from "../types";

const LOST_REASON_WORDS: Readonly<Record<TurnReply["pictures"]["lost"][number]["reason"], string>> = {
  not_kept: "Drawn and paid for, but no picture file was kept afterward.",
  unkept: "Drawn and paid for, but could not be saved to the turn's files.",
  missing_file: "Recorded as kept, but its file is missing or unreadable.",
};

function TurnPicturesView(props: { pictures: TurnReply["pictures"] }) {
  const app = useApp();
  const { kept, lost } = props.pictures;
  return (
    <div class="lre-stack" data-turn-pictures>
      {lost.length === 0 ? null : (
        <Banner tone="warn" icon="alert" title="Paid for and not kept">
          <ul class="rpe-plain lre-stack" data-lost-pictures>
            {lost.map((entry, idx) => (
              <li key={`${entry.callId}:${idx}`} class="rpe-line" data-lost-reason={entry.reason}>
                <Badge tone="warn">Lost</Badge>{" "}
                <strong>{counted(entry.count, "picture")}</strong> on {entry.connection} · {entry.model}: {LOST_REASON_WORDS[entry.reason]}
                {entry.path === undefined ? "" : (
                  <>
                    {" "}
                    (<code>{entry.path}</code>)
                  </>
                )}
                {entry.detail === undefined ? "" : ` ${entry.detail}`}
              </li>
            ))}
          </ul>
        </Banner>
      )}
      {kept.length === 0 ? null : (
        <div class="lre-stack" data-kept-pictures>
          {kept.map((pic) => (
            <div key={pic.path} class="lre-stack rpe-entry" data-kept-picture={pic.path} data-for-reply={pic.forReply ? "yes" : "no"} data-missing={pic.missing ? "yes" : "no"}>
              <div class="lre-inline rpe-wrap">
                {pic.forReply ? <Badge tone="pos">With reply</Badge> : <Badge>Not in reply</Badge>}
                {pic.missing ? <Badge tone="neg">File missing</Badge> : null}
                <code>{pic.path}</code>
              </div>
              {pic.missing ? (
                <p class="lre-neg rpe-line">The picture was drawn and kept, but its file is missing from storage.</p>
              ) : (
                <PictureImage client={app.client} route={pic.route} mimeType={pic.mimeType} width={pic.width} height={pic.height} alt={pic.prompt ?? "Turn picture"} class="rpe-chat-picture" />
              )}
              <div class="lre-stack">
                {pic.connection === undefined && pic.model === undefined ? null : <Row k="Drawn by" v={`${pic.connection ?? "?"}${pic.model === undefined ? "" : ` · ${pic.model}`}`} />}
                <Row k="Details" v={`${pic.mimeType}, ${bytesWords(pic.bytes)}${pic.width !== undefined && pic.height !== undefined ? `, ${pic.width}×${pic.height}` : ""}`} />
                {pic.prompt === undefined || pic.prompt === "" ? null : <Row k="Prompt" v={pic.prompt} />}
                {pic.said === undefined || pic.said === "" ? null : <Row k="Model said" v={pic.said} />}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export const section: TurnSection = {
  id: "pictures",
  order: 42,
  title: "Pictures",
  body: ({ turn }) => (turn.pictures.kept.length === 0 && turn.pictures.lost.length === 0 ? null : <TurnPicturesView pictures={turn.pictures} />),
};
