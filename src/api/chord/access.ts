// API §§1.4, 12.1. RPH publishes a shared catalog and root session. Project both
// the first binding and subsequent Chord deltas before they leave a veiled link.
import { inflateRawSync } from "node:zlib";
import { binaryCodec, memberNames } from "@earendil-works/chord";
import { apply, decoder, type Decoder } from "@earendil-works/chord/delta";
import { seatId, type RphDaemonHandle } from "rp-harness";
import { CatalogContract, SessionContract, ConversationContract, RoomContract } from "rp-harness/contracts";
import { branchKey, denied, type Viewer } from "../server/wire";

type Frame = ReturnType<typeof binaryCodec.decode>;
type Hold = { assistant:boolean;id?:string;state:string[];methods:string[];values:Map<number,{ raw:unknown;ops:Decoder }> };
const facets = [CatalogContract,SessionContract,ConversationContract,RoomContract];
const utf8 = new TextDecoder("utf-8",{ fatal:true });
function parse(part:unknown) {
  if (typeof part==="string") return JSON.parse(part);
  if (part instanceof Uint8Array) return JSON.parse(utf8.decode(part));
  if (part && typeof part==="object" && "bytes" in part && part.bytes instanceof Uint8Array)
    return JSON.parse(utf8.decode(inflateRawSync(part.bytes,{ maxOutputLength:4*1024*1024 })));
  denied();
}

