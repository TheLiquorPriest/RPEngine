// The Files page's text editor (item 8): the kept chunk's CodeMirror, mounted into a root of this page's own once the shell has
// loaded the chunk, and kept as a handle (not as a stop function, as the other kept mounts are): what the page holds changes what
// the editor shows through the handle, so the text in it, its undo history and the selection are never thrown away by a redraw.
// A text of the page's own making (another tab, the file read again, a version restored) is shown afresh with `setText`; the text
// he types is told to the page (`onChange`) and never given back to the editor.

import { useEffect, useRef, useState } from "preact/hooks";
import { Banner } from "../../../frontend/components";
import { useApp } from "../../app";
import type { CodeCompare, CodeEditor, CodeLanguage, CodeProblem } from "../../kept/code-editor/types";
import { errorWords } from "../../words";

export interface EditorHostProps {
  /** Which tab's text this is. */
  id: number;
  /** Counts each time the page replaces the text (the file read, a version restored): the editor then shows `text` afresh. */
  revision: number;
  text: string;
  language: CodeLanguage;
  problems: readonly CodeProblem[];
  readOnly: boolean;
  wrap: boolean;
  compare: CodeCompare | null;
  onChange(text: string): void;
  onSave(text: string): void;
}

type Loading = { phase: "loading" } | { phase: "ready" } | { phase: "failed"; words: string };

export function EditorHost(props: EditorHostProps) {
  const app = useApp();
  const root = useRef<HTMLDivElement>(null);
  const handle = useRef<CodeEditor | null>(null);
  /** The tab and revision whose text the editor was last given. */
  const given = useRef<{ id: number; revision: number } | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const [loading, setLoading] = useState<Loading>({ phase: "loading" });
  useEffect(() => {
    const at = root.current;
    if (at === null) return undefined;
    let live = true;
    app.kept().then(
      (kept) => {
        if (!live) return;
        const now = latest.current;
        given.current = { id: now.id, revision: now.revision };
        handle.current = kept.mountEditor(at, {
          text: now.text,
          language: now.language,
          problems: now.problems,
          readOnly: now.readOnly,
          wrap: now.wrap,
          compare: now.compare,
          onChange: (text) => latest.current.onChange(text),
          onSave: (text) => latest.current.onSave(text),
        });
        setLoading({ phase: "ready" });
      },
      (error: unknown) => {
        if (live) setLoading({ phase: "failed", words: errorWords(error) });
      },
    );
    return () => {
      live = false;
      handle.current?.destroy();
      handle.current = null;
    };
  }, []);
  const ready = loading.phase === "ready";
  useEffect(() => {
    const editor = handle.current;
    if (editor === null || (given.current?.id === props.id && given.current.revision === props.revision)) return;
    given.current = { id: props.id, revision: props.revision };
    editor.setText(props.text);
  }, [ready, props.id, props.revision]);
  useEffect(() => handle.current?.setLanguage(props.language), [ready, props.language]);
  useEffect(() => handle.current?.setReadOnly(props.readOnly), [ready, props.readOnly]);
  useEffect(() => handle.current?.setWrap(props.wrap), [ready, props.wrap]);
  const problems = JSON.stringify(props.problems);
  useEffect(() => handle.current?.setProblems(props.problems), [ready, problems, props.id, props.revision]);
  useEffect(() => handle.current?.setCompare(props.compare), [ready, props.compare?.text, props.compare?.label, props.compare?.ownLabel, props.id]);
  return (
    <>
      {loading.phase === "loading" ? <p class="lre-muted rpe-line">Loading the editor…</p> : null}
      {loading.phase === "failed" ? (
        <Banner tone="neg" icon="alert" title="The editor could not be loaded">
          <span>{loading.words}</span>
        </Banner>
      ) : null}
      <div ref={root} class="rpe-codeeditor" data-editor={props.id} />
    </>
  );
}
