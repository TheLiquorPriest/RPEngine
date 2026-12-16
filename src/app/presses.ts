// A late reply and its original HTTP request have separate drain lifetimes.
// Keep both visible, but recognize their common origin during thread creation.
type Dispatch = <T>(open: () => T) => T;
const openings = new WeakMap<object, Dispatch>();

// Harness names the job after dispatch. Carry only this request's
// separate chat placement and seat openings into that exact assignment.
export function jobOpening(call: object) {
  const dispatch = openings.get(call);
  openings.delete(call);
  if (!dispatch) return;
  function once(run: Dispatch): Dispatch {
    let used = false;
    return open => {
      if (used) throw Error("conflict");
      used = true;
      return run(open);
    };
  }
  return { chat: once(dispatch), seat: once(dispatch) };
}

export function openingThread<T>(call: object, open: () => T): T {
  const dispatch = openings.get(call);
  if (!dispatch) return open();
  openings.delete(call);
  return dispatch(open);
}

export class Presses {
  readonly #tracked = new WeakMap<Request, { live: number }>();
  #count = 0;
  #opening?: () => boolean;

  get count() { return this.#count; }

  track(request: Request): () => void {
    if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return () => {};
    const current = this.#tracked.get(request);
    const press = current?.live ? current : { live: 0 };
    if (press !== current) this.#tracked.set(request, press);
    press.live++;
    this.#count++;
    return () => {
      this.#count--;
      press.live--;
    };
  }

  // Only the original validated call can pass this check into the synchronous
  // start of the owner's refresh. Neither a clone nor a continuation can claim it.
  dispatch<T>(request: Request, call: { signal: AbortSignal }, handle: () => T): T {
    const press = this.#tracked.get(request);
    const { signal } = call;
    openings.set(call, open => {
      this.#opening = () => !signal.aborted && !!press && press.live > 0 && press.live === this.#count;
      try { return open(); } finally { this.#opening = undefined; }
    });
    try { return handle(); } finally { openings.delete(call); }
  }

  takeOpening(): (() => boolean) | undefined {
    const check = this.#opening;
    this.#opening = undefined;
    return check;
  }
}

// Earlier text is valid only for the original synchronous HTTP handoff.
// A direct handler call, clone or deferred collector cannot take this hold.
type Inspection = { current(): boolean; release(): void };
const inspections = new WeakMap<object, (hold: Inspection) => void>();

export function inspectOnce(call: object, accept: (hold: Inspection) => void) {
  inspections.set(call, accept);
}

export function takeInspection(call: object) {
  const accept = inspections.get(call);
  inspections.delete(call);
  return accept;
}
