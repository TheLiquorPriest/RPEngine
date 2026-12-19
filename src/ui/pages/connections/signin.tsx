// A connection that signs in to its provider (plan §14): the page starts the flow, shows the address to open
// and RPH's note, finishes as RPH's `SignInStart.paste` says (pasting a code, pasting the address the browser
// ended at, or showing any device code while polling `state` until the flow finishes by itself), says how it
// stands and until when it holds, and signs out. The token is kept by the model layer and never shown. What
// the layer or the provider refuses is shown in its own words.

import type { SignInStart, SignInState } from "../../../shared/api";
import type { RpeClient } from "../../client";
import { Banner, Button } from "../../../frontend/components";
import { errorWords } from "../../words";
import { wallTime as when } from "../usage/presentation";

/** What the page knows of one connection's sign-in: where it stands, the flow it opened, and what it is doing or why it could not. */
export interface SignInShown {
  state: SignInState | null;
  flow: SignInStart | null;
  /** What he has typed or pasted of what the provider gave back. */
  code: string;
  busy: boolean;
  problem: string | null;
}

export const NO_SIGNIN: SignInShown = { state: null, flow: null, code: "", busy: false, problem: null };

/** What a sign-in flow gives back for the user to paste, by `SignInStart.paste`. */
const PASTE_WORDS: Readonly<Record<Exclude<SignInStart["paste"], null>, string>> = {
  code: "the code the provider shows after you sign in",
  address: "the address your browser was sent to after you signed in",
};

export interface SignInCalls {
  read(id: string): Promise<SignInState>;
  start(id: string): Promise<SignInStart>;
  finish(id: string, flow: string, code: string, stepId?: string): Promise<SignInState>;
  cancel(id: string, flow: string): Promise<void>;
  out(id: string): Promise<void>;
}

export function signInCalls(client: Pick<RpeClient, "call">): SignInCalls {
  return {
    read: (id) => client.call("GET /api/v1/connections/:id/signin", { id }),
    start: (id) => client.call("POST /api/v1/connections/:id/signin", { id }),
    finish: (id, flow, code, stepId) => client.call("POST /api/v1/connections/:id/signin/finish", { id }, { body: { flow, code, ...(stepId ? { stepId } : {}) } }),
    cancel: (id, flow) => client.call("POST /api/v1/connections/:id/signin/cancel", { id }, { body: { flow } }),
    out: (id) => client.call("DELETE /api/v1/connections/:id/signin", { id }),
  };
}

/** What each step of the flow does to what the page shows; every step reads the state again where it changed it. */
export interface SignInSteps {
  read(id: string): Promise<SignInShown>;
  start(id: string, was: SignInShown): Promise<SignInShown>;
  poll(id: string, was: SignInShown): Promise<SignInShown>;
  finish(id: string, was: SignInShown, code: string): Promise<SignInShown>;
  cancel(id: string, was: SignInShown): Promise<SignInShown>;
  out(id: string, was: SignInShown): Promise<SignInShown>;
}

export function sameStep(a: SignInStart | null, b: SignInStart | null): boolean {
  return !!a && !!b && a.flow === b.flow && a.step === b.step && a.stepId === b.stepId && a.prompt?.id === b.prompt?.id;
}

export function polls(flow: SignInStart | null): boolean {
  return !!flow && (flow.step === "progress" || flow.step === "device_code" || flow.step === "auth_url" ||
    (flow.prompt?.kind === "manual_code" && flow.paste === "address") ||
    (!flow.prompt && flow.step !== "prompt" && flow.paste !== "code"));
}

function advance(was: SignInShown, reply: SignInStart | SignInState): SignInShown {
  const state = "signedIn" in reply ? reply : was.state;
  const ended = "ended" in reply ? reply.ended : null;
  const failed = reply.step === "error";
  if (failed || reply.step === "done" || reply.step === "cancelled" || reply.flow === null) {
    const refused = failed || (was.flow && !state?.signedIn && reply.step !== "done" && reply.step !== "cancelled");
    return { ...NO_SIGNIN, state, problem: refused ? ended || reply.note || "The sign-in did not hold." : ended };
  }
  const flow: SignInStart = !reply.step && !reply.prompt && reply.url === undefined && was.flow?.flow === reply.flow
    ? was.flow
    : { flow: reply.flow, url: reply.url ?? "", paste: reply.paste ?? null, note: reply.note ?? "",
        step: reply.step, stepId: reply.stepId, code: reply.code, prompt: reply.prompt };
  return { ...NO_SIGNIN, state, flow, code: sameStep(flow, was.flow) ? was.code : "" };
}

