// API §§12.2, 12.4. Pi owns JSON-RPC, session and protocol negotiation,
// HTTP responses and the notification stream. Only stdin framing differs
// between line-oriented clients and clients that send byte-counted packets.
import { isJsonRpcRequest, isJsonRpcResponse, parseJsonRpcMessage, StreamableHttpTransport,
  type JsonRpcMessage } from "@earendil-works/pi-mcp";
import { endpoint, streams, type CliIo } from "./io";

async function* packets(input: ReturnType<typeof streams>["stdin"]) {
  let buffer = Buffer.alloc(0);
  let length: number | undefined;
  const max = 16 * 1024 * 1024;
  for await (const bytes of input) {
    buffer = Buffer.concat([buffer, Buffer.from(bytes)]);
    while (buffer.length) {
      if (length !== undefined) {
        if (buffer.length < length) break;
        yield { framed: true, text: buffer.toString("utf8", 0, length) };
        buffer = buffer.subarray(length);
        length = undefined;
        continue;
      }
      const newline = buffer.indexOf(10);
      if (newline < 0) break;
      const line = buffer.toString("utf8", 0, newline).trim();
      if (/^Content-/i.test(line)) {
        const end = /\r?\n\r?\n/.exec(buffer.toString("latin1", 0, 8192));
        if (!end) {
          if (buffer.length >= 8192) throw Error("Invalid MCP header.");
          break;
        }
        const header = buffer.toString("latin1", 0, end.index);
        const match = /^Content-Length:\s*(\d+)\s*$/im.exec(header);
        if (!match || +match[1] > max || +match[1] < 1) throw Error("Invalid MCP packet length.");
        length = Number(match[1]);
        buffer = buffer.subarray(end.index + end[0].length);
      } else {
        if (newline > max) throw Error("MCP packet too large.");
        buffer = buffer.subarray(newline + 1);
        if (line) yield { framed: false, text: line };
      }
    }
    if (buffer.length > max) throw Error("MCP packet too large.");
  }
  if (length !== undefined || /^Content-/i.test(buffer.toString("ascii", 0, 8))) throw Error("Incomplete MCP packet.");
  if (buffer.toString().trim()) yield { framed: false, text: buffer.toString() };
}

export async function bridgeMcp(io: CliIo, url: string, token: string) {
  const { write, stdin, fail } = streams(io);
  const transport = new StreamableHttpTransport({ url: endpoint(url) + "/mcp",
    headers: { authorization: "Bearer " + token }, fetch: io.fetch });
  let framed = false;
  const pending = new Map<string | number, { framed: boolean; initialize: boolean; done: () => void; wait: Promise<void> }>();
  function output(message: unknown, header: boolean) {
    const json = JSON.stringify(message);
    write(header ? "Content-Length: " + Buffer.byteLength(json) + "\r\n\r\n" + json : json + "\n");
  }
  transport.onError(fail);
  transport.onMessage(reply => {
    const entry = isJsonRpcResponse(reply) && reply.id != null ? pending.get(reply.id) : undefined;
    if (entry && isJsonRpcResponse(reply)) {
      if (entry.initialize && "result" in reply) {
        const protocol = (reply.result as {protocolVersion?: string})?.protocolVersion;
        if (protocol) transport.setProtocolVersion(protocol);
      }
      pending.delete(reply.id!);
      entry.done();
    }
    output(reply, entry?.framed ?? framed);
  });
  await transport.start();
  try {
    for await (const packet of packets(stdin)) {
      framed = packet.framed;
      let message: JsonRpcMessage;
      try { message = parseJsonRpcMessage(JSON.parse(packet.text)); }
      catch (e) {
        output({ jsonrpc: "2.0", id: null, error: e instanceof SyntaxError ?
          { code: -32700, message: "Parse error" } : { code: -32600, message: "Invalid request" } }, framed);
        continue;
      }
      if (!isJsonRpcRequest(message)) {
        await transport.send(message);
        continue;
      }
      const { id, method } = message;
      if (pending.has(id)) throw Error("Duplicate MCP request id.");
      const { promise, resolve } = Promise.withResolvers<void>();
      pending.set(id, { framed, initialize: method === "initialize", done: resolve, wait: promise });
      try {
        await transport.send(message);
        if (method === "initialize") await promise;
      } catch (e) {
        pending.delete(id);
        output({ jsonrpc: "2.0", id, error: { code: -32603, message: "The server could not handle the request." } }, framed);
        throw e;
      }
    }
    await Promise.all([...pending.values()].map(p => p.wait));
  } finally { await transport.close(); }
}
