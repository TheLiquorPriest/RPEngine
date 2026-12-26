// CORE §15.4, UX §13.4. Scan once, retaining source offsets so a display-only
// conversion never shifts a later speaker, thought or illustration.
import { PinToCaseboard, type CaseboardSource } from "../graphs/PinToCaseboard";
import type { DiegeticArtifact, ArtifactSpec } from "../../blueprints/artifacts";
import { ARTIFACT_SKIN_MAP, HISTORICAL_ARTIFACT_TOKEN_SKIN_MAP } from "../../blueprints/packs/artifacts-registry";
import type { ArtifactSkinSpec as Skin, SemanticCssToken } from "../../blueprints/packs/views-v3-contract";
import type { CSSProperties } from "preact";

export type ArtifactRange={start:number;end:number;artifact?:DiegeticArtifact};
type Bubble={sender?:string;time?:string;text:string;outgoing?:boolean};
export function historicalArtifacts(text:string,source:string,live:boolean) {
  const out:ArtifactRange[]=[];
  const lower=text.replace(/[A-Z]/g,c=>c.toLowerCase());
  const phone=HISTORICAL_ARTIFACT_TOKEN_SKIN_MAP.get("[phone]")!;
  let skin=phone;
  let start=-1,body=-1,wrapper=0,sender="",time="",outgoing=false;
  let messages:Bubble[]=[];
  function flush(end:number) {
    if (body<0) return;
    const value=text.slice(body,end).trim();
    if (value) messages.push({text:value,sender,time,outgoing});
    sender="";time="";outgoing=false;
  }
  function finish(end:number) {
    if (start>=0 && messages.length) out.push({start,end,artifact:{
      artifactId:source+":phone:"+start,packId:skin.packId,artifactKind:skin.artifactKind,archetype:skin.archetype,
      title:"Messages",offset:start,participants:{medium:skin.label,visibleToEntityIds:[],recipientEntityIds:[]},payload:{messages},
    }});
    else if (start>=0) out.push({start,end});
    start=-1;body=-1;messages=[];wrapper=0;skin=phone;
  }
  for (let i=0;i<text.length;) {
    if (live && text.length-i<=29 && ["[phone","[/phone]","[imsg","[/imsg]","[dcmsg","[/dcmsg]",
      "<!-- phone_messages_start -->","<!-- phone_messages_end -->"].some(t=>t.startsWith(lower.slice(i)))) {
      flush(i);body=-1;
      if (start<0) start=i;
      break;
    }
    const begin=lower.startsWith("<!-- phone_messages_start -->",i);
    const done=lower.startsWith("<!-- phone_messages_end -->",i);
    if (begin || done) {
      flush(i);
      if (begin) {if (start<0) start=i;wrapper++;}
      i+=(begin?"<!-- phone_messages_start -->":"<!-- phone_messages_end -->").length;
      if (done && --wrapper<=0) finish(i);
      body=start<0 ? -1 : i;
      continue;
    }
    if (text[i]!=="[") {i++;continue;}
    const closing=text[i+1]==="/",at=i+(closing?2:1);
    const tag=["phone","imsg","dcmsg"].find(t=>lower.startsWith(t,at) && /[\s=\]|:]/.test(text[at+t.length]));
    if (!tag) {i++;continue;}
    let end=at+tag.length;
    while (end<text.length && text[end]!=="]" && text[end]!=="[" && text[end]!=="\n") end++;
    if (text[end]!=="]") {
      if (live && end===text.length) {
        flush(i);body=-1;
        if (start===-1) start=i;
      }
      i=end;continue;
    }
    flush(i);
    if (!closing) {
      const next=HISTORICAL_ARTIFACT_TOKEN_SKIN_MAP.get("["+tag+"]")!;
      if (messages.length && next!==skin) {
        const depth=wrapper;
        finish(i);
        wrapper=depth;
      }
      skin=next;
    }
    if (start<0) start=i;
    const meta=text.slice(at+tag.length,end).trim().replace(/^[:=|]\s*/,"");
    i=end+1;
    if (tag==="phone") wrapper+=closing?-1:1;
    else if (!closing) {
      const tokens=meta.split("|");
      sender=/(?:from|sender|name)=["']([^"']*)["']/i.exec(meta)?.[1] ?? tokens[0] ?? "";
      time=/time=["']([^"']*)["']/i.exec(meta)?.[1] ?? tokens[1] ?? "";
      outgoing=/\b(?:outgoing|sent|me)\b/i.test(meta);
    }
    if (closing && wrapper<=0) finish(i);
    body=start<0 ? -1 : i;
  }
  if (start>=0) {flush(text.length);finish(text.length);}
  return out;
}

