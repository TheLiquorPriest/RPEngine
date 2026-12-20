// API §§2–3, 6–8, 12.2 and 12.4. Headless Studio uses the HTTP contract
// with a real seat. Offline authoring dispatches to the same metered workers.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ALL_FIRST_PARTY_BLUEPRINTS, blueprintSandboxOp, mountBlueprintOp, topologicalRanks,
  validateBlueprintOp, validateViewSpec, type BlueprintBundle, type Scenario } from "../../blueprints";
import { ensureRpeV5Schema } from "../../kernel/ddl";
import { commitKernelMutation, createWorld } from "../../kernel/cow";
import { kernelValidators } from "../../kernel/types";
import { KernelSupervisor } from "../../supervisor";
import { ownerKey } from "../auth";
import { apiClient, flags, HttpError, segment, streams, Usage, writeDownload, type ApiClient, type CliIo } from "./io";
import { localPg, startServer } from "./local";
import { bridgeMcp } from "./mcp";

// Worker entry points import the operation's declaring module, including
// when the distribution bundles the CLI and the operations into one file.
export { blueprintSandboxOp, mountBlueprintOp, validateBlueprintOp };
export { apiActor, apiTerminal } from "../server/operations";
export { turnScene } from "../server/history";
export { branchBaseSnapshot, fitVaultImage, solveActorSensoryEnvelope, solveSensoryEnvelope,
  runOfflineV4Migration, importLorebooksToWiki, crystallizeLegacyMinds } from "../../kernel";
export { editWikiArticleOp, previewWorldUpgradeOp, applyWorldUpgradeOp } from "../../wiki";
export { commitBlueprintEvolutionOp, configureBlueprintOp, draftBlueprintChangeOp, executeBlueprintGuestOp,
  invokeBlueprintVerbOp, mountFirstPartyOp, previewBlueprintEvolutionOp, seedBlueprintFromFrictionOp } from "../../blueprints";
export type { CliIo } from "./io";

const help = [
  "Usage: lumirpengine <command> [--offline --data <folder>] [--json]",
  "  status | worlds | world [list | export <world> [--out <file>] | import <file>]",
  "  chronicle read [--cursor <cursor>] [--limit <n>] | read --turn <n> --left <take> --right <take>",
  "  chronicle send [text] [--head <n>] | swipe <turn> [--mode another_telling|afresh] [--feedback <text>]",
  "  chronicle revise <turn> [instructions] [--beat <n>] [--preview]",
  "  chronicle export [--format markdown|epub|json] [--from <n>] [--to <n>] [--out <file>]",
  "  search <query> | wiki get <slug> | wiki put <slug> [text] [--title <title>] | wiki simulate-activation [text]",
  "  blueprint validate|test|sandbox <file> | playtest <scenario.json>",
  "  mcp | version | help",
  "Use RPE_URL and RPE_TOKEN. Select a story with --world <world> --branch <branch> --seat <seat>.",
  "For send, revise, wiki put or simulate-activation, pipe text or pass --input <JSON file>.",
  "A Blueprint scenario contains bundle, optional peers, opening entities, ticks, seed and expect. A playtest contains",
  "steps with method, path relative to /api/v1, optional body and expect (a subset of the JSON response).",
].join("\n");

