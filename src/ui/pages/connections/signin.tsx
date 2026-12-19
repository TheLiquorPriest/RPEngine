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
  finish(id: string, flow: string, code: string): Promise<SignInState>;
  cancel(id: string, flow: string): Promise<void>;
  out(id: string): Promise<void>;
}

export function signInCalls(client: Pick<RpeClient, "call">): SignInCalls {
  return {
    read: (id) => client.call("GET /api/v1/connections/:id/signin", { id }),
    start: (id) => client.call("POST /api/v1/connections/:id/signin", { id }),
    finish: (id, flow, code) => client.call("POST /api/v1/connections/:id/signin/finish", { id }, { body: { flow, code } }),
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

export function signInSteps(calls: SignInCalls): SignInSteps {
  const failed = (was: SignInShown, error: unknown): SignInShown => ({ ...was, busy: false, problem: errorWords(error) });
  return {
    async read(id) {
      try {
        const state = await calls.read(id);
        return { state, flow: null, code: "", busy: false, problem: null };
      } catch (error) {
        return failed(NO_SIGNIN, error);
      }
    },
    async start(id, was) {
      try {
        const flow = await calls.start(id);
        return { ...was, flow, code: "", busy: false, problem: null };
      } catch (error) {
        return failed(was, error);
      }
    },
    async poll(id, was) {
      if (was.flow === null) return was;
      try {
        const state = await calls.read(id);
        // The same flow is still open: keep showing it and preserve anything typed.
        if (state.flow === was.flow.flow) return { ...was, state, problem: null };
        if (state.signedIn) return { state, flow: null, code: "", busy: false, problem: null };
        return { state, flow: null, code: "", busy: false, problem: state.ended ?? "The sign-in did not hold." };
      } catch (error) {
        return failed(was, error);
      }
    },
    async finish(id, was, code) {
      if (was.flow === null) return was;
      try {
        const state = await calls.finish(id, was.flow.flow, code);
        // A flow that ended without signing in says why in `ended`; one that signed in has no flow left.
        return { state, flow: state.signedIn ? null : was.flow, code: state.signedIn ? "" : was.code, busy: false, problem: state.signedIn ? null : (state.ended ?? "The sign-in did not hold.") };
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
      <p class="rpe-line">
        Open this address and sign in:{" "}
        <a href={flow.url} target="_blank" rel="noreferrer noopener">
          {flow.url}
        </a>
      </p>
      {flow.code === undefined ? null : (
        <p class="rpe-line" data-signin-code>
          Enter this code there: <code>{flow.code}</code>
        </p>
      )}
      <p class="rpe-meta">{flow.note}</p>
      {flow.paste === null ? (
        <>
          <p class="lre-muted rpe-line" data-signin-waiting>
            Waiting for the sign-in to finish…
          </p>
          <div class="lre-inline rpe-wrap">
            <Button variant="ghost" busy={props.busy} onClick={props.onCancel}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <>
          <label class="lre-field">
            <span>Paste {PASTE_WORDS[flow.paste]}</span>
            <input class="lre-input" name="code" type="text" value={props.code} autoComplete="off" autoCapitalize="off" spellcheck={false} onInput={(event) => props.onCode((event.currentTarget as HTMLInputElement).value)} />
          </label>
          <div class="lre-inline rpe-wrap">
            <Button busy={props.busy} disabled={props.code.trim() === ""} onClick={() => props.onFinish(props.code.trim())}>
              Finish signing in
            </Button>
            <Button variant="ghost" onClick={props.onCancel}>
              Cancel
            </Button>
          </div>
        </>
      )}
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
