// PLAN §3. The mounted owner reads native gates and retained history together.
import { test, expect } from "bun:test";
import type { ChatActivity } from "../../src/shared/api";
import { steerOps } from "../../src/turn/rooms/controls";
import { livePress, ownerScope } from "../../src/turn/auth-scope";
import { keepCarriedRun } from "../../src/turn/runs";
import { CHAT, USER, CONNECTION, PRESET, openTurnBed, type TurnBed, type TurnBedOptions } from "./bed";

const scope = {user:USER,chat:CHAT,session:"s"};
const path = "/api/v1/chats/" + CHAT + "/activity";

async function measuredActivity(b: TurnBed) {
  const route = b.app.routes.fix().get("/api/v1/chats/:chat/activity")!.get("GET")!.route;
  if ("raw" in route) throw Error("missing route");
  const token = await b.app.auth.mintSession("web shell");
  const auth = (await b.app.auth.answer("page",token.token,"tcp"))!;
  const read = async (account = auth) => route.handle({auth:account,user:USER,params:{chat:CHAT},
    signal:new AbortController().signal,body:undefined,query:{}});
  await expect(read({...auth,listener:"command"})).rejects.toMatchObject({status:403});
  const start = performance.now();
  const result = await read();
  const elapsed = performance.now() - start;
  expect(elapsed).toBeLessThan(5);
  console.info("Mounted activity handler (ms)",elapsed);
  return result;
}

test("activity includes carried runs without a session, and only a page owner can read them", async () => {
  const b = await openTurnBed({answers:[]});
  try {
    const turns = b.turns, u = turns.store.user(USER);
    await turns.place(USER,CHAT);
    const turn = await b.app.writes.run(async db => {
      const turn = (await u.beginTurn({chat:CHAT,kind:"new"})).id;
      await keepCarriedRun(db,{user:USER,chat:CHAT,turn,released:"A lantern.",saved:null,at:10});
      return turn;
    });
    const result = await measuredActivity(b);
    expect(result).toMatchObject({runs:[{turn,source:"history",state:"ended",session:null}],more:false});
    expect((await b.page("GET",path+"?turn="+turn)).body).toMatchObject({runs:[{turn,session:null}]});
  } finally { await b.close(); }
},30000);

test("a durable job parks before the write and accepts the exact approval only once",async () => {
  const b = await openTurnBed({answers:[
    {actor:"author",calls:[{name:"world_apply",args:{operations:[{op:"pass_time",minutes:30,source:{from:"improvised"}}]}}]},
    {actor:"author",text:"Clock advanced."},
  ]});
  try {
    await b.turns.place(USER,CHAT);
    await b.turns.env.files.write(scope,"RPE.yml",{op:"write",text:"permissions:\n  engine: confirm\njobs:\n  atOnce: 1\n  perDay: 3\n"},"owner");
    const {jobs,live} = b.turns.harness;
    await b.turns.store.projections.ensureReady(USER, CHAT);
    const clock = async () => (await b.turns.store.user(USER).headFor(CHAT,null)).state.world.clock;
    const before = await clock();
    const start = async () => {
      const job = await jobs.start(scope,{agent:"author",brief:"Advance the clock.",for:"scheduled"});
      if ("refused" in job) throw new Error(JSON.stringify(job));
      return job;
    };
    const carried = await b.app.writes.run(async db => {
      const turn = (await b.turns.store.user(USER).beginTurn({chat:CHAT,kind:"new"})).id;
      await keepCarriedRun(db,{user:USER,chat:CHAT,turn,released:"A bell rings.",saved:null,at:10});
      return turn;
    });
    const first = await start();
    expect((await b.composition.rph()!.daemon.catalog.getSession(first.scope.session))?.kind).toBe("job");
    await b.until("job approval",async () => {
      const job = await jobs.get(USER,first.id);
      if (job?.state === "failed") throw Error(job.report);
      return (await live.waiting(USER,CHAT)).find(w => w.run === first.id && w.wait.on === "approval");
    });
    expect(await clock()).toBe(before);
    const second = await start();
    expect(await jobs.dayCount(scope)).toMatchObject({max:3,count:2,window:86400000});
    expect((await jobs.get(USER,second.id))?.state).toBe("queued");
    await jobs.cancel(USER,second.id);
    const body = await measuredActivity(b) as ChatActivity;
    expect(body.runs).toMatchObject([{session:null,turn:carried,source:"history"}]);
    const v = body.active.find(r => r.run === first.id)!;
    expect(v.state).toBe("waiting");
    expect(v.sessions[0].state).toBe("waiting");
    expect(v.pendingApprovals[0].tool).toBe("world_apply");
    const ask = v.asking![0], press = {...v.press,op:"approve-first"};
    const answer = () => b.page("POST","/api/v1/runs/"+v.run+"/agents/"+ask.agent.id+"/answer",
      {press,call:ask.call,question:ask.id,text:"yes",approved:true});
    expect((await answer()).body).toMatchObject({answered:true});
    expect((await answer()).body).toMatchObject({answered:true});
    const finished = await b.until("job end",async () => {
      const job = await jobs.get(USER,first.id);
      return job?.ended && job;
    });
    expect(finished).toMatchObject({state:"done",report:"Clock advanced.",usage:{calls:2}});
    expect((await b.turns.harness.usage.run(USER,first.id)).total.calls).toBe(2);
    expect((await jobs.get(USER,second.id))?.state).toBe("cancelled");
    expect(await clock()).toBe(before+30);
    const third = await start();
    const denied = await b.until("approval target",async () => (await jobs.get(USER,third.id))?.asks?.target);
    const job = (await b.page<ChatActivity>("GET",path)).body.active.find(r => r.run === third.id)!;
    const response = await b.page("POST","/api/v1/jobs/"+third.id+"/answer",{
      question:denied.question,questionRev:denied.questionRev,go:"end",press:{...job.press,op:"deny-third"}});
    expect(response.body).toMatchObject({done:true});
    await b.until("denied job settled",async () => (await jobs.get(USER,third.id))?.ended);
    // Each worker plays the same script. Only the persisted effect
    // distinguishes the approved call from the denied one.
    expect(await clock()).toBe(before+30);
    const refusals = await b.turns.harness.visit(third.scope,async c => {
      const actor = c.getSnapshot().actors.find(a => a.id === "author")!;
      const page = await c.entries({ conversationId:actor.conversationId,limit:10 });
      return page.items.filter(e => e.model?.some(m => m.role === "toolResult" && m.toolName === "world_apply" && m.isError));
    });
    expect(refusals).toHaveLength(1);
    expect(await jobs.start(scope,{agent:"author",brief:"One more."})).toMatchObject({refused:"day-count",max:3,value:3});
  } finally { await b.close(); }
},90000);

