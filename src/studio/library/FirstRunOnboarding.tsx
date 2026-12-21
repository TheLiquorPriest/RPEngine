// UX §§3.1–3.2, 5.4, 9.3, 9.15. Start with a story, or take sources to a named Workshop.
import { useMemo, useState } from "preact/hooks";
import { Dialog } from "../components";
import { VOICES, PALETTES } from "../tokens";
import { explain, words } from "../workshop/http";
import { ReadStatus, useAction, useRead } from "../workshop/state";
import { createHttpLibraryClient, destination, type Destination, type LibraryClient, type LibraryProps, type Starter } from "./client";

const modes=["solo_play","vtt_table","book_showrun","world_forge"] as const;
const choices = [
  ["Solo Play", "Step into a character’s shoes and see what happens next.", "play"],
  ["Run a Table", "Gather players, assign seats and guide a shared scene.", "stage/campfire"],
  ["Book Showrun", "Direct the cast and shape a story across chapters.", "play"],
  ["World Forge", "Build places, people and the rules that connect them.", "workshop/drafting"],
] as const;

export function UpgradeBanner({ client, onNavigate }: Required<LibraryProps>) {
  const report = useRead(signal => client.get<{ status: string }>("/upgrade/report", signal), [client]);
  if (report.error) return <ReadStatus label="Upgrade report" {...report} />;
  if (report.data?.status !== "completed") return null;
  return <aside class="library-upgrade row">
    <span>Your original tables are intact. Review the checks and optional imports.</span>
    <button onClick={() => onNavigate("#/system/upgrade")}>Review 4.1.1 Upgrade</button>
  </aside>;
}

export function StarterPicker({ client, onNavigate, path, defaultPostureMode }: Required<LibraryProps> & {
  path: string; defaultPostureMode?: typeof modes[number];
}) {
  const starters = useRead(signal => client.get<Starter[]>("/worlds/starters", signal), [client]);
  const action = useAction();
  const [term, search] = useState("");
  const [title, name] = useState("");
  const matches = starters.data?.filter(s => (s.title+" "+s.tagline+" "+VOICES[s.surfaceVoice]).toLowerCase()
    .includes(term.trim().toLowerCase()));
  return <section class="stack">
    {defaultPostureMode && <form class="row" onSubmit={e => {
      e.preventDefault();
      void action.run(async () => {
        const world = await client.write<Destination>("/worlds", { title: title.trim(), defaultPostureMode });
        onNavigate(destination(world, path));
      });
    }}>
      <label>World title <input required value={title} maxLength={512} onInput={e=>name(e.currentTarget.value)}/></label>
      <button class="primary" disabled={!title.trim() || action.busy}>Start a blank world</button>
    </form>}
    <div class="row library-head">
      <h2>Starter Templates</h2><input type="search" aria-label="Search starter templates" placeholder="Find a starter"
        value={term} onInput={e=>search(e.currentTarget.value)}/>
    </div>
    {!starters.data ? <ReadStatus {...starters} label="Starter worlds" /> :
      !starters.data.length ? <p>Start with your own world using the tools below.</p> :
      !matches?.length ? <p>No starter templates match that search.</p> :
      <div class="library-starters">{matches.map(s =>
        <button key={s.starterId} disabled={action.busy} onClick={() => void action.run(async () => {
          const world = await client.write<Destination>("/worlds", { starterId: s.starterId, defaultPostureMode });
          onNavigate(destination(world, path));
        })}>
          <span class="library-voice" style={{ color: PALETTES[s.surfaceVoice].light["--accent"],
            background: PALETTES[s.surfaceVoice].light["--bg-surface"] }}>{VOICES[s.surfaceVoice]}</span>
          <strong>{words(s.title, "Starter world")}</strong>
          <span>{words(s.tagline, "Begin a new story.")}</span>
        </button>)}</div>}
    {action.busy && <p role="status">Creating your world…</p>}
    {action.error && <p role="alert">{explain(action.error)}</p>}
  </section>;
}

export function WorkshopLaunch({ client, onNavigate }: Required<LibraryProps>) {
  const [launch, set] = useState<{ path: "intake" | "epoch"; files?: File[] }>();
  const [title, name] = useState("");
  const action = useAction();
  const intake = launch?.path === "intake";
  return <div class="library-launch row">
    <button class="library-drop" onDragOver={e => e.preventDefault()} onDrop={e => {
      e.preventDefault();
      if (e.dataTransfer?.files.length) set({ path: "intake", files: Array.from(e.dataTransfer.files) });
    }} onClick={() => set({ path: "intake" })}>
      <strong>Import Existing Story or World</strong>
      <span>Or Drop Existing Chats, Books, Lorebooks, or Character Sheets</span>
    </button>
    <button onClick={() => set({ path: "epoch" })}>Forge World From Nothing</button>
    {launch && <Dialog title={intake ? "Import into a new world" : "Forge World From Nothing"} busy={action.busy} close={() => set(undefined)}>
      <form class="stack" onSubmit={event => {
        event.preventDefault();
        void action.run(async () => {
          const world = await client.write<Destination>("/worlds", { title: title.trim(), defaultPostureMode: "world_forge" });
          onNavigate(destination(world, "workshop/" + launch.path), launch.files);
          set(undefined);
          name("");
        });
      }}>
        <label>World title<input required value={title} maxLength={512} onInput={e => name(e.currentTarget.value)} /></label>
        {launch.files && <p>{launch.files.length} selected for review in the Workshop.</p>}
        {action.error && <p role="alert">{explain(action.error)}</p>}
        <button class="primary" disabled={!title.trim() || action.busy}>Create World &amp; Open {intake ? "Import" : "Epoch"}</button>
      </form>
    </Dialog>}
  </div>;
}

export function FirstRunOnboarding({ client: supplied, onNavigate }: LibraryProps) {
  const client = useMemo<LibraryClient>(() => supplied ?? createHttpLibraryClient(), [supplied]);
  const [posture, select] = useState(0);
  const host = { client, onNavigate };
  return <main class="library wrap stack">
    <UpgradeBanner {...host} />
    <div class="stack"><span class="eyebrow">Welcome to Studio</span><h1>How would you like to begin?</h1></div>
    <div class="library-choices">{choices.map(([title, body], i) =>
      <button key={title} aria-pressed={posture === i} onClick={() => select(i)}>
        <strong>{title}</strong><span>{body}</span>
      </button>)}</div>
    <WorkshopLaunch {...host} />
    <p>Choose a world for {choices[posture][0]}.</p>
    <StarterPicker {...host} path={choices[posture][2]} defaultPostureMode={modes[posture]} />
    <button class="ghost" onClick={() => onNavigate("#/worlds")}>World &amp; Story Library</button>
  </main>;
}
