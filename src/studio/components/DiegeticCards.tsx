// CORE §15.4, UX §13.4. Scan once, retaining source offsets so a display-only
// conversion never shifts a later speaker, thought or illustration.
import { PinToCaseboard, type CaseboardSource } from "../graphs/PinToCaseboard";
import type { DiegeticArtifact, ArtifactSpec } from "../../blueprints/artifacts";


export type ArtifactRange={start:number;end:number;artifact?:DiegeticArtifact};
type Bubble={sender?:string;time?:string;text:string;outgoing?:boolean};
export function historicalArtifacts(text:string,source:string,live:boolean) {
  const out:ArtifactRange[]=[];
  const lower=text.replace(/[A-Z]/g,c=>c.toLowerCase());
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
      artifactId:source+":phone:"+start,packId:"comms-media",artifactKind:"phone",archetype:"MessageThread",
      title:"Messages",offset:start,participants:{medium:"Phone",visibleToEntityIds:[],recipientEntityIds:[]},payload:{messages},
    }});
    else if (start>=0) out.push({start,end});
    start=-1;body=-1;messages=[];wrapper=0;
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
function line(value:unknown):string {
  if (value==null) return "";
  if (typeof value!=="object") return String(value);
  if (Array.isArray(value)) return value.map(line).join("\n");
  return Object.entries(value).filter(([key])=>!/Ids?$|^visibleTo|^outgoing$|^style$|^html$/i.test(key)).map(([,v])=>line(v)).filter(Boolean).join(" · ");
}
function record(value:unknown):Record<string,unknown> {
  return value && typeof value==="object" && !Array.isArray(value) ? value as Record<string,unknown> : {};
}
function Body({card}:{card:ArtifactSpec}) {
  const p=card.payload;
  const list=(...keys:string[])=>{
    for (const key of keys) if (Array.isArray(p[key])) return p[key] as unknown[];
    return [];
  };
  switch (card.archetype) {
    case "MessageThread": {
      const bubbles=list("messages","entries","items");
      return <div class="artifact-thread">{bubbles.length ? bubbles.map(raw=>{
        const v=record(raw),name=line(v.sender ?? v.from ?? v.author ?? v.senderName),time=line(v.time ?? v.timestamp);
        return <div class="artifact-bubble" data-outgoing={v.outgoing===true || v.direction==="outgoing"}>
          {(name || time) && <small>{name} {time}</small>}<p>{line(v.text ?? v.body ?? v.content ?? raw)}</p>
        </div>;
      }) : <p>{line(p)}</p>}</div>;
    }
    case "PaperDocument": return <div class="artifact-paper">{Object.entries(p).map(([k,v])=>
      k==="signature" ? <em>{line(v)}</em> : <p>{line(v)}</p>)}</div>;
    case "ReceiptLedger": {
      const entries=list("lines","items","entries","rows");
      return <dl>{entries.map(raw=>{
        const v=record(raw);
        return <div class="artifact-pair"><dt>{line(v.label ?? v.item ?? v.description ?? v.name)}</dt>
          <dd>{line(v.amount ?? v.value ?? v.price ?? raw)}</dd></div>;
      })}{Object.entries(p).filter(([,v])=>!Array.isArray(v)).map(([key,v])=>
        <div class="artifact-pair"><dt>{key.replace(/([A-Z])/g," $1")}</dt><dd>{line(v)}</dd></div>)}</dl>;
    }
    case "BroadcastClip": return <div><strong>{line(p.station ?? p.source ?? p.byline)}</strong>
      <blockquote>{line(p.transcript ?? p.body ?? p.text ?? p)}</blockquote>{p.caption!=null && <small>{line(p.caption)}</small>}</div>;
    case "TransmissionLog": return <ol>{(list("transmissions","entries","lines").length ? list("transmissions","entries","lines") : [p])
      .map(entry=><li>{line(entry)}</li>)}</ol>;
    case "CaseExhibit": return <dl>{Object.entries(p).filter(([k])=>!/Ids?$/.test(k)).map(([k,v])=>
      <div><dt>{k.replace(/([A-Z])/g," $1")}</dt><dd>{line(v)}</dd></div>)}</dl>;
  }
}
export function DiegeticCard({card,plain,pin}:{card:DiegeticArtifact;plain:boolean;pin?:PinArtifact}) {

  const transcript=line(card.payload);
  return <article class="artifact-card" data-kind={card.archetype} data-plain={plain}
    onClick={e=>e.stopPropagation()}>
    <header><small>{card.participants.medium}</small><h4>{card.title}</h4></header>
    {plain ? <p>{transcript}</p> : <Body card={card}/>}
    {pin && <PinToCaseboard source={{sourceKind:"diegetic_artifact",sourceRef:card.artifactId,title:card.title,excerptMd:transcript}}
      onPinToCaseboard={pin}/>}
  </article>;
}
