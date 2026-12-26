// UX §13.3. The caller supplies only visible copy and a stable source reference.
// Reuse the Studio session and Veil headers for every kind of shortcut.
import { useState } from "preact/hooks";
import { useAction } from "../workshop/state";
import { explain } from "../workshop/http";
import type { PlayClient } from "../play/client";

export type CaseboardSource={sourceKind:"chronicle_beat"|"diegetic_artifact"|"wiki_article"|"entity"|"manual"|"beat"|"artifact"|"kernel_entity";
  sourceRef:string;title:string;excerptMd?:string;boardId?:string};
type Props={source:CaseboardSource} & ({onPinToCaseboard:(pin:CaseboardSource)=>void|Promise<unknown>}|{client:PlayClient});
export function PinToCaseboard(props:Props) {
  const {source}=props,{busy,run,error}=useAction();
  const [saved,remember]=useState("");
  const key=JSON.stringify([source.sourceKind,source.sourceRef,source.boardId]),done=key===saved;
  return <>
    <button type="button" disabled={done || busy} onClick={e=>{
      e.stopPropagation();
      void run(async()=>{
        if ("onPinToCaseboard" in props) await props.onPinToCaseboard(source);
        else await props.client.write("/caseboard/pins",source);
        remember(key);
      });
    }}>{done?"Pinned to Caseboard":busy?"Pinning…":"Pin to Caseboard"}</button>
    {error && <span role="alert">{explain(error)}</span>}
  </>;
}
