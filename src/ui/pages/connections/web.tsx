// The web search provider (plan R-71): where `web_search` goes, set here and nowhere else. Its address, and a key for it when it wants one; the key is
// never shown, only whether one is kept. Taking the address away switches web_search off. A kept key stays only while the address is the same.

import { useState } from "preact/hooks";
import { useApp } from "../../app";
import { Badge, Banner, Button, Section } from "../../../frontend/components";
import { useRead } from "../../reading";
import type { RpeClient } from "../../client";
import { errorWords } from "../../words";

/** His press of Test: the sentence the route answers with, none where the guidance has no line for it, or RPE's refusal in its words. */
export async function testWeb(client: Pick<RpeClient, "call">): Promise<string | null> {
  try {
    return (await client.call("POST /api/v1/connections/web/test", {})).said;
  } catch (error) {
    return errorWords(error);
  }
}

export function WebSearchSection() {
  const app = useApp();
  const shown = useRead(() => app.client.call("GET /api/v1/connections/web", {}), []);
  const [address, setAddress] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [removeKey, setRemoveKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState<string | null>(null);
  const now = shown.value;
  const typed = address ?? now?.address ?? "";
  const save = (to: string | null): void => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const body = { address: to === null ? null : to.trim() === "" ? null : to.trim(), ...(key !== "" ? { key } : removeKey ? { key: null } : {}) };
    app.client.call("PUT /api/v1/connections/web", {}, { body }).then(
      (answer) => {
        setBusy(false);
        setAddress(null);
        setKey("");
        setRemoveKey(false);
        setSaid(answer.address === null ? "Web search is off: no provider is set." : "Saved: web_search goes there.");
        setTested(null);
        shown.again();
      },
      (error: unknown) => {
        setBusy(false);
        setProblem(errorWords(error));
      },
    );
  };
  const test = (): void => {
    if (testing) return;
    setTesting(true);
    setTested(null);
    testWeb(app.client).then((words) => {
      setTesting(false);
      setTested(words);
    });
  };
  return (
    <Section id="web-search" title="Web search">
      <p class="rpe-line">Where an agent's <code>web_search</code> goes. With no address it is off.</p>
      {shown.problem === null ? null : <p class="rpe-line">{shown.problem}</p>}
      {now === null ? null : (
        <p class="rpe-line" data-web-state>
          <Badge tone={now.address === null ? undefined : "pos"}>{now.address === null ? "off" : "on"}</Badge> {now.address === null ? "" : <code>{now.address}</code>} {now.key ? <Badge>a key is kept</Badge> : null}
        </p>
      )}
      <label class="lre-field">
        <span class="label">Address of the provider</span>
        <input class="lre-input" value={typed} spellcheck={false} placeholder="https://" onInput={(e) => setAddress((e.currentTarget as HTMLInputElement).value)} />
      </label>
      <p class="rpe-line">{"RPE asks this address for JSON: ?q=<words>&limit=<n>&format=json. A SearXNG instance answers at /search, with JSON switched on in its settings."}</p>
      <label class="lre-field">
        <span class="label">Its key, where it wants one {now?.key ? "(leave empty to keep the one kept)" : ""}</span>
        <input class="lre-input" type="password" autoComplete="off" value={key} onInput={(e) => setKey((e.currentTarget as HTMLInputElement).value)} />
      </label>
      {now?.key ? (
        <label class="lre-inline">
          <input type="checkbox" checked={removeKey} onChange={(e) => setRemoveKey((e.currentTarget as HTMLInputElement).checked)} /> Take the kept key away
        </label>
      ) : null}
      <div class="lre-inline rpe-wrap">
        <Button busy={busy} onClick={() => save(typed)}>
          Save
        </Button>
        {now?.address === null || now === null ? null : (
          <Button variant="ghost" busy={busy} onClick={() => save(null)}>
            Switch web search off
          </Button>
        )}
        {now?.address ? (
          <Button variant="ghost" busy={testing} onClick={test}>
            Test
          </Button>
        ) : null}
      </div>
      {tested === null ? null : (
        <p class="rpe-line" data-web-test>
          {tested}
        </p>
      )}
      {said === null ? null : <p class="rpe-line" data-said>{said}</p>}
      {problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Not saved">
          <span data-problem>{problem}</span>
        </Banner>
      )}
    </Section>
  );
}
