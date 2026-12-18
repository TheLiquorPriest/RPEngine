// A definition's header read and written whole: every shipped definition is read as RPH reads it and written back byte for byte when nothing changes;
// each field RPH knows, changed, reads back through RPH's own reader as what was written, and only that field's lines change; `tier` and `lane` are
// written as lines; comments, forms and the fields nobody changed stay as they were.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FileText } from "rp-harness/contracts";
import { DEFINITION_FIELDS, parseDefinition } from "rp-harness/helpers";
import { type HeaderMap, type HeaderValue, readHeader, renamed, rewrite, splitFile } from "../../src/shared/definition-file";

const DIR = join(import.meta.dir, "../../guidance/.agents");
const SHIPPED = readdirSync(DIR)
  .filter((f) => f.endsWith(".md"))
  .map((f) => ({ name: f.slice(0, -3), text: readFileSync(join(DIR, f), "utf8") }));
const NAMES = new Set(SHIPPED.map((d) => d.name));

function rph(name: string, text: string) {
  const file: FileText = { status: "read", path: `.agents/${name}.md`, level: "shipped", kind: "yours", text, start: 1, end: 1, lines: 1, bytes: text.length, hash: "h", modified: 0 };
  return parseDefinition(file, name, [], NAMES);
}

/** The lines of the header that differ between two texts, as the ranges [from, to) of each past their common start and end. */
function changed(a: string, b: string): { a: [number, number]; b: [number, number]; aLines: string[]; bLines: string[] } {
  const aLines = splitFile(a).header;
  const bLines = splitFile(b).header;
  let start = 0;
  while (start < aLines.length && start < bLines.length && aLines[start] === bLines[start]) start++;
  let end = 0;
  while (end < aLines.length - start && end < bLines.length - start && aLines[aLines.length - 1 - end] === bLines[bLines.length - 1 - end]) end++;
  return { a: [start, aLines.length - end], b: [start, bLines.length - end], aLines, bLines };
}