// Stored and streaming anchors use the same renderer. Some in-flight parts
// still contain a fence. Never paint its JSON, even between delimiter chunks.
export function artifactRanges(text:string,source:string,live:boolean,stored:readonly DiegeticArtifact[]=[],open=false,viewer?:string) {
  const ranges:ArtifactRange[]=[];
  const token="\x60\x60\x60",prefix=token+"artifact:";
  let start=0,next=0;
  function add(r:ArtifactRange) {
    while (next<stored.length && stored[next].offset<=r.start) {
      const a=stored[next++];
      ranges.push({start:a.offset,end:a.offset,artifact:a});
    }
    ranges.push(r);
  }
  function legacy(end:number) {
    for (const r of historicalArtifacts(text.slice(start,end),source+":"+start,live && end===text.length))
      add({...r,start:start+r.start,end:start+r.end});
  }
  for (;;) {
    const at=text.indexOf(prefix,start);
    if (at<0) break;
    legacy(at);
    const close=text.indexOf(token,at+prefix.length);
    if (close<0) {add({start:at,end:text.length});start=text.length;break;}
    const end=close+3;
    const block=text.slice(at+prefix.length,close).trim();
    const header=/^([a-z][\w-]*):([a-z][\w-]*)\s*(?=\{)/i.exec(block);
    const r:ArtifactRange={start:at,end};
    if (header) {
      try {
        const card=JSON.parse(block.slice(header[0].length)) as ArtifactSpec;
        if (["MessageThread","PaperDocument","ReceiptLedger","BroadcastClip","TransmissionLog","CaseExhibit"].includes(card.archetype)
          && typeof card.title==="string" && typeof card.participants?.medium==="string" && card.payload && typeof card.payload==="object"
          && (open || viewer && Array.isArray(card.participants.visibleToEntityIds) && card.participants.visibleToEntityIds.includes(viewer))) {
          r.artifact={...card,packId:header[1],artifactKind:header[2],offset:at,artifactId:source+":card:"+at};
        }
      } catch (e) {if (!(e instanceof SyntaxError)) throw e;}
    }
    add(r);start=end;
  }
  let tail=text.length;
  if (live) for (let i=Math.max(start,text.length-prefix.length+1);i<text.length;i++)
    if (prefix.startsWith(text.slice(i))) {tail=i;break;}
  legacy(tail);
  if (tail<text.length) add({start:tail,end:text.length});
  while (next<stored.length) {
    const a=stored[next++];
    ranges.push({start:a.offset,end:a.offset,artifact:a});
  }
  return ranges;
}
export type PinArtifact=(pin:CaseboardSource)=>void|Promise<unknown>;
const visibleKey=(key:string)=>!/Ids?$|^visibleTo|^outgoing$|^style$|^html$|^css$/i.test(key);
function line(value:unknown):string {
  if (value==null) return "";
  if (typeof value!=="object") return String(value);
  if (Array.isArray(value)) return value.map(line).join("\n");
  return Object.entries(value).filter(([key])=>visibleKey(key)).map(([,v])=>line(v)).filter(Boolean).join(" · ");
}
function record(value:unknown):Record<string,unknown> {
  return value && typeof value==="object" && !Array.isArray(value) ? value as Record<string,unknown> : {};
}
// Only the frozen skin can supply presentation. Payload values stay text,
// including in the header, sender badges and receipt stamps.
const token=(name?:SemanticCssToken)=>name && "var("+name+")";
const font=(name:Skin["typography"]["bodyFont"])=>"var(--font-"+name+")";
function surface(skin:Skin):CSSProperties {
  const {tokens:t,typography,layout}=skin;
  const frames:Record<Skin["layout"]["borderStyle"],CSSProperties>={
    hairline:{borderWidth:1},
    editorial_rule:{borderRadius:0,borderBlock:"3px double "+token(t.accent)},
    receipt_edge:{borderRadius:0,borderBlockStyle:"dashed",borderBlockWidth:2},
    terminal_frame:{borderRadius:4,borderInlineStart:"4px solid "+token(t.accent)},
    masthead:{borderRadius:0,borderTop:"5px solid "+token(t.accent)},
  };
  return {maxWidth:"min(100%, "+layout.maxWidthPx+"px)",background:token(t.cardBg),color:token(t.bodyFg),
    borderColor:token(t.border),fontFamily:font(typography.bodyFont),fontVariantNumeric:typography.tabularNums ? "tabular-nums" : "normal",
    ...frames[layout.borderStyle]};
}
function Body({card,skin}:{card:ArtifactSpec;skin?:Skin}) {
  const p=card.payload;
  const t=skin?.tokens,layout=skin?.layout;
  const entries=Object.entries(p).filter(([k])=>visibleKey(k) && (layout?.showTimestamp!==false || !["time","timestamp","date"].includes(k)));
  function field(key:string,value:unknown) {
    const text=line(value);
    if (!layout?.showSealOrStamp || !["seal","stamp","status"].includes(key)) return text;
    const tone=text==="Paid" ? "--tone-pos" : text==="Declined" ? "--tone-neg" : text==="Pending" ? "--tone-warn" : t?.stampTone;
    return <strong style={{color:token(tone),border:"1px solid currentColor",padding:"0.1em 0.4em"}}>{text}</strong>;
  }
  const list=(...keys:string[])=>{
    for (const key of keys) if (Array.isArray(p[key])) return p[key] as unknown[];
    return [];
  };
  switch (card.archetype) {
    case "MessageThread": {
      const bubbles=list("messages","entries","items");
      return <div class="artifact-thread">{p.expiryNotice!=null && <strong>{line(p.expiryNotice)}</strong>}{bubbles.length ? bubbles.map(raw=>{
        const v=record(raw),name=line(v.senderName ?? v.sender ?? v.from ?? v.author);
        const time=layout?.showTimestamp!==false && line(v.deviceTime ?? v.time ?? v.timestamp);
        const outgoing=v.outgoing===true || v.direction==="outgoing";
        const style=t && {background:token(outgoing ? t.outgoingBubbleBg : t.incomingBubbleBg),
          color:token(outgoing ? t.outgoingBubbleFg : t.incomingBubbleFg)};
        return <div class="artifact-bubble" data-outgoing={outgoing} style={style}>
          {(name || time) && <small style={{color:"inherit"}}>{name && <strong style={skin?.skinId==="group-channel" ?
            {background:token(t?.cardBg),color:token(t?.bodyFg),padding:"0.1em 0.4em",borderRadius:4} : undefined}>{name}</strong>} {time}</small>}
          <p>{line(v.text ?? v.body ?? v.content ?? raw)}</p>
          {layout?.showDeliveryStatus && v.deliveryStatus!=null && <small style={{color:"inherit"}}>{line(v.deliveryStatus)}</small>}
        </div>;
      }) : <p>{line(p)}</p>}</div>;
    }
    case "PaperDocument": return <div class="artifact-paper" style={skin && {fontFamily:"inherit"}}>{entries.map(([k,v])=>
      k==="signature" ? <em>{line(v)}</em> : <p>{field(k,v)}</p>)}</div>;
    case "ReceiptLedger": {
      const rows=list("lines","items","entries","rows");
      return <dl>{rows.map(raw=>{
        const v=record(raw);
        return <div class="artifact-pair"><dt>{line(v.label ?? v.item ?? v.description ?? v.name)}</dt>
          <dd>{line(v.amount ?? v.value ?? v.price ?? raw)}</dd></div>;
      })}{entries.filter(([,v])=>!Array.isArray(v)).map(([key,v])=>
        <div class="artifact-pair"><dt>{key.replace(/([A-Z])/g," $1")}</dt><dd>{field(key,v)}</dd></div>)}</dl>;
    }
    case "BroadcastClip": return <div><strong>{line(p.station ?? p.source)}</strong>
      <small> {[line(p.byline),layout?.showTimestamp && line(p.date ?? p.time)].filter(Boolean).join(" · ")}</small>
      <blockquote style={{borderColor:token(t?.accent)}}>{line(p.transcript ?? p.body ?? p.text ?? p)}</blockquote>
      {p.caption!=null && <small>{line(p.caption)}</small>}{p.seal!=null && field("seal",p.seal)}</div>;
    case "TransmissionLog": {
      const rows=list("transmissions","entries","lines");
      return <><ol style={skin && {fontFamily:"inherit"}}>{(rows.length ? rows : [p]).map(entry=><li>{line(entry)}</li>)}</ol>
        {layout?.showDeliveryStatus && p.deliveryStatus!=null && <small>{line(p.deliveryStatus)}</small>}</>;
    }
    case "CaseExhibit": return <dl>{entries.map(([k,v])=>
      <div><dt>{k.replace(/([A-Z])/g," $1")}</dt><dd>{field(k,v)}</dd></div>)}</dl>;
  }
}
export function DiegeticCard({card,plain,pin}:{card:DiegeticArtifact;plain:boolean;pin?:PinArtifact}) {
  const registered=ARTIFACT_SKIN_MAP.get(card.packId+":"+card.artifactKind);
  const skin=registered?.archetype===card.archetype ? registered : undefined;
  const transcript=line(card.payload);
  return <article class="artifact-card" data-kind={card.archetype} data-plain={plain}
    data-skin={skin?.skinId} data-border={skin?.layout.borderStyle} data-header-font={skin?.typography.headerFont}
    data-body-font={skin?.typography.bodyFont} data-tabular={skin?.typography.tabularNums}
    data-timestamp={skin?.layout.showTimestamp} data-delivery={skin?.layout.showDeliveryStatus}
    data-stamp={skin?.layout.showSealOrStamp} data-inline-media={skin?.layout.supportInlineMedia}
    style={!plain && skin ? surface(skin) : undefined}
    onClick={e=>e.stopPropagation()}>
    {plain && skin ? <header><strong>{skin.plainTranscriptHeaderTemplate.replace("{title}",()=>card.title)}</strong></header> :
      <header style={skin && {background:token(skin.tokens.headerBg),fontFamily:font(skin.typography.headerFont),
        padding:"0.5em 0.75em",borderInlineStart:"3px solid "+token(skin.tokens.accent)}}>
        <small style={{color:token(skin?.tokens.mutedFg)}}>{card.participants.medium}</small><h4>{card.title}</h4>
      </header>}
    {plain ? <p>{transcript}</p> : <Body card={card} skin={skin}/>}
    {pin && skin?.pinToCaseboardEnabled!==false && <PinToCaseboard source={{sourceKind:"diegetic_artifact",sourceRef:card.artifactId,title:card.title,excerptMd:transcript}}
      onPinToCaseboard={pin}/>}
  </article>;
}
