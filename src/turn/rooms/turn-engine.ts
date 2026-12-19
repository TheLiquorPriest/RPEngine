// PLAN §§1–3, W5. Observe only the Pi submission this caller owns. The
// worker runs the workflow, tools and retries. A released draft and a model's
// private final message are different outputs.
import type { SessionClient, SessionSnapshot } from "rp-harness/client";
import { isRecord } from "../../shared/json";
import type { Actor, Company } from "./company";

type Workflow = Parameters<SessionClient["setWorkflow"]>[0];
type Obligation = NonNullable<Workflow["required"]>[number];
type Live = {
  run?: { inputs: number[]; taskId: number };
  runFailure?: { inputs: number[]; reason: string; detail?: string };
  generation?: { message?: { content: { type: string; text?: string; thinking?: string }[] } };
};

function condition(when: unknown): Obligation["when"] {
  if (when === undefined) return;
  if (isRecord(when)) {
    const { field, op, value } = when;
    if (typeof field === "string" && (op === "gt" || op === "gte" || op === "eq" || op === "lt" || op === "lte") &&
        (typeof value === "string" || typeof value === "number" || typeof value === "boolean")) return { field, op, value };
  }
  throw new Error("invalid_contract_condition");
}

export function obligations(header: Record<string, unknown>): Obligation[] {
  if (header.contracts === undefined) return [];
  if (!isRecord(header.contracts) || !Array.isArray(header.contracts.uses)) throw new Error("invalid_contracts");
  return header.contracts.uses.map(use => {
    if (!isRecord(use) || typeof use.id !== "string" || typeof use.definition !== "string" ||
        (use.before !== undefined && (!Array.isArray(use.before) || !use.before.every(name => typeof name === "string"))))
      throw new Error("invalid_contract_use");
    return { id: use.id, kind: use.definition, mustLock: use.require === "locked",
      before: use.before, when: condition(use.when) };
  });
}

export type Stretch = {
  actor: Actor;
  requestId: string;
  text?: string;
  signal: AbortSignal;
  workflow?: Workflow;
  recover?: boolean;
  leaveRunning?: () => boolean;
  onCall?: (message: import("./session-state").PiReply, entry: number) => void;
  reasoning?: (text: string) => void;
  admitted?: (receipt: { id: number; conversationId: number }) => Promise<void>;
};

export async function stretch(company: Company, ask: Stretch) {
  ask.signal.throwIfAborted();
  const client = await company.conversation(ask.actor);
  try {
    if (ask.workflow) await client.setWorkflow(ask.workflow);
    return await follow(company, client, ask);
  } finally { await client.close(); }
}