export function scopedAccess(daemon:RphDaemonHandle,viewer:Viewer) {
  const holds=new Map<number,Hold>(),calls=new Map<number,string>(),visible=new Set<string>();
  // A new CoW session initially inherits its parent's scope. Only the session
  // actually bound to the admitted branch can be held by its player.
  let pinned:Awaited<ReturnType<typeof daemon.catalog.getSession>>;
  async function bind(id:string) {
    pinned=await daemon.catalog.getSession(id);
    if (!pinned || pinned.archived || !allowed(pinned)) denied();
  }
  const actor=viewer.seatId && "character:"+viewer.seatId;
  const assistant=({kind,scope}: {kind?:string;scope?:Record<string,string>})=>{
    if (kind!=="assistant" || scope?.spoilerScope!==viewer.veilPolicy || scope?.createdUnderVeil!==undefined && scope.createdUnderVeil!==(viewer.veilPolicy==="down"?"down":"showrunner") || scope.seatId!==viewer.seatId ||
        scope.principalKind!==viewer.principalKind) return false;
    if (viewer.principalKind==="owner") return true;
    return viewer.principalKind==="seat_player" && viewer.veilPolicy==="down" && !!viewer.seatId &&
      !!viewer.worldId && !!viewer.branchId && scope.scope==="story" &&
      scope.worldId===viewer.worldId && scope.branchId===branchKey(viewer.worldId,viewer.branchId);
  };
  const allowed=(s:{id:string;kind?:string;scope?:Record<string,string>})=>s.kind==="assistant" ? assistant(s) :
    s?.scope?.worldId && s.scope.branchId &&
    (!viewer.worldId || (s.id===pinned?.id && s.scope.worldId===viewer.worldId && s.scope.branchId===branchKey(viewer.worldId,viewer.branchId!)));
  const mine=(a:{id:string})=>actor && a.id===actor;
  const member=(r:{members:string[]})=>viewer.principalKind!=="seat_player" && actor && (r.members.includes(actor) || r.members.includes(seatId(actor)));
  const summary=({id,kind,scope,title,createdAt,updatedAt,archived}:any)=>({
    id,kind,title,createdAt,updatedAt,archived,scope:{ worldId:scope?.worldId,branchId:scope?.branchId },
  });
  async function session(id:string) {
    if (!id || typeof id!=="string") denied();
    const s=await daemon.catalog.getSession(id);
    if (!s || s.archived || !allowed(s)) denied();
    return s;
  }
  async function conversation(id:string,n:number) {
    if (!actor || !n || !(await daemon.readPlane.readActors(id)).some(a=>mine(a) && a.conversationId===n)) denied();
  }

  async function accept(msg:Frame) {
    if ("origin" in msg && msg.origin!=null) denied();
    if (msg.kind==="hold") {
      const contract=facets.find(c=>c.name===msg.type);
      if (!contract || msg.principal || msg.version!==contract.version || msg.fingerprint!==contract.fingerprint) denied();
      const params=parse(msg.params);
      let desk=false;
      if (contract===CatalogContract) {
        if (msg.address.kind!=="rph.server") denied();
      } else {
        const address=msg.address.params as {id:string};
        if (msg.address.kind!=="rph.session" || params.id!==address.id) denied();
        desk=assistant(await session(params.id));
        if (contract===ConversationContract && !desk) await conversation(params.id,params.conversationId);
        if (contract===RoomContract) {
          if (desk || !actor || viewer.principalKind==="seat_player") denied();
          const result=await daemon.readPlane.readRooms({ id:params.id,actorId:actor,roomId:params.roomId,limit:1 });
          if (!result.rooms.some(r=>r.id===params.roomId && member(r))) denied();
        }
      }
      // Chord indexes state and method names separately in lexicographic order.
      const names=memberNames(contract);
      holds.set(msg.hold,{ assistant:desk,id:contract===CatalogContract ? undefined : params.id,state:[...names.state].sort(),methods:[...names.methods].sort(),values:new Map() });
    } else if (msg.kind==="call") {
      if (calls.size>=512 || calls.has(msg.call) || msg.segments?.length) denied();
      const h=holds.get(msg.hold) ?? denied(),method=h.methods[msg.method],args=parse(msg.args);
      const desk=h.assistant ? assistant(await session(h.id!)) :
        method!=="listSessions" && !h.id && assistant(await session(args.id));
      if (desk) {
        if (h.id && args.id!==undefined && args.id!==h.id) denied();
        if (args.limit!==undefined && args.limit>200 || !["getSession","readActors","readConversation","entries",
          "ping","submit","continueRun","abort","answerApproval","answerQuestion"].includes(method)) denied();
        calls.set(msg.call,"desk:"+method);
        return binaryCodec.encode(msg);
      }
      if (method==="listSessions" && pinned && !args.before && !args.scope && !args.archived &&
          (!args.kind || args.kind===pinned.kind)) {
        // The shared catalog's initial page may have rolled past the seat's
        // session. Address it directly through the worker-free read plane.
        pinned=await session(pinned.id);
        calls.set(msg.call,"ownSessions");
      }
      if (args.limit!==undefined && args.limit>200) denied();
      switch (method) {
        case "listSessions": case "getSession": case "readActors": case "ping": break;
        case "readConversation": case "entries": await conversation(h.id ?? args.id,args.conversationId); break;
        case "listRoomsForActor": case "listMessages": case "readRooms":
          if (viewer.principalKind==="seat_player" || !actor || (args.actorId && args.actorId!==actor)) denied();
          msg.args=JSON.stringify({ ...args,actorId:actor });
          break;
        default: denied();
      }
      if (!calls.has(msg.call)) calls.set(msg.call,method);
    } else if (msg.kind==="release") holds.delete(msg.hold);
    else if (msg.kind==="abort") calls.delete(msg.call);
    else if (msg.kind!=="ack" && msg.kind!=="retry" && msg.kind!=="follow") denied();
    return binaryCodec.encode(msg);
  }

  function project(name:string,value:any) {
    switch (name) {
      case "sessions": case "ownSessions": case "listSessions": {
        const rows=value.filter(allowed).map(summary);
        if (name!=="listSessions" && !rows.length && pinned && !pinned.archived) rows.push(summary(pinned));
        if (name==="sessions") {
          visible.clear();
          for (const row of rows) visible.add(row.id);
        }
        return rows;
      }
      case "workers": return Object.fromEntries(Object.keys(value).filter(id=>visible.has(id)).map(id=>[id,{status:value[id].status}]));
      case "getSession": return value && allowed(value) ? summary(value) : null;
      case "readActors": case "actors": return value.filter(mine);
      case "listRoomsForActor": case "rooms": return value.filter(member);
      case "room": if (!member(value)) denied(); return value;
      case "readRooms": return { rooms:value.rooms.filter(member),messages:value.messages?.filter((m:any)=>
        value.rooms.some((r:any)=>r.id===m.roomId && member(r))) };
      case "readConversation": return value && { conversationId:value.conversationId,view:value.view,
        actors:value.actors.filter(mine),rooms:value.rooms.filter(member),entries:value.entries };
      // The shared root belongs to the director. A seat's own transcript has a
      // separate, identity-checked ConversationContract hold.
      case "view": return { conversation:value.conversation,docs:{},entries:value.entries.filter((e:any)=>e.actorId===actor && actor) };
      case "multiplexSummary": return { ...value,coordinationSummary:value.coordinationSummary.filter((s:string)=>s===actor),
        parentSessionId:undefined,label:undefined };
      case "headEventSeq": return value;
      case "waitGraph": return {edges:{},revision:value.revision};
      case "holds": return {runEpochId:"",revision:value.revision,roomHolds:{},
        actorHolds:actor && value.actorHolds[actor]?{[actor]:value.actorHolds[actor]}:{}};
      case "pendingApprovals": return [];
      case "pendingQuestions": return value.filter((x:any)=>actor && x.actorId===actor && x.kind==="question");
      case "taskGraph": case "contextInventory": return { conversationId:value?.conversationId };
      case "ready": case "pid": case "ping": case "listMessages": case "entries": return value;
      default: denied();
    }
  }
  function outbound(data:Uint8Array) {
    const msg=binaryCodec.decode(data);
    if (msg.kind==="bound" || msg.kind==="state") {
      for (const group of msg.holds) {
        const hold=holds.get(group.hold) ?? denied();
        for (const m of group.members) {
          const prior=hold.values.get(m.member);
          const ops=prior?.ops ?? decoder();
          const raw="value" in m ? parse(m.value) : apply(prior?.raw,ops.decode(parse(m.ops)));
          hold.values.set(m.member,{ raw,ops });
          const name=hold.state[m.member];
          const filtered=hold.assistant ? (name==="rooms" ? [] : raw) : name==="view" && !hold.methods.length ? raw : project(name,raw);
          if ("value" in m) m.value=JSON.stringify(filtered);
          else m.ops=JSON.stringify([["r",filtered]]);
        }
      }
    } else if (msg.kind==="result") {
      const method=calls.get(msg.call) ?? denied();
      calls.delete(msg.call);
      if (msg.segments?.length) denied();
      const raw=parse(msg.value);
      msg.value=JSON.stringify(method==="desk:readConversation" && raw ? {...raw,rooms:[]} :
        method.startsWith("desk:") ? raw : project(method,raw));
    } else if (msg.kind==="error") calls.delete(msg.call);
    return binaryCodec.encode(msg);
  }
  return { bind,accept,outbound };
}