function verify(value: unknown, expected: unknown, path = "result") {
  if (Object.is(value,expected)) return;
  if (value && expected && typeof value === "object" && typeof expected === "object" &&
    Array.isArray(expected) === Array.isArray(value) &&
    (!Array.isArray(expected) || Array.isArray(value) && expected.length === value.length)) {
    for (const [k,item] of Object.entries(expected)) {
      if (!Object.hasOwn(value,k)) throw Error("Missing " + path + "." + k);
      verify((value as Record<string,unknown>)[k],item,path + "." + k);
    }
    return;
  }
  throw Error("Assertion failed at " + path);
}
async function blueprint(mode: string, path: string) {
  const input = await Bun.file(path).json();
  if (mode === "validate" && input?.hostSlot && !input.bundle) {
    const doc = validateViewSpec(input);
    if (!doc.ok) throw Error(doc.errors.join(" "));
    return {valid:true,hostSlot:doc.value.hostSlot};
  }
  const bundle: BlueprintBundle = input.bundle ?? input;
  const peers: BlueprintBundle[] = input.peers ?? [];
  const byId = new Map(ALL_FIRST_PARTY_BLUEPRINTS.map(b => [b.id,b]));
  for (const peer of peers) byId.set(peer.id,peer);
  const dependencies: BlueprintBundle[] = [];
  const visited = new Set<string>();
  function visit(item: BlueprintBundle) {
    for (const key of item.dependencies ?? []) {
      if (visited.has(key)) continue;
      const found = byId.get(key);
      if (!found) throw Error("Missing Blueprint dependency " + key);
      visited.add(key);
      visit(found);
      dependencies.push(found);
    }
  }
  visit(bundle);
  const ranks = topologicalRanks([...dependencies,bundle]);
  dependencies.sort((a,b) => ranks.get(a.id)! - ranks.get(b.id)!);
  const workerUrl = new URL("./workers/blueprint-worker-entry.js",import.meta.url);
  await using supervisor = new KernelSupervisor(import.meta.url.endsWith(".ts") ? {} : { blueprint:{workerUrl} });
  const result = await supervisor.dispatch(validateBlueprintOp,{bundle,peers:dependencies});
  if (mode === "validate") return result;
  const dir = await mkdtemp(join(tmpdir(),"rpe-blueprint-"));
  try {
    const pg = await localPg(dir);
    try {
      await ensureRpeV5Schema(pg.sql);
      const scope = { worldId:"sandbox",branchId:"rehearsal",actorSeat:"author",connectionUrl:pg.connectionUrl };
      await createWorld(pg.sql,{...scope,title:"Blueprint rehearsal",rphSessionId:"rehearsal",initialClockMs:0});
      if (input.entities !== undefined) {
        if (!Array.isArray(input.entities) || !input.entities.every((e:unknown) => kernelValidators.kernelEntity.check(e)))
          throw Error("Supply the opening entities as an array of kernel entities.");
        if (input.entities.length) await commitKernelMutation(pg.sql,{...scope,opKind:"opening",
          expectedHeadSeq:0,entities:input.entities});
      }
      for (const peer of dependencies) await supervisor.dispatch(mountBlueprintOp,{...scope,bundle:peer});
      const scenarios = mode === "test" && input.tests !== undefined ? input.tests : [input];
      if (!Array.isArray(scenarios) || scenarios.length === 0) throw Error("Supply a test scenario.");
      const runs = [];
      for (const trial of scenarios) {
        const ticks: Scenario["ticks"] = trial.ticks ?? [{}];
        const run = await supervisor.dispatch(blueprintSandboxOp,{...scope,bundle,ticks,seed:BigInt(trial.seed ?? 0),
          ...trial.entityIds && {entityIds:trial.entityIds}});
        if (run.fault) throw Error(JSON.stringify(run.fault));
        if (Object.hasOwn(trial,"expect")) verify(run,trial.expect);
        runs.push(run);
      }
      return { valid:result.valid,runs };
    } finally { await pg.close(); }
  } finally { await rm(dir,{force:true,recursive:true}); }
}