async function follow(company: Company, client: SessionClient, ask: Stretch) {
  const { signal, requestId } = ask;
  let cursor = ask.recover ? 0 : Number(client.getSnapshot().view.entries.at(-1)?.id ?? 0);
  let paused = false;
  let receipt: number | undefined;
  let task: number | undefined;
  let thinking = "";
  let answer: { text: string; entryId: number } | undefined;
  let failed: string | undefined;
  let stopped: Promise<boolean> | undefined;
  const result = Promise.withResolvers<{ text: string; entryId: number }>();
  function abort() {
    if (receipt !== undefined && !ask.leaveRunning?.()) stopped ??= client.abort({ submissionId: receipt });
    result.reject(signal.reason);
  }
  function reason(text: string) {
    if (text && text !== thinking) ask.reasoning?.(text.startsWith(thinking) ? text.slice(thinking.length) : text);
    thinking = text;
  }
  function inspect(snapshot: SessionSnapshot) {
    if (paused || receipt === undefined || signal.aborted) return;
    if (snapshot.status === "failed") return result.reject(new Error("story_worker_disconnected"));
    const live = (snapshot.view.docs["pi.live"] ?? {}) as Live;
    if (live.runFailure?.inputs.includes(receipt))
      return result.reject(new Error(live.runFailure.detail || live.runFailure.reason));
    if (live.run?.inputs.includes(receipt)) task = live.run.taskId;
    for (const entry of snapshot.view.entries) {
      if (entry.id <= cursor) continue;
      cursor = entry.id;
      if (entry.kind !== "pi.assistant" || (task !== undefined && entry.byTaskId !== task)) continue;
      const message = entry.model?.find(m => m.role === "assistant");
      if (!message) continue;
      ask.onCall?.(message,entry.id);
      if (paused || signal.aborted) return;
      reason(message.content.map(b => b.type === "thinking" ? b.thinking : "").join(""));
      thinking = "";
      if (message.stopReason === "error" || message.stopReason === "aborted") {
        failed = message.errorMessage || message.stopReason;
        continue;
      }
      failed = undefined;
      if (!message.content.some(b => b.type === "toolCall"))
        answer = { entryId: entry.id, text: message.content.map(b => b.type === "text" ? b.text : "").join("") };
    }
    if (live.run && live.run.taskId === task) {
      const blocks = live.generation?.message?.content;
      if (blocks) reason(blocks.map(b => b.type === "thinking" ? b.thinking : "").join(""));
    } else if (answer) result.resolve(answer);
    else if (failed && !live.run) result.reject(new Error(failed));
  }
  const observe = () => {
    try { inspect(client.getSnapshot()); }
    catch (error) { result.reject(error); }
  };
  const detach = client.subscribe(observe);
  try {
    signal.throwIfAborted();
    const submission = await (ask.text === undefined ? client.continueRun({ requestId }) :
      client.submit({ requestId, text: ask.text, whenBusy: "reject", onAbort: "withdraw" }));
    receipt = submission.id;
    company.stretches.set(ask.actor, {
      get paused() { return paused; },
      async control(action) {
        if (action === "resume") {
          if (!paused || signal.aborted) return false;
          cursor = client.getSnapshot().view.entries.at(-1)?.id ?? cursor;
          const next = await client.continueRun({});
          receipt = next.id;
          task = failed = answer = undefined;
          paused = false;
          if (signal.aborted) abort();
          else observe();
          return true;
        }
        if (action === "stop") {
          // A lane stop covers the whole conversation, including a steer
          // admitted after this stretch's original submission.
          if (!paused && !await client.abort({})) return false;
          result.reject(new Error("stopped"));
          return true;
        }
        if (paused) return false;
        paused = true;
        try { return paused = await client.abort({}); }
        catch (error) { paused = false; throw error; }
        finally { if (!paused) observe(); }
      },
    });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    else observe();
    const [completed] = await Promise.all([result.promise, ask.admitted?.(submission)]);
    return { ...completed, ...submission };
  } catch (error) {
    if (receipt !== undefined && !stopped && !ask.leaveRunning?.()) stopped = client.abort({ submissionId: receipt });
    throw error;
  } finally {
    company.stretches.delete(ask.actor);
    detach();
    signal.removeEventListener("abort", abort);
    await stopped;
  }
}

import type { TaggedTurn } from "../../adapter/lumiverse/provider";
import type { ReplyStream } from "../../adapter/lumiverse/stream";
import type { Turns } from "../lane";
import type { RphService } from "../rph/service";
import { scanMark } from "../../lore";
import { maskWorldInfoScanExclusions, scannedSteps, scanSettingsOf, SCAN_SETTING } from "../scan";
import { generationStart, seenOf } from "../start";
import { type Run } from "../runs";
import { prefillOf, promptOf, summarizedOf, textOf } from "../request";
import { requestText } from "../requests";
import { globalConfig, turnSettings } from "../settings";
import { renderTurnStart } from "../turn-start";
import { COMPANY, companyId, openCompany } from "./company";
import { Story } from "./story";

type Input = { now():number; turns: Turns; host: RphService; tagged: TaggedTurn; out: ReplyStream; signal: AbortSignal;
  stopping: AbortSignal; reads: import("../../adapter/lumiverse/reads").LumiverseReads;
  path(): ReturnType<Input["reads"]["path"]>;
  admitted(): void; resume?: { turn: string; base: string; lead:string; options:import("../../app/host-contracts").ResumeOptions; say?: string } };