test("the Director can answer a question, steer, follow up and stop a standing turn",async () => {
  const b = await openTurnBed({answers:[
    {actor:"author",calls:[{name:"ask_user",args:{question:"Which harbor?"}}]},
    {actor:"author",calls:[{name:"listen",args:{from:"director"}}]},
    {actor:"author",calls:[{name:"listen",args:{from:"director"}}]},
  ]});
  try {
    b.host.send(CHAT,"I board.");
    const done = b.host.generate({chat:CHAT,connection:CONNECTION,preset:PRESET}).catch(() => null);
    const {live} = b.turns.harness;
    await b.until("waiting question",() => live.running(USER).find(v => v.asking?.length));
    const activity = async () => (await b.page<ChatActivity>("GET",path)).body.active[0];
    const view = await activity(), ask = view.asking![0];
    expect(view.pendingQuestions[0].question).toBe("Which harbor?");
    const standing = await b.turns.harness.sessions.standing(USER,CHAT);
    expect(standing.find(a => a.key === "author")).toMatchObject({state:"waiting",waiting:{words:1}});
    const answered = await b.page("POST","/api/v1/runs/"+view.run+"/agents/author/answer",
      {press:{...view.press,op:"which"},question:ask.id,call:ask.call,text:"North"});
    expect(answered.body).toMatchObject({answered:true});
    await b.until("question clear",() => !live.running(USER)[0]?.asking?.length);
    for (const action of ["pause","resume"]) {
      const press = {...(await activity()).press,op:action};
      const res = await b.page("POST","/api/v1/chats/"+CHAT+"/lanes/author/"+action,{press});
      expect(res.body).toMatchObject({done:true});
      expect((await activity()).held).toBe(action === "pause");
    }
    for (const whenBusy of ["steer","followUp"]) {
      const press = {...(await activity()).press,op:whenBusy};
      const res = await b.page("POST","/api/v1/chats/"+CHAT+"/say",{press,to:"author",text:"Next "+whenBusy,whenBusy});
      expect(res.body).toMatchObject({done:true,receipt:{state:"effective"}});
    }
    const press = {...(await activity()).press,op:"stop"};
    expect((await b.page("POST","/api/v1/chats/"+CHAT+"/lanes/author/stop",{press})).body).toMatchObject({done:true});
    await done;
    await b.until("no active author",() => !live.running(USER).length);
  } finally { await b.close(); }
},90000);