function parse(argv: string[]) {
  const { value, args, has } = flags(argv, ["data","world","branch","seat","cursor","limit","out","head","turn",
    "mode","feedback","beat","format","from","to","title","input","left","right"], ["offline","json","preview"]);
  const [cmd,sub,...params] = args;
  const op = cmd === "worlds" ? "list" : sub ?? (cmd === "world" ? "list" : cmd === "chronicle" ? "read" : "");
  if (has("offline") && !value.data || value.data && !has("offline")) throw new Usage("Use --offline with --data <folder>.");
  const scopes = ["world","branch","seat"];
  const allowed = ["offline","data","json"];
  if (["search","wiki","chronicle"].includes(cmd)) allowed.push(...scopes);
  if (cmd === "chronicle") {
    if (op === "read") allowed.push("cursor","limit","turn","left","right");
    if (op === "export") allowed.push("format","out","from","to");
    if (op === "send") allowed.push("head","input");
    if (["swipe","revise"].includes(op)) allowed.push("turn","head","input",
      ...op === "swipe" ? ["mode","feedback"] : ["beat","preview"]);
  }
  if (cmd === "wiki" && op === "put") allowed.push("title","input");
  if (cmd === "wiki" && op === "simulate-activation") allowed.push("input");
  if (cmd === "world" && op === "export") allowed.push("out");
  if (cmd === "worlds" || cmd === "world" && op === "list") allowed.push("cursor","limit");
  if (Object.keys(value).some(k => !allowed.includes(k))) throw new Usage(help);
  if (cmd === "chronicle" && ["swipe","revise"].includes(op)) value.turn ??= params.shift();
  for (const key of ["limit","head","turn","beat","from","to"]) {
    const raw = value[key];
    if (raw && (!/^\d+$/.test(raw) || !Number.isSafeInteger(+raw))) throw new Usage(help);
  }
  const noExtraText = !params.length || !value.input;
  function validArguments() {
    switch (cmd) {
      case "worlds": case "status": case "mcp": return args.length === 1;
      case "world":
        if (op === "list") return !params.length;
        return ["export","import"].includes(op) && params.length === 1;
      case "blueprint": return ["validate","test","sandbox"].includes(op) && params.length === 1;
      case "playtest": case "search": return args.length === 2 && !!sub.trim();
      case "wiki":
        if (op === "get") return params.length === 1;
        if (op === "put") return params.length >= 1 && (!value.input || params.length === 1);
        return op === "simulate-activation" && noExtraText;
      case "chronicle":
        if (op === "read") {
          if (value.turn || value.left || value.right) return !params.length && !value.limit && !value.cursor &&
            Number(value.turn) > 0 && value.left && value.right;
          return !params.length;
        }
        if (op === "export") return !params.length && ["markdown","epub","json"].includes(value.format ?? "markdown");
        if (op === "send") return noExtraText;
        if (!(Number(value.turn) > 0)) return false;
        if (op === "swipe") return !params.length && ["another_telling","afresh"].includes(value.mode ?? "another_telling");
        return op === "revise" && noExtraText;
      default: return false;
    }
  }
  if (!validArguments()) throw new Usage(help);
  return {cmd,op,params,value,has};
}
type Parsed = ReturnType<typeof parse>;
const parked = (v: {status?:string;approvalRequired?:boolean} | undefined) =>
  v?.approvalRequired || v?.status === "pending" || v?.status === "approval_required" || v?.status === "parked";

async function rehearse(client: ApiClient, file: string) {
  const { steps } = await Bun.file(file).json();
  if (!Array.isArray(steps) || !steps.length) throw new Usage("A playtest needs steps.");
  for (const step of steps) {
    if (!step || typeof step.path !== "string" || !step.path.startsWith("/") || !Object.hasOwn(step,"expect") ||
      !["GET","POST","PATCH","PUT","DELETE"].includes(step.method ?? "GET")) throw new Usage("Invalid playtest step.");
  }
  let count = 0;
  for (const step of steps) {
    const reply = await client.json(step.path,step.method,step.body);
    if (parked(reply)) return reply;
    verify(reply,step.expect,"steps." + count++);
  }
  return {passed:count};
}

