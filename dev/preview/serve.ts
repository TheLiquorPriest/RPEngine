// Serves the preview of RPE's pages (src/ui/) against a stand-in RPE (ui/mock-rpe.ts) that answers
// `/api/v1/` and plays an invented recorded turn on the live socket.
// Run with the embedded Bun: `bun dev/preview/serve.ts [port]`. Nothing is written to dist/.
// - `/ui/` (where `/` leads): the web shell, built from src/ui/index.html as RPE serves it. Sign in once
//   with any token in its field, then e.g. `/ui/#/chats/chat-calder/live`.
// - `/ui-drawer`: the extension shell in the fake Lumiverse page (index.html, ui/drawer-main.ts has its parameters).
// - `/preview/…`: the stand-in's controls (ui/mock-rpe.ts lists them).

import type { BuildArtifact } from "bun";
import { installHistoryLines } from "../../src/iface/history-lines";
import { shippedTexts } from "../../src/iface/texts";
import { type PreviewSocket, previewControl, rpeAnswer, rpeSockets } from "./ui/mock-rpe";

const port = Number(process.argv[2] ?? 7891);
const dir = import.meta.dir;

// The stand-in plays the engine's own code (the Play page's state), which says its words as a server's threads do, from the shipped guidance.
await installHistoryLines(shippedTexts());

/** The web shell's files from its last build, by name: its page, then the script the page names. */
const webShell = new Map<string, BuildArtifact>();

async function buildWebShell(): Promise<Response | null> {
  const build = await Bun.build({ entrypoints: [`${dir}/../../src/ui/index.html`], target: "browser", define: { "process.env.LRE_BUILD_ID": JSON.stringify("preview") }, sourcemap: "inline" });
  if (!build.success) return new Response(build.logs.map(String).join("\n"), { status: 500 });
  webShell.clear();
  for (const output of build.outputs) webShell.set(output.path.replace(/^\.\//, ""), output);
  return null;
}

Bun.serve<PreviewSocket>({
  port,
  hostname: "127.0.0.1",
  websocket: rpeSockets,
  async fetch(request, server) {
    const { pathname } = new URL(request.url);
    const widget = /^\/api\/v1\/spindle\/[^/]+\/frontend\/widget$/.test(pathname);
    if (!widget && pathname.startsWith("/api/v1/")) return rpeAnswer(request, server);
    if (pathname.startsWith("/preview/")) return previewControl(new URL(request.url));
    if (pathname === "/" || pathname === "/ui") return Response.redirect("/ui/", 308);
    if (pathname.startsWith("/ui/")) {
      const name = pathname.slice("/ui/".length) || "index.html";
      if (name === "index.html") {
        const failed = await buildWebShell();
        if (failed !== null) return failed;
      }
      const file = webShell.get(name);
      return file === undefined ? new Response("not found", { status: 404 }) : new Response(file, { headers: { "content-type": file.type } });
    }
    if (pathname === "/ui-drawer") return new Response(Bun.file(`${dir}/index.html`), { headers: { "content-type": "text/html" } });
    if (widget || pathname === "/ui-drawer.js") {
      const build = await Bun.build({ entrypoints: [widget ? `${dir}/../../src/ui/kept/chunk.ts` : `${dir}/ui/drawer-main.ts`], target: "browser", define: { "process.env.LRE_BUILD_ID": JSON.stringify("preview") }, sourcemap: "inline" });
      if (!build.success) return new Response(build.logs.map(String).join("\n"), { status: 500 });
      const output = build.outputs[0];
      if (!output) return new Response("no output", { status: 500 });
      return new Response(await output.text(), { headers: { "content-type": "text/javascript" } });
    }
    return new Response("not found", { status: 404 });
  },
});

console.log(`LumiRPEngine preview on http://127.0.0.1:${port}/`);
