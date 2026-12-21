// CORE §13.3 and API §§1, 11. The monitor owns the public socket. It never
// forwards to the privileged command socket, even during recovery.
import { effectiveRequestUrl } from "../server";
import { failure } from "../server/wire";

interface Gateway {
  hostname:string;
  port:number;
  target:()=>Promise<string|undefined>;
  unavailable:()=>void;
  recovery:(req:Request,url:URL)=>Promise<Response>;
}
type Bridge={peer:WebSocket};
function upstreamHeaders(req:Request,url:URL) {
  const headers=new Headers(req.headers);
  for (const name of ["connection","upgrade","keep-alive","transfer-encoding","forwarded","proxy-authorization",
    "proxy-connection","x-forwarded-for","x-forwarded-proto","x-forwarded-host","te","trailer"]) headers.delete(name);
  // Only the loopback proxy's validated authority reaches the child's origin check.
  headers.set("x-forwarded-host",url.host);
  headers.set("x-forwarded-proto",url.protocol.slice(0,-1));
  return headers;
}
async function upgrade(req:Request,server:Bun.Server<Bridge>,target:URL,headers:Headers) {
  const protocols=headers.get("sec-websocket-protocol")?.split(",").map(s=>s.trim());
  for (const name of [...headers.keys()]) if (name.startsWith("sec-websocket-") || name==="host") headers.delete(name);
  target.protocol="ws:";
  // The browser DOM declarations hide Bun's native header overload.
  const NativeSocket=WebSocket as unknown as new (url:string,options:Bun.WebSocketOptions)=>WebSocket;
  const peer=new NativeSocket(target.href,{protocols,headers:Object.fromEntries(headers)});
  peer.binaryType="arraybuffer";
  // Authenticate upstream before accepting the browser's upgrade. The Chord
  // relay remains available if an intermediary cannot upgrade the request.
  return new Promise<Response|undefined>(done=>{
    const abort=()=>{peer.close();done(new Response(null,{status:503}));};
    req.signal.addEventListener("abort",abort,{once:true});
    peer.onerror=abort;
    peer.onclose=()=>done(new Response(null,{status:502}));
    peer.onopen=()=>{
      req.signal.removeEventListener("abort",abort);
      if (!server.upgrade(req,{data:{peer},headers:peer.protocol ? {"sec-websocket-protocol":peer.protocol} : {}}))
        return abort();
      done(undefined);
    };
  });
}
export function gateway(options:Gateway) {
  return Bun.serve<Bridge>({
    hostname:options.hostname,port:options.port,maxRequestBodySize:Number.MAX_SAFE_INTEGER,
    websocket:{
      open(socket) {
        const {peer}=socket.data;
        peer.onmessage=e=>{if (socket.send(e.data)===0) peer.close();};
        peer.onclose=()=>socket.close();
        peer.onerror=()=>socket.close(1011);
      },
      message(socket,message) { socket.data.peer.send(message); },
      close(socket) { socket.data.peer.close(); },
    },
    async fetch(req,server) {
      const url=effectiveRequestUrl(req,server),path=url.pathname;
      if (path==="/recovery" || path==="/_local/recovery" || path.startsWith("/_local/recovery/")) {
        server.timeout(req,0);
        return options.recovery(req,url);
      }
      const origin=await options.target();
      if (origin) {
        const target=new URL(origin);
        if (target.protocol!=="http:" || !["127.0.0.1","[::1]","localhost"].includes(target.hostname))
          throw Error("Studio must listen on a local address.");
        target.pathname=path;
        target.search=url.search;
        const headers=upstreamHeaders(req,url);
        server.timeout(req,0);
        if (req.headers.get("upgrade")?.toLowerCase()==="websocket") return upgrade(req,server,target,headers);
        try {
          const r=await fetch(target,{method:req.method,headers,body:req.body,signal:req.signal,
            redirect:"manual",decompress:false});
          const outgoing=new Headers(r.headers);
          for (const name of ["transfer-encoding","connection","keep-alive"]) outgoing.delete(name);
          return new Response(r.body,{status:r.status,headers:outgoing});
        } catch {
          if (req.signal.aborted) return new Response(null,{status:499});
          options.unavailable();
        }
      }
      if (req.method==="GET" && (path==="/" || path==="/ui" || path.startsWith("/ui/") ||
        req.headers.get("accept")?.includes("text/html"))) return options.recovery(req,url);
      return Response.json({ready:false,error:{message:"Open recovery to check Studio startup."}},
        {status:503,headers:{"retry-after":"3","cache-control":"no-store"}});
    },
    error:e=>failure(e,console.error),
  });
}
