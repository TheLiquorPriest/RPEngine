// The guidance files in force for a scope as the engine's, the cast's and the story's tools and the
// map read them (`GuidanceFiles` in `src/iface`), for the tools the harness is handed and for the
// world state's map in the briefing; what of a part could not be read is logged as it is read.

import { loadGuidance } from "../app/guidance";
import type { FilesPort, Log, UserScope } from "rp-harness/contracts";
import type { Scope } from "../app/host-contracts";
import { type GuidanceFiles, Lines, toolText } from "../iface";
import { splitFile } from "../iface/texts";

/**
 * The files as they are in force for a scope: RPE's guidance finds the nearest level's file of the
 * name, passing over one switched off, and its text is read as the agents would read it. Every tool
 * file and every `format: lines` part the host's tools are worded by is read here, so what of it
 * cannot be read is logged here, the one place, once for this load of the files: those lines are
 * left out where they are read, and the rest stand. A user's own scope (a run of no chat) reads his levels alone.
 * Read as a definition (`as`), a file is the one its agents are worded by: its own where it has one
 * in force, and its own lines over the general part's, given as one part of lines.
 */
export function guidanceTexts(files: FilesPort, scope: Scope | UserScope, log: Log): GuidanceFiles {
  // Memoize `files.read` and `files.find(by: "list")` per path across this guidance load so `loadGuidance`
  // indexes each layer folder once and `fileText` never reads the same file twice.
  const readCache = new Map<string, ReturnType<FilesPort["read"]>>();
  const findCache = new Map<string, ReturnType<FilesPort["find"]>>();
  const memoFiles: Pick<FilesPort, "layers" | "read"> & Partial<Pick<FilesPort, "find">> = {
    layers: (s) => files.layers(s),
    read: (s, path) => {
      let pending = readCache.get(path);
      if (pending === undefined) {
        pending = files.read(s, path);
        readCache.set(path, pending);
      }
      return pending;
    },
    ...(typeof files.find === "function"
      ? {
          find: (s, query) => {
            if (query.by !== "list") return files.find(s, query);
            const key = `${query.path ?? ""}\0${query.depth ?? ""}\0${query.limit ?? ""}`;
            let pending = findCache.get(key);
            if (pending === undefined) {
              pending = files.find(s, query);
              findCache.set(key, pending);
            }
            return pending;
          },
        }
      : {}),
  };
  const guidance = loadGuidance(memoFiles, scope);
  const logged = new Set<string>();
  const problems = (kind: "tools" | "prompts", path: string, text: string): readonly string[] => {
    if (kind === "tools") {
      const { problem } = toolText(text, path);
      return problem === undefined ? [] : [problem];
    }
    try {
      if (splitFile(text, path).header.format !== "lines") return [];
    } catch (error) {
      return [error instanceof Error ? error.message : String(error)];
    }
    return Lines.parse(text, path).problems;
  };
  /** A file's text, what of it cannot be read logged once. */
  const fileText = async (kind: "tools" | "prompts", path: string): Promise<string | undefined> => {
    const read = await memoFiles.read(scope, path);
    if (read.status !== "read") return undefined;
    if (!logged.has(path)) {
      logged.add(path);
      for (const problem of problems(kind, path, read.text)) log.warn("Part of a guidance file could not be read; what could not be read is left out.", { problem });
    }
    return read.text;
  };
  return {
    async read(kind, name, as) {
      const worded = as === undefined ? guidance : guidance.as(as);
      const part = kind === "tools" ? await worded.tool(name) : await worded.part(name);
      if (part === undefined) return undefined;
      const text = await fileText(kind, part.source.path);
      if (part.format !== "lines" || part.over === undefined || text === undefined) return text;
      // A definition's own lines over the general ones: the merged part, as one part of lines.
      await fileText(kind, part.over.path);
      return `---\n${JSON.stringify(part.header)}\n---\n${part.text}\n`;
    },
  };
}