async function execute({cmd,op,params,value:v,has}: Parsed, client: ApiClient, io: ReturnType<typeof streams>) {
  const {env,input} = io;
  function query(keys: Record<string,string|undefined>) {
    const search = new URLSearchParams();
    for (const [key,value] of Object.entries(keys)) if (value !== undefined) search.set(key,value);
    return search.size ? "?" + search : "";
  }
  const paging = query({cursor:v.cursor,limit:v.limit});
  if (cmd === "status") return client.json("/status");
  if (cmd === "playtest") return rehearse(client,op);
  if (cmd === "world" || cmd === "worlds") {
    if (op === "list") return client.json("/worlds" + paging);
    if (op === "import") return client.json("/worlds/import","POST",Bun.file(params[0]));
    const res = await client.request("/worlds/" + segment(params[0]) + "/export");
    return writeDownload(res,resolve(v.out ?? segment(params[0]) + ".rpe-world"));
  }
  async function onlyWorld() {
    const list = await client.json("/worlds?limit=2");
    const items = Array.isArray(list) ? list : list.items;
    if (items?.length !== 1) throw new Usage("Select a story with --world.");
    return items[0].worldId;
  }
  const world = v.world || env.RPE_WORLD || await onlyWorld();
  const base = "/worlds/" + segment(world) + "/branches/" + segment(v.branch ?? env.RPE_BRANCH ?? "main");
  const seat = v.seat ?? env.RPE_SEAT;
  const lens = seat ? {lens:"character",characterSeatId:seat} : {};
  if (cmd === "search") return client.json(base + "/search","POST",{query:op,...lens});
  const data = v.input ? await Bun.file(v.input).json() : {};
  if (data === null || typeof data !== "object" || Array.isArray(data)) throw new Usage("Supply a JSON object.");
  const text = async (args:string[]) => args.length ? args.join(" ") : await input();
  if (cmd === "wiki") {
    if (op === "simulate-activation") return client.json(base + "/wiki/simulate-activation","POST",
      v.input ? data : { sampleText:await text(params) });
    const collection = base + "/wiki/articles", article = collection + "/" + segment(params[0]);
    if (op === "get") return client.json(article + query(lens));
    const body = { ...v.input ? data : { markdownTemplate:await text(params.slice(1)) }, ...v.title && {title:v.title} };
    const existing = await client.json(article).then(() => true, e => {
      if (!(e instanceof HttpError) || e.status !== 404) throw e;
      return false;
    });
    return existing ? client.json(article,"PATCH",body) :
      client.json(collection,"POST",{title:params[0],...body,slug:params[0]});
  }
  if (op === "read" && v.turn)
    return client.json(base + "/turns/" + v.turn + "/takes/compare" + query({left:v.left,right:v.right}));
  if (op === "read") return client.json(base + "/chronicle" + paging);
  if (op === "export") {
    const format = v.format ?? "markdown";
    const path = base + "/chronicle/export" + query({format,fromTurnSeq:v.from,toTurnSeq:v.to});
    return writeDownload(await client.request(path),resolve(v.out ?? "chronicle." + (format === "markdown" ? "md" : format)));
  }
  const expectedHeadSeq = v.head ? Number(v.head) : data.expectedHeadSeq ?? (await client.json(base + "/chronicle?limit=1")).headSeq;
  const body = { ...data,expectedHeadSeq };
  if (op === "send") return client.json(base + "/turns/send","POST",v.input ? body : {...body,rawInput:await text(params)});
  const path = base + "/turns/" + v.turn + "/" + op;
  if (op === "swipe") return client.json(path,"POST",{...body,mode:v.mode ?? data.mode ?? "another_telling",feedback:v.feedback ?? data.feedback});
  return client.json(path,"POST",{...body,...!v.input && {instructions:await text(params)},
    ...v.beat && {fromBeatIndex:Number(v.beat)},...has("preview") && {previewOnly:true}});
}

export async function runLumirpengineCli(argv:string[],io:CliIo = {}): Promise<number> {
  const out = streams(io);
  const {env,print} = out;
  let local: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    if (argv.length === 1 && ["version","--version","help","--help"].includes(argv[0])) {
      print(argv[0].endsWith("version") ? "lumirpengine " + (process.env.LRE_BUILD_ID ?? "dev") : help);
      return 0;
    }
    const parsed = parse(argv);
    const {cmd,op,params,value,has} = parsed;
    if (cmd === "blueprint") { print(await blueprint(op,params[0]),has("json")); return 0; }
    let url = env.RPE_URL || "http://127.0.0.1:7891", token = env.RPE_TOKEN;
    try {
      if (has("offline")) {
        const dataDir = out.data(value.data);
        local = await startServer({dataDir,port:0,databaseUrl:""});
        url = local.url;
        token = await ownerKey(dataDir);
      }
      if (cmd === "mcp") {
        if (!token) throw new Usage("Set RPE_TOKEN to an MCP grant.");
        await bridgeMcp(io,url,token);
        return 0;
      }
      const result = await execute(parsed,apiClient(io,url,token,value.seat ?? env.RPE_SEAT),out);
      print(result,has("json"));
      return parked(result) ? 2 : result?.ok === false || result?.ready === false ? 3 : 0;
    } finally { await local?.close(); }
  } catch (e) { out.fail(e); return 3; }
}
if (Bun.isMainThread && import.meta.main && /lumirpengine(?:-cli)?\.[jt]s$/.test(import.meta.path))
  process.exitCode = await runLumirpengineCli(process.argv.slice(2));
