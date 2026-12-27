// UX §14.4, API §14.2, CONTRACT §11.5. Keep one-time codes in the dialog and read quota only on request.
import { useState } from "preact/hooks";
import type { Connection } from "./ConnectionsSection";
import { Action, Dialog, Problem, ReadStatus, stamp, useAction, useGet, useRead, words, type StudioClient } from "./controls";

type Props = { client: StudioClient; path: string };
type Login = { authUrl: string; loginId: string };
type Status = { signedIn: boolean; accountLabel?: string; isolatedProfilePath: string };
type Usage = { windows: { label: string; remainingPercent?: number; resetsAt?: string; summary: string }[];
  isolatedProfilePath: string };

function SignIn({ client, path, close, complete }: Props & { close(): void; complete(status: Status): void }) {
  const start = useRead(signal => client.write<Login>(path + "/acp-login/start", {}, signal), [client, path]);
  const action = useAction();
  const [code, set] = useState("");
  const [spent, mark] = useState(false);
  const login = start.data;
  return <Dialog title="Sign in to Antigravity" close={close} busy={action.busy}>
    {!login ? <ReadStatus {...start} label="Sign-in" /> :
      !/^https?:\/\//i.test(login.authUrl) || spent ? <div class="stack">
        <Problem error={action.error} />
        <p>This sign-in link can’t be used again. Check status before starting a new sign-in.</p>
        <button onClick={() => { mark(false); start.refresh(); }}>Restart sign-in</button>
      </div> : <form class="stack" onSubmit={e => {
        e.preventDefault();
        if (!code.trim()) return;
        void action.run(async () => {
          const body = { loginId: login.loginId, code: code.trim() };
          set("");
          try {
            complete(await client.write<Status>(path + "/acp-login/complete", body));
          } finally {
            mark(true);
          }
        });
      }}>
        <p>Open the link in your browser. After signing in, paste the code here.</p>
        <label>Sign-in link<input readOnly value={login.authUrl} onFocus={e => e.currentTarget.select()} /></label>
        <div class="row">
          <a href={login.authUrl} target="_blank" rel="noreferrer">Open sign-in page ↗</a>
          {navigator.clipboard && <Action done="Copied" perform={() => navigator.clipboard.writeText(login.authUrl)}>Copy link</Action>}
        </div>
        <label>One-time code<input type="password" autoComplete="off" required disabled={action.busy}
          value={code} onInput={e => set(e.currentTarget.value)} /></label>
        <button type="submit" class="primary" disabled={!code.trim() || action.busy}>
          {action.busy ? "Signing in…" : "Complete sign-in"}
        </button>
      </form>}
  </Dialog>;
}

function Account({ client, path, signedIn }: Props & { signedIn(): void }) {
  const read = useGet<Status>(client, path + "/acp-login/status");
  const [login, show] = useState(false);
  const [result, set] = useState<Status>();
  const status = result ?? read.data;
  const [usage, display] = useState<Usage>();
  const quota = useAction();
  return <div class="stack">
    <div class="row">
      {status ? <span role="status" class="pill" data-tone={status.signedIn ? "pos" : "warn"}>
        {status.signedIn ? "Signed in · Isolated app profile" : "Sign-in required"}
      </span> : !read.error && <small role="status">Checking sign-in…</small>}
      {status?.signedIn && status.accountLabel && <span>{status.accountLabel}</span>}
      <button disabled={(!status && !read.error) || quota.busy} onClick={() => { set(undefined); display(undefined); read.refresh(); }}>Check status</button>
    </div>
    {!status && <Problem error={read.error} />}
    <div class="row">
      <button disabled={quota.busy} onClick={() => show(true)}>Sign in (Headless / Browser)</button>
      <button style={{ minWidth: 44, minHeight: 44 }} disabled={quota.busy} onClick={() => quota.run(async () => {
        display(undefined);
        display(await client.get<Usage>(path + "/acp-usage"));
      })}>{quota.busy ? "Checking quota…" : "Check Quota"}</button>
    </div>
    <Problem error={quota.error} />
    {usage && <div class="stack" role="status">
      {usage.windows.map((window, i) => {
        const reset = Date.parse(window.resetsAt ?? "");
        return <div class="row" key={i}>
          <strong>{words(window.label, "Quota window")}</strong>
          {window.remainingPercent == null ? <span>{words(window.summary, "Remaining quota unavailable")}</span> :
            <span>{window.remainingPercent}% remaining</span>}
          {Number.isFinite(reset) && <small>Resets {stamp(reset)}</small>}
        </div>;
      })}
      {!usage.windows.length && <p>No quota windows reported.</p>}
      <details><summary>Technical IDs</summary><pre>{JSON.stringify(usage, null, 2)}</pre></details>
    </div>}
    {login && <SignIn {...{ client, path }} close={() => show(false)}
      complete={status => { set(status); display(undefined); show(false); if (status.signedIn) signedIn(); }} />}
  </div>;
}

export function AcpPanel({ client, path, item, refresh, signedIn }: Props & { item: Connection; refresh(): void; signedIn(): void }) {
  const initial = item.maxConcurrentAcpPrompts ?? 2;
  const [value, change] = useState(String(initial));
  const limit = Number(value);
  return <>
    {item.acpStatus === "approved" ? <Account {...{ client, path, signedIn }} /> :
      <div class="row">
        <p>Approve the app on the server to sign in, discover models and check quota.</p>
        <button onClick={refresh}>Check approval</button>
      </div>}
    <div class="row">
      <label>Max concurrent prompts<input type="number" min={1} step={1} value={value}
        onInput={e => change(e.currentTarget.value)} /></label>
      <Action disabled={!Number.isInteger(limit) || limit < 1 || limit === initial} perform={async () => {
        await client.write(path, { maxConcurrentAcpPrompts: limit }, undefined, "PATCH");
        refresh();
      }}>Save concurrency</Action>
    </div>
    <small>Higher values may hit Antigravity rate limits faster</small>
  </>;
}