export async function playStory({ turns, host, now, tagged, reads, path, out, signal, stopping, admitted, resume }: Input) {
  const { tag } = tagged, { user, chat, generation, kind } = tag;
  const { app, store, writes, runs, ledger } = turns;
  const received = now();
  const session = companyId(tag);
  const scope = { user, chat, session };
  const preparing = AbortSignal.any([signal, stopping]);
  preparing.throwIfAborted();
  await turns.place(user, chat);
  const settings = await turnSettings(turns.files, scope, app.log);
  const lead = COMPANY.find(id => id === (resume?.lead ?? settings.lead));
  if (!lead) throw new Error("missing_turn_lead");
  if (!resume) await turns.nextMessage.gate(user, chat, settings.onNextMessage, preparing);
  await Promise.all(runs.ofChat(user, chat).map(r => r.over));
  preparing.throwIfAborted();
  const steps = await path();
  if (!steps) throw new Error("missing_chat");
  const userStore = store.user(user);
  const start = resume ? null : await generationStart(userStore, chat, seenOf(steps), tag);
  const target = kind === "impersonate" ? null : tag.target.message;
  const { messages, left } = promptOf(tagged.prompt, false);
  const prompt = messages.map(textOf).join("\n\n");
  const lastUser = messages.findLast(m => m.role === "user");
  const base = resume ? resume.base : kind === "continue" && target ?
    (await reads.messagesById(chat, [target]))[0]?.text ?? "" : prefillOf(tagged, messages) ?? "";
  const over = Promise.withResolvers<void>();
  const stop = new AbortController();
  const running = AbortSignal.any([stop.signal, stopping]);
  const abort = () => stop.abort(signal.reason);
  const attempts = (kind === "swipe" || kind === "regenerate") && target
    ? (await app.db.all<{ id: string }>('SELECT id FROM turn WHERE "user" = $1 AND chat = $2 AND message = $3', [user, chat, target])).map(r => r.id)
    : null;
  const claimed = resume || kind === "continue"
    ? []
    : await turns.requests.forTurn(user, chat, attempts);
  const run = await writes.run(async db => {
    preparing.throwIfAborted();
    const begun = start ? await userStore.beginTurn({ chat, kind, generation, on: start.node }) : await userStore.turn(resume!.turn);
    if (!begun || begun.chat !== chat || begun.status === "dropped") throw new Error("turn_missing");
    const turn = begun.id;
    const id = crypto.randomUUID();
    const run: Run = {
      ...scope, id, turn, generation, target, lead, kind: resume ? "resume" : kind, traceRun: id,
      swipe: target === null && kind !== "continue" ? null : tag.target.swipe,
      status: "running", received, started: now(), firstWord: null, released: null, finished: null,
      ended: null, intent: null, thinking: [], withoutIntent: false, intake: null, wait: null, folder: null,
      usage: null, lookups: { searches: 0, reads: 0 }, reply: "", progress: [], error: null, stoppedBy: null,
      lastText: false, notGiven: left, base, saved: null, settled: null, held: !resume && kind === "continue" ? turn : null, mark: null, intentRecord: null,
      lvConnection: tag.connection, stop, over: over.promise, firstCall: null, leadCall: { failed: null, open: null },
    };
    if (!resume) {
      if (claimed.length) await turns.requests.tell(db, user, claimed.map(r => r.id), turn);
      await turns.prompts.keep(db, { user, turn, chat, layout: tagged.layout, prompt: tagged.prompt.map(({ role, content }) => ({ role, content })),
        lore: tagged.lore, cut: tagged.cut, summarized: summarizedOf(tag, steps), speaker: tag.speaker.id, persona: tag.persona, at: received });
      await ledger.beginTurn(db, { ...scope, turn, message: { text: lastUser ? textOf(lastUser) : null,
        id: null, kind, whole: tagged.whole === true, speaker: tag.speaker.name ?? tag.speaker.id, target, swipe: run.swipe,
        workflow: null, feedback: tagged.feedback?.found === "separated" ? tagged.feedback.text : null, received } });
    }
    await db.run(
      'INSERT INTO turn_ledger_meta("user", turn, kind, key, value) VALUES ($1, $2, \'lead\', \'actor\', $3) ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value',
      [user, turn, lead],
    );
    await runs.put(db, run);
    runs.hold(run);
    return run;
  }, "admitting a company turn", preparing);
  app.live.publish(chat, { kind:"trace", data:{ run:run.id, scope:{ ...scope,turn:run.turn },
    seq:1, at:run.started ?? received, event:{kind:"run_started",run:"turn",lead} } });
  if (claimed.length) turns.requests.changed(user, chat);
  signal.addEventListener("abort", abort, { once: true });
  let company: Company | undefined;
  const release = async (text: string, end: boolean) => {
    running.throwIfAborted();
    run.firstWord ??= now();
    if (run.released === null) {
      run.released = run.firstWord;
      app.live.publish(chat, { kind: "released", data: { run: run.id, at: run.released } });
    }
    run.reply += text;
    if (end) {
      run.finished = now();
      ledger.captureReleaseWatermark(user,run.turn,run.finished);
      const points = await Promise.all((company?.session.getSnapshot().actors ?? [])
        .filter(a => !["author","narrator","referee","lead"].includes(a.id)).map(async a => {
          const child = await company!.session.openChild(a.conversationId);
          try { return {actor:a.id,conversationId:a.conversationId,entryId:child.getSnapshot().view.entries.at(-1)?.id}; }
          finally { await child.close(); }
        }));
      await writes.run(async db => {
        for (const point of points) if (point.entryId) await db.run(
          'INSERT INTO turn_ledger_meta("user", turn, kind, key, value) VALUES ($1, $2, \'release_point\', $3, $4) ON CONFLICT ("user", turn, kind, key) DO NOTHING',
          [user, run.turn, point.actor, JSON.stringify(point)],
        );
      }, "keeping pre-release standing points", running);
    }
    await writes.run(async db => {
      await runs.put(db, run);
      await db.run('UPDATE turn_ledger SET released_at=$1 WHERE "user"=$2 AND turn=$3', [run.released, user, run.turn]);
    }, "recording the released draft", running);
    running.throwIfAborted();
    app.live.publish(chat,{kind:"delta",data:{run:run.id,agent:lead,call:run.usage?.calls ?? 0,text,at:now()}});
    app.live.publish(chat,{kind:"reply",data:{run:run.id,from:run.reply.length-text.length,text}});
    out.content(text);
    if (end) {
      signal.removeEventListener("abort", abort);
      out.finish();
      admitted();
    }
  };
  try {
    if (signal.aborted) abort();
    running.throwIfAborted();
    company = await openCompany(host, scope);
    if (start) {
      const fork = await turns.env.store.get({user}, "fork/" + chat);
      const parent = start.at?.turn;
      if (fork || kind === "swipe" || kind === "regenerate") {
        const points = parent ? await app.db.all<{ key: Actor; value: string }>(
          'SELECT key, value FROM turn_ledger_meta WHERE "user"=$1 AND turn=$2 AND kind=\'company\'',
          [user, parent],
        ) : [];
        await company.branch(new Map(points.map(p => [p.key, JSON.parse(p.value)])));
        if (fork) await turns.env.store.delete({user},"fork/" + chat);
      }
      const correction = await turns.env.store.get({user},"correct/" + chat);
      const edge = tagged.cut.trimmed?.to.index ?? (tagged.cut.keep ? tagged.cut.keep.index - 1 : -1);
      const edited = correction ? start.messages.find(m => m.id === correction)?.index ?? 0 : Infinity;
      const before = start.messages.findLast(m => m.turn && m.index < edited)?.turn;
      const cut = start.messages.findLast(m => m.turn && m.index <= edge);
      if (correction || cut) {
        for (const { id, conversationId } of company.session.getSnapshot().actors) {
          if (id === "lead") continue;
          const actor = id as Actor, child = await company.session.openChild(conversationId);
          try {
            const { items } = child.getSnapshot().contextInventory;
            const point = async (turn?: string | null) => {
              if (!turn) return 0;
              const row = await app.db.get<{ value: string }>(
                'SELECT value FROM turn_ledger_meta WHERE "user"=$1 AND turn=$2 AND key=$3 AND kind=\'company\'',
                [user, turn, actor],
              );
              return row ? Number(JSON.parse(row.value).entryId) : 0;
            };
            const low = correction ? await point(before) : Infinity, high = await point(cut?.turn);
            const affected = items.filter(i => i.entryId <= high || i.entryId > low);
            const entryIds = affected.filter(i => !i.omitted).map(i=>i.entryId);
            if (entryIds.length) await company.prepare([], [{ actor, operation: { action: "let_go", entryIds } }]);
            if (affected.length) await company.prepare([{actor,entryIds:affected.map(i=>i.entryId)}], []);
          } finally { await child.close(); }
        }
        await turns.env.store.update({user},"correct/" + chat, v => v === correction ? undefined : v);
      }
    }
    const depthAsk = claimed.findLast(r => r.kind === "depth");
    const rawDepth = depthAsk && "choice" in depthAsk.asked ? depthAsk.asked.choice.trim() : undefined;
    const availableWorkflows = rawDepth ? await turns.harness.definitions.workflows({ ...scope, turn: run.turn }).catch(() => []) : [];
    const workflowAsked = rawDepth && availableWorkflows.some(w => w.name === rawDepth) ? rawDepth : undefined;
    const askedLines = claimed
      .filter(r => r.kind !== "depth" || ("words" in r.asked && !!r.asked.words?.trim()))
      .map(r => requestText(r.asked).trim())
      .filter(Boolean);
    const turnScope = { ...scope, turn: run.turn };
    const messageText = lastUser ? textOf(lastUser) : null;
    const lastAssistant = messages.findLast(m => m.role === "assistant");
    if (!resume) {
      const scan = scanSettingsOf((await reads.setting(SCAN_SETTING))?.value);
      const messages = scannedSteps(steps, new Set(target ? [target] : []), scan.depth);
      const loreMap = await turns.loreIndex.loreMap({
        ...turnScope, matching:scan.matching, messages:messages.map(m => ({ id:m.id,mark:scanMark(m) })),
        texts:async ids => new Map((await reads.messagesById(chat,ids)).map(m => [m.id,maskWorldInfoScanExclusions(m.text)])),
      });
      turns.starts.set(user, run.turn, {
        kind,
        speaker: tag.speaker.name ?? tag.speaker.id,
        messageRef: target,
        storyTime: null,
        parent: start?.at?.turn ?? null,
        workflowAsked: workflowAsked ?? null,
        press: null,
        regenerateWords: tagged.feedback?.found === "separated" ? tagged.feedback.text : null,
        asked: askedLines,
        ...(base ? { prefill: base } : {}),
        message: messageText,
        lastReply: lastAssistant ? textOf(lastAssistant) : null,
        since: [],
        ended: [],
        situations: [],
        promptTokens: 0,
        chatBeforeMessages: steps.length,
        loreMap,
        scene: null,
        heldLoreTexts: [],
      });
    }
    const startView = resume ? null : await renderTurnStart(
      {
        store,
        runs,
        files: turns.files,
        facts: turns.env.facts,
        ledger,
        starts: turns.starts,
        harness: () => turns.harness,
        kept: () => Promise.resolve([]),
        now,
        log: app.log,
      },
      turnScope,
      { id: lead, definition: lead, key: lead },
      { task: run.id },
    ).catch(() => null);
    const pending = await ledger.owedOnPath(user, chat, run.turn);
    const baseInput = startView ?? (messageText && messageText.trim() !== "" ? messageText : prompt);
    const input = startView ?? (pending.length ? JSON.stringify({ prompt: baseInput, owed: pending }) : baseInput);
    const story = new Story(turns, host, company, run, running, resume?.say ?? input, release);
    story.reasoning = text => { if (run.finished === null) out.reasoning(text); };
    const answer = await story.start(lead, workflowAsked, resume);
    if (run.finished === null && settings.lastText && answer.text) {
      run.lastText = true;
      await release(answer.text, true);
    }
    await writes.run(async db => {
      for (const [actor, point] of story.points) await db.run(
        'INSERT INTO turn_ledger_meta("user", turn, kind, key, value) VALUES ($1, $2, \'company\', $3, $4) ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value',
        [user, run.turn, actor, JSON.stringify(point)],
      );
      await turns.halted.drop(db, user, run.turn);
    }, "keeping the standing conversation fork point");
    run.status = run.finished !== null ? "released" : "no-reply";
    if (run.finished === null) out.error(await import("../turns").then(m => m.turnErrorWords(turns.files, scope, "no_reply")));
  } catch (error) {
    run.status = running.aborted ? "stopped" : "failed";
    const detail = error instanceof Error ? error.message : String(error);
    run.error = { code: "failed", detail };
    if (run.finished === null && !running.aborted) out.error(detail);
    if (run.finished !== null && !running.aborted) await writes.run(async db => {
      await db.run(
        'INSERT INTO turn_ledger_meta("user", turn, kind, key, value) VALUES ($1, $2, \'owed_failed\', $3, $4) ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value',
        [user, run.turn, run.id, detail],
      );
    }, "keeping a passive owed failure");
  } finally {
    turns.starts.delete(user, run.turn);
    signal.removeEventListener("abort", abort);
    run.ended = now();
    try {
      await writes.run(async db => {
        await runs.put(db, run);
        if (run.finished === null && (stopping.aborted || run.status === "failed" || run.status === "stopped"))
          await turns.halted.put(db, { ...scope, turn: run.turn, run: run.id, message: run.target, cause: stopping.aborted ? "restart" : run.status === "failed" ? "failed" : "stopped", at: now() });
      }, "finishing a company turn");
    } finally {
      try { await company?.close(); }
      finally { admitted(); over.resolve(); }
    }
  }
}