test("a job interrupted at restart forks from the selected Pi entry without replaying its brief",async () => {
  const answers: TurnBedOptions["answers"] = [{actor:"author",calls:[{name:"listen",args:{from:"director"}}]}];
  const b = await openTurnBed({answers});
  try {
    const job = await b.turns.harness.jobs.start(scope,{agent:"author",brief:"Wait for a signal.",afterRestart:"interrupted"});
    if ("refused" in job) throw Error(JSON.stringify(job));
    await b.until("Pi listens",async () => (await b.turns.harness.usage.run(USER,job.id)).total.calls > 0);
    const actor = () => b.turns.harness.visit(job.scope,async c => c.getSnapshot().actors.find(a => a.id === "author")!.conversationId);
    const prior = await actor();
    answers.splice(0, answers.length, {actor:"author",text:"Signal received."});
    await b.restart();
    const jobs = b.turns.harness.jobs;
    expect((await jobs.get(USER,job.id))?.state).toBe("interrupted");
    const options = await jobs.resumable(USER,job.id);
    if ("refused" in options) throw Error(JSON.stringify(options));
    expect(options.whole).toBe(true);
    expect(options.points.some(p => p.tools.includes("listen"))).toBe(true);
    expect(await jobs.resume(USER,job.id,{from:-1})).toMatchObject({refused:"point"});
    expect(await actor()).toBe(prior);
    expect(await jobs.resume(USER,job.id,{from:options.points[0].call})).toMatchObject({state:"running"});
    const end = await b.until("resumed job end",async () => {
      const saved = await jobs.get(USER,job.id);
      return saved?.ended && saved;
    });
    expect(end).toMatchObject({state:"done",report:"Signal received."});
    expect(await actor()).not.toBe(prior);
  } finally { await b.close(); }
},90000);

test("only an authorized Assistant thread can answer its live Pi question",async () => {
  const b = await openTurnBed({answers:[{calls:[{name:"ask_user",args:{question:"What color?"}}]},"Green."]});
  try {
    await b.turns.place(USER,CHAT);
    const { id } = await b.composition.rph()!.daemon.catalog.createSession({kind:"assistant",scope:{user:USER,chat:CHAT}});
    const scope = {user:USER,chat:CHAT,session:id};
    await b.turns.harness.visit(scope,async client => {
      await client.submit({text:"Choose a color."});
      const view = await b.until("a live Assistant question",() => b.turns.harness.live.running(USER)
        .find(v => v.what === "talk" && v.scope.session === id && v.asking?.length));
      const ask = view.asking![0], press = {...livePress(view),op:"choose"};
      const action = {kind:"answer" as const,run:view.run,agent:ask.agent.id,call:ask.call,question:ask.id,text:"Green"};
      const ops = steerOps(b.turns), mandate = {...ownerScope(scope).grant,part:id};
      await expect(ops.assistant(USER,{...mandate,part:"different"},action,press)).rejects.toMatchObject({status:403});
      expect(await ops.assistant(USER,mandate,action,press)).toMatchObject({answered:true});
      await b.until("the native answer",() => client.getSnapshot().view.entries.some(e => e.model?.some(m =>
        m.role === "assistant" && m.content.some(c => c.type === "text" && c.text === "Green."))));
    });
  } finally { await b.close(); }
},60000);

test("restarting reattaches a scheduled job to its original question",async () => {
  const answers: TurnBedOptions["answers"] = [{actor:"author",calls:[{name:"ask_user",args:{question:"Where?"}}]}];
  const b = await openTurnBed({answers});
  try {
    const job = await b.turns.harness.jobs.start(scope,{agent:"author",brief:"Ask for the destination.",for:"scheduled"});
    if ("refused" in job) throw Error(JSON.stringify(job));
    const pending = () => b.turns.harness.live.running(USER).find(v => v.run === job.id && v.asking?.length);
    const first = await b.until("initial question",pending);
    answers.splice(0,answers.length,{actor:"author",text:"Northward."});
    await b.restart();
    const again = await b.until("restored question",pending);
    expect(again.asking).toEqual(first.asking);
    const ask = again.asking![0];
    const answer = await b.page("POST","/api/v1/runs/"+job.id+"/agents/author/answer",
      {press:{...livePress(again),op:"choose-north"},question:ask.id,call:ask.call,text:"North"});
    expect(answer.body).toMatchObject({answered:true});
    const result = await b.until("settlement",async () => {
      const saved = await b.turns.harness.jobs.get(USER,job.id);
      return saved?.ended && saved;
    });
    expect(result).toMatchObject({state:"done",report:"Northward.",usage:{calls:2}});
  } finally { await b.close(); }
},90000);