export function signInSteps(calls: SignInCalls): SignInSteps {
  const failed = (was: SignInShown, error: unknown): SignInShown => ({ ...was, busy: false, problem: errorWords(error) });
  return {
    async read(id) {
      try {
        const state = await calls.read(id);
        return advance(NO_SIGNIN, state);
      } catch (error) {
        return failed(NO_SIGNIN, error);
      }
    },
    async start(id, was) {
      try {
        const flow = await calls.start(id);
        return advance(was, flow.step === "done" ? await calls.read(id) : flow);
      } catch (error) {
        return failed(was, error);
      }
    },
    async poll(id, was) {
      if (was.flow === null) return was;
      try {
        const state = await calls.read(id);
        return advance(was, state);
      } catch (error) {
        return failed(was, error);
      }
    },
    async finish(id, was, code) {
      if (was.flow === null) return was;
      try {
        const state = await calls.finish(id, was.flow.flow, code, was.flow.stepId);
        return advance(was, state);
      } catch (error) {
        return failed(was, error);
      }
    },
    async cancel(id, was) {
      try {
        if (was.flow !== null) await calls.cancel(id, was.flow.flow);
        return { ...was, state: was.state === null ? null : { ...was.state, flow: null }, flow: null, code: "", busy: false, problem: null };
      } catch (error) {
        return failed(was, error);
      }
    },
    async out(id, was) {
      try {
        await calls.out(id);
        return { state: await calls.read(id), flow: null, code: "", busy: false, problem: null };
      } catch (error) {
        return failed(was, error);
      }
    },
  };
}

/** How a sign-in stands, in words: signed in and until when, or not. */
export function signInWords(state: SignInState | null): string {
  if (state === null) return "Reading how its sign-in stands…";
  if (!state.signedIn) return state.flow === null ? "Not signed in to its provider." : "A sign-in is open.";
  return state.until === null ? "Signed in to its provider." : `Signed in to its provider until ${when(state.until)}; RPH renews it when a call needs it.`;
}

export interface SignInPanelProps {
  name: string;
  shown: SignInShown;
  onStart(): void;
  onCode(code: string): void;
  onFinish(code: string): void;
  onCancel(): void;
  onOut(): void;
}

/** The open flow: the address to open, any device code to enter there, RPH's note, and either the paste field or waiting state. */
function FlowForm(props: { flow: SignInStart; busy: boolean; code: string; onCode(code: string): void; onFinish(code: string): void; onCancel(): void }) {
  const { flow } = props;
  return (
    <div class="lre-stack" data-signin-flow>
      {flow.url && (
        <p class="rpe-line">
          <a href={flow.url} target="_blank" rel="noreferrer noopener">{flow.url}</a>
        </p>
      )}
      {flow.code && <p class="rpe-line" data-signin-code>Enter this code there <code>{flow.code}</code></p>}
      {flow.note && <p class="rpe-meta">{flow.note}</p>}
      {flow.prompt?.kind === "select" ? (
        <fieldset class="lre-stack" disabled={props.busy}>
          <legend>{flow.prompt.message}</legend>
          {flow.prompt.options?.map(option => (
            <Button key={option.value} onClick={() => props.onFinish(option.value)}>
              {option.label}{option.hint ? ` — ${option.hint}` : ""}
            </Button>
          ))}
        </fieldset>
      ) : flow.prompt || flow.paste ? (
        <>
          <label class="lre-field">
            <span>{flow.prompt?.message ?? (flow.paste && `Paste ${PASTE_WORDS[flow.paste]}`)}</span>
            <input key={flow.stepId ?? flow.prompt?.id} class="lre-input" name="code" {...(flow.prompt?.kind === "secret" ? { type: "password" as const } : { type: "text" as const })}
              placeholder={flow.prompt?.placeholder} disabled={props.busy} value={props.code} autoComplete="off" autoCapitalize="off"
              spellcheck={false} onInput={event => props.onCode(event.currentTarget.value)} />
          </label>
          <Button busy={props.busy} disabled={!props.code.trim()} onClick={() => props.onFinish(flow.prompt ? props.code : props.code.trim())}>
            {flow.prompt ? "Continue" : "Finish signing in"}
          </Button>
        </>
      ) : (
        <p class="lre-muted rpe-line" data-signin-waiting>Waiting for the sign-in to finish…</p>
      )}
      <Button variant="ghost" disabled={props.busy} onClick={props.onCancel}>Cancel</Button>
    </div>
  );
}

/** The sign-in of one connection: its standing, the flow while it is open, and the buttons that start, finish, cancel and sign out. */
export function SignInPanel(props: SignInPanelProps) {
  const { shown } = props;
  const signedIn = shown.state?.signedIn === true;
  return (
    <div class="lre-stack" data-signin>
      <p class="rpe-line" data-signin-state>
        {signInWords(shown.state)}
      </p>
      {shown.problem === null ? null : (
        <Banner tone="warn" icon="alert" title="It did not sign in">
          <span>{shown.problem}</span>
        </Banner>
      )}
      {shown.flow === null ? null : <FlowForm flow={shown.flow} busy={shown.busy} code={shown.code} onCode={props.onCode} onFinish={props.onFinish} onCancel={props.onCancel} />}
      {shown.flow !== null ? null : (
        <div class="lre-inline rpe-wrap">
          <Button size="sm" busy={shown.busy} onClick={props.onStart}>
            {signedIn ? "Sign in again" : "Sign in to the provider"}
          </Button>
          {signedIn ? (
            <Button size="sm" variant="ghost" busy={shown.busy} onClick={props.onOut}>
              Sign out
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