// The owner's explicit connection check runs the guidance examples as a job.
// The reply contract owns both tag names. Never infer success from prose.
export async function checkTags(turns:Turns,user:string,connection:string) {
  const row = await turns.harness.models.get(user,connection);
  if (!row?.model) return {refused:"connection" as const,connection};
  const {loadGuidance} = await import("../../app/guidance");
  const guide = loadGuidance(turns.files,{user,session:"none"});
  const [script,contract] = await Promise.all([guide.part("tag-check"),guide.part("reply-contract")]);
  const prompts = script?.format === "lines" ? script.names.filter(n=>n!=="ask").map(n=>script.line(n)).filter(Boolean) : [];
  if (!prompts.length || script?.format !== "lines") return {refused:"part" as const,part:"tag-check" as const};
  const tags = contract?.header.tags;
  if (contract?.format !== "template" || !isRecord(tags) || typeof tags.intent !== "string" || typeof tags.reply !== "string")
    return {refused:"part" as const,part:"reply-contract" as const};
  const config = globalConfig(turns.app.paths.files,turns.app.log);
  const number = (key:string,value:number) => Number(config.value({key,default:value,takes:{type:"whole",least:1},perConnection:false}));
  const tried = number("reply.check.turns",30), needed = number("reply.check.kept",28);
  const names = [tags.intent,tags.reply], model = row.model;
  return {
    name:row.name,off:false,runsOn:{model,connection:row},
    systemPrompt:contract.render({form:{tags:true}}).text,
    async play(company:Company,job:string,signal:AbortSignal,onCall:Stretch["onCall"]) {
      let kept = 0;
      for (let i=0;i<tried;i++) {
        const text = [script.line("ask"),prompts[i%prompts.length]].filter(Boolean).join("\n");
        const reply = await stretch(company,{actor:"author",requestId:job+"/"+i,text,signal,onCall});
        if (names.every(tag=>reply.text.split("<"+tag+">")[1]?.split("</"+tag+">").length === 2 &&
          reply.text.split("<"+tag+">")[1].split("</"+tag+">")[0].trim())) kept++;
      }
      return {connection,name:row.name,model,tried,kept,needed,form:kept>=needed?"tags":"two-step",set:false,at:turns.app.now(),job};
    },
  };
}