/** A field's own lines in a header, found apart from the module: its line and every line under it up to the next line at the margin that is not a `- `. */
function ownLines(lines: readonly string[], field: string): [number, number] | undefined {
  const start = lines.findIndex((line) => line.startsWith(`${field}:`));
  if (start < 0) return undefined;
  let end = start + 1;
  while (end < lines.length && !/^[^\s-]/.test(lines[end])) end++;
  while (end > start + 1 && /^\s*(#.*)?$/.test(lines[end - 1])) end--;
  return [start, end];
}

const plus = (value: HeaderValue | null | undefined, ...more: string[]): string[] => [...((value as string[] | null | undefined) ?? []), ...more];

/** The text with a header's field on one line saying `value`: its own line where the header has one, else a new line at the header's end. */
function lined(text: string, field: string, value: string): string {
  const own = new RegExp(`^${field}: .*$`, "m");
  return splitFile(text).header.some((line) => own.test(line)) ? text.replace(own, `${field}: ${value}`) : text.replace(/\n---\n/, `\n${field}: ${value}\n---\n`);
}

/** A changed value for each field RPH reads, and what RPH's definition holds for it then. */
const CHANGES: Record<string, (was: HeaderValue | null | undefined) => { value: HeaderValue; read: (d: Record<string, unknown>) => unknown; expected?: unknown }> = {
  description: () => ({ value: "Changed: it says # and \"quotes\".", read: (d) => d.description }),
  model: () => ({ value: "Harbour", read: (d) => d.model }),
  effort: (was) => ({ value: was === "high" ? "low" : "high", read: (d) => d.effort }),
  tools_as: () => ({ value: "text", read: (d) => d.toolsAs }),
  tools: (was) => ({ value: plus(was, "extra_tool"), read: (d) => d.tools }),
  out_of_reach: (was) => ({ value: plus(was, "extra"), read: (d) => d.outOfReach }),
  reads: (was) => ({ value: plus(was, "EXTRA"), read: (d) => d.reads }),
  given: (was) => ({ value: plus(was, "world:scene(full, map)", "chat:history[scene]"), read: (d) => d.given }),
  opening: (was) => ({ value: plus(was, "map:extra"), read: (d) => d.opening }),
  starts: (was) => ({ value: plus(was, "keeper"), read: (d) => d.starts }),
  purposes: (was) => ({ value: { ...((was as HeaderMap | null | undefined) ?? {}), extra: ["a", "b(c, d)"] }, read: (d) => d.purposes }),
  limits: () => ({ value: { calls: 12, time: 30 }, read: (d) => d.limits, expected: { calls: 12, time: 30000 } }),
  skills: (was) => ({ value: { ...((was as HeaderMap | null | undefined) ?? {}), "new-skill": "always" }, read: (d) => d.skills }),
  writer: (was) => ({ value: was === "narrator" ? "keeper" : "narrator", read: (d) => d.writer }),
  tier: (was) => ({ value: was === "staff" ? "head" : "staff", read: (d) => d.tier }),
  lane: (was) => ({ value: was === "record" ? "reply" : "record", read: (d) => d.lane }),
  standing: (was) => ({ value: was !== true, read: (d) => d.standing === true }),
  speaks: (was) => ({ value: plus(was, "@gm", "@character:*", "gm/table"), read: (d) => d.speaks }),
};

describe("every shipped definition", () => {
  test("the module has a change for every field RPH reads", () => {
    expect(Object.keys(CHANGES).sort()).toEqual(DEFINITION_FIELDS.filter((f) => f !== "name").sort());
  });

  for (const { name, text } of SHIPPED) {
    test(`${name}: read whole as RPH reads it, and written back byte for byte`, () => {
      const header = readHeader(text);
      expect(header.unread).toEqual([]);
      const definition = rph(name, text).definition as unknown as Record<string, unknown>;
      const fields = header.fields;
      const mine: Record<string, unknown> = { tools: fields.tools, out_of_reach: fields.out_of_reach ?? [], reads: fields.reads ?? [], given: fields.given ?? [], opening: fields.opening ?? [], starts: fields.starts, purposes: fields.purposes, skills: fields.skills, writer: fields.writer, model: fields.model, effort: fields.effort };
      expect(mine).toEqual({
        tools: definition.tools,
        out_of_reach: definition.outOfReach,
        reads: definition.reads,
        given: definition.given,
        opening: definition.opening,
        starts: definition.starts,
        purposes: definition.purposes,
        skills: definition.skills,
        writer: definition.writer,
        model: definition.model,
        effort: definition.effort,
      });
      expect(rewrite(text, {})).toBe(text);
      const { name: _, ...rest } = fields;
      expect(rewrite(text, rest)).toBe(text);
    });

    test(`${name}: each field changed reads back through RPH as written, and only its lines change`, () => {
      const before = rph(name, text);
      const was = readHeader(text).fields;
      for (const [field, change] of Object.entries(CHANGES)) {
        const { value, read, expected } = change(was[field]);
        const made = rewrite(text, { [field]: value });
        const after = rph(name, made);
        expect({ field, problems: after.problems.map((p) => p.message) }).toEqual({ field, problems: before.problems.map((p) => p.message) });
        expect({ field, read: read(after.definition as unknown as Record<string, unknown>) }).toEqual({ field, read: expected ?? value });
        expect({ field, value: readHeader(made).fields[field] }).toEqual({ field, value });
        expect(splitFile(made).body).toBe(splitFile(text).body);
        const diff = changed(text, made);
        const own = ownLines(diff.bLines, field) as [number, number];
        expect({ field, from: diff.b[0] >= own[0], to: diff.b[1] <= own[1] }).toEqual({ field, from: true, to: true });
        const wasOwn = ownLines(diff.aLines, field);
        if (wasOwn === undefined) expect({ field, removed: diff.a[1] - diff.a[0] }).toEqual({ field, removed: 0 });
        else expect({ field, from: diff.a[0] >= wasOwn[0], to: diff.a[1] <= wasOwn[1] }).toEqual({ field, from: true, to: true });
      }
    });

    test(`${name}: tier and lane are written as lines and read back`, () => {
      const was = readHeader(text).fields;
      const made = rewrite(text, { tier: "staff", lane: "record" });
      expect(made).toBe(lined(lined(text, "tier", "staff"), "lane", "record"));
      expect(readHeader(made).fields).toMatchObject({ tier: "staff", lane: "record" });
      expect(rewrite(made, { tier: "head" })).toBe(lined(lined(text, "tier", "head"), "lane", "record"));
      expect(rewrite(made, { tier: was.tier ?? null, lane: was.lane ?? null })).toBe(text);
    });
  }
});

const FILE = `---
name: gm
description: Runs the world.
model: default # the default connection
# the effort
effort: medium
tools: [world_apply, archive_search]
reads:
  - ALL-AGENTS
  - rules
# What a start for a purpose hands it.
purposes:
  # The map.
  map:
    - world:scene
  perceptions: [chat:history]
skills: { "*": off, combat: always }
custom: kept as it is
---
You run the world.
`;

describe("a header made again", () => {
  test("a field set is changed where it stands with its comment, a new one goes at the end, one taken out loses its own lines only", () => {
    const made = rewrite(FILE, { model: "Flash", effort: null, tools: ["world_apply"], given: ["world:scene"] });
    expect(made).toBe(FILE.replace("model: default #", "model: Flash #").replace("effort: medium\n", "").replace("[world_apply, archive_search]", "[world_apply]").replace("custom: kept as it is\n", "custom: kept as it is\ngiven: [world:scene]\n"));
  });

  test("a copy under a new name carries that name where the old one stood, every other line as it was; a header with none gains it", () => {
    expect(renamed(FILE, "gm-quick")).toBe(FILE.replace("name: gm\n", "name: gm-quick\n"));
    expect(readHeader(renamed("---\ndescription: x\n---\nBody\n", "scout")).fields).toEqual({ description: "x", name: "scout" });
  });

  test("a list keeps its form, and one line that cannot hold a name plain becomes a block", () => {
    expect(rewrite(FILE, { reads: ["rules"] })).toContain("reads:\n  - rules\n# What a start");
    expect(rewrite(FILE, { tools: ["a, b", "c"] })).toContain("tools:\n  - a, b\n  - c\nreads:");
    expect(rewrite(FILE, { tools: ["x: y"] })).toContain('tools: ["x: y"]\n');
    expect(rewrite(FILE, { reads: [] })).toContain("reads: []\n# What a start");
    expect(readHeader(rewrite(FILE, { tools: ["a, b", "c"] })).fields.tools).toEqual(["a, b", "c"]);
  });

  test("a block map changed keeps the entries and the comments it did not change; a one-line map changed becomes a block", () => {
    const made = rewrite(FILE, { purposes: { map: ["world:scene", "file:scratch/scene.md"], batch: [] } });
    expect(made).toContain("purposes:\n  # The map.\n  map:\n    - world:scene\n    - file:scratch/scene.md\n  batch: []\nskills:");
    expect(rewrite(FILE, { skills: { "*": "off", combat: "listed" } })).toContain('skills:\n  "*": off\n  combat: listed\ncustom:');
    expect(rewrite(FILE, { limits: { calls: 4 } })).toContain("custom: kept as it is\nlimits:\n  calls: 4\n---");
  });

  test("a text that would not read plain is quoted, and the body is replaced where it is given", () => {
    const made = rewrite(FILE, { description: "Runs: the world" }, "You run it all.\n");
    expect(made).toContain('description: "Runs: the world"\n');
    expect(readHeader(made).fields.description).toBe("Runs: the world");
    expect(splitFile(made).body).toBe("You run it all.\n");
  });

  test("a file with no header is given one", () => {
    expect(rewrite("Just a body.\n", { description: "New." })).toBe("---\ndescription: New.\n---\nJust a body.\n");
  });
});
