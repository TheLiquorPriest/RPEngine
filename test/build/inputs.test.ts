// The build's check that a bundle holds the same code wherever it is built: a file Bun took from
// outside the repository fails the build. The one exception is a harness linked from a checkout beside
// the repository, of which a bundle may take its sources, its shipped files and the packages it
// installed for itself, and nothing else.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { h } from "preact";
import { elements, textOf } from "../ui/vnodes";
import names from "../../names.json";
import { allowedRoots, outsideOf, ROOT } from "../../scripts/build";
import { buildNames, lockedCommit, packageIdentity, parseChangelog } from "../../scripts/build-identity";
import { compareVersions, tagOf, type Version } from "../../src/shared/build-identity";

const REPO = "/work/extensions/engine";
const HARNESS = "/work/extensions/harness";

describe("where a bundle may take its files from", () => {
  test("a linked harness's sources, shipped files and own packages, and nothing else outside the repository", () => {
    const inputs = [
      "src/app/main.ts",
      "node_modules/preact/dist/preact.mjs",
      "../harness/src/index.ts",
      "../harness/guidance/.prompts/notices.md",
      "../harness/node_modules/@earendil-works/pi-ai/dist/index.js",
      // Bun found it in the node_modules of the checkout the repository sits in.
      "../../node_modules/supports-color/index.js",
      "../harness/test/support.ts",
      "../harness-old/src/index.ts",
    ];
    expect(outsideOf(inputs, REPO, allowedRoots(REPO, HARNESS))).toEqual(["/work/node_modules/supports-color/index.js", "/work/extensions/harness/test/support.ts", "/work/extensions/harness-old/src/index.ts"]);
  });

  test("nothing outside the repository when the harness is installed inside it", () => {
    const inputs = ["node_modules/rp-harness/src/index.ts", "../harness/src/index.ts"];
    expect(outsideOf(inputs, REPO, allowedRoots(REPO, `${REPO}/node_modules/rp-harness`))).toEqual(["/work/extensions/harness/src/index.ts"]);
  });
});

describe("Runtime build inputs (§5.8)", () => {
  const version = "3.2.2.5.00";
  const source = '## 3.2.2.5.00 "Esmeralda" (alpha), 1 Jan 2027\n**Changed**\nA fixture.';
  const commit = "a".repeat(40);
  const pin = "b".repeat(40);
  const manifest = { devDependencies: { "rp-harness": "github:TheLiquorPriest/RPHarness#" + pin } };
  const packages = { "rp-harness": ["rp-harness@github:TheLiquorPriest/RPHarness#bbbbbbb", {}, "TheLiquorPriest-RPHarness-bbbbbbb"] };
  const lock = { workspaces: { "": manifest }, packages };

  test("the ordinal wraps in each release, patches inherit and missing mappings are errors", () => {
    expect(buildNames(version, names)).toEqual({ series: "Yavanna", release: "Estolad", build: "Esmeralda" });
    expect(buildNames("3.2.2.149.01", names).build).toBe("Mimosa");
    expect(buildNames("3.2.1.150.99", names).build).toBe("Adalgrim");
    for (const bad of ["3.2.2.5.0", "3.2.2.05.00", "3.2.2.0.00", "3.2.2.9007199254740992.00", "3.2.9.1.00", "3.9.1.1.00"]) {
      expect(() => buildNames(bad, names)).toThrow();
    }
    for (const builds of [[], [" "], ["A", "A"], [false], ["<a>"]]) expect(() => buildNames(version, { ...names, builds })).toThrow();
  });

  test("numeric components precede channel and a stable tag has no suffix", () => {
    const alpha: Version = { version, type: "alpha" };
    expect(compareVersions({ ...alpha, version: "3.2.2.10.00" }, { version: "3.2.2.9.99", type: "stable" })).toBe(1);
    expect(compareVersions({ version, type: "beta" }, alpha)).toBe(1);
    expect(compareVersions({ version, type: "rc" }, { version, type: "beta" })).toBe(1);
    expect(compareVersions({ version, type: "rc" }, { version, type: "stable" })).toBe(-1);
    expect(compareVersions({ version: "dev", type: "rc" }, alpha)).toBeNull();
    expect(tagOf({ version, type: "stable" })).toBe("v" + version);
  });

  test("patch headings, upgrade notes and unfamiliar sections stay plain text", () => {
    const hostile = '<img src=x onerror="alert(1)"> [label](javascript:void(0))';
    const entries = parseChangelog([
      source, "**To know before you update**", "Fixture caution.", "## Unfamiliar", hostile,
      '## 3.2.2.4.10 (patch of "Drogo", alpha), 2 Dec 2026', "**Mended**", "Later patch.",
      "## 3.2.2.4.09 (patch, alpha), 1 Dec 2026", "**Added**", "Earlier patch.",
    ].join("\r\n"), names);
    expect(entries.map(item => item.build)).toEqual(["Esmeralda", "Drogo", "Drogo"]);
    const shown = h("pre", null, entries[0].sections[2].text);
    expect(textOf(shown)).toContain(hostile);
    expect(elements(shown).map(item => item.type)).toEqual(["pre"]);
    expect(entries[0].sections.slice(1)).toEqual([
      { kind: "upgrade", text: "Fixture caution." }, { kind: "text", text: "## Unfamiliar\n" + hostile },
    ]);
    for (const bad of ["", source + "\n" + source, source.replace("alpha", "preview"), source.replace("Esmeralda", "Drogo"),
      source.replace("1 Jan", "31 Feb"), source.replace(".00", ".x"), source.split("\n")[0]]) {
      expect(() => parseChangelog(bad, names)).toThrow();
    }
  });

  test("the workspace must carry the entire matching GitHub pin even when the package marker agrees", () => {
    expect(lockedCommit(manifest, lock)).toBe(pin);
    const other = { devDependencies: { "rp-harness": manifest.devDependencies["rp-harness"].slice(0, -1) + "c" } };
    expect(() => lockedCommit(other, lock)).toThrow();
    expect(() => lockedCommit({ ...manifest, dependencies: other.devDependencies }, lock)).toThrow();
    expect(() => lockedCommit(manifest, { ...lock, packages: {} })).toThrow();
    expect(() => lockedCommit(manifest, { ...lock, packages: { ...packages, "x/rp-harness": [] } })).toThrow();
  });

  test("ordinary builds need no tag or contract and a partial or conflicting release fails closed", async () => {
    expect(await packageIdentity(ROOT, "dev", null)).toEqual({ state: "unverified", id: "dev" });
    const root = mkdtempSync(join(tmpdir(), "build-inputs-"));
    try {
      for (const [file, body] of Object.entries({ VERSION: version, "names.json": JSON.stringify(names), "CHANGELOG.md": source,
        "package.json": JSON.stringify(manifest), "bun.lock": JSON.stringify(lock) })) writeFileSync(join(root, file), body);
      const id = commit.slice(0, 8);
      const harness = { version: "1.2.2.5.01", type: "alpha", tag: "v1.2.2.5.01-alpha", tagObject: "d".repeat(40), tagCommit: pin };
      const proof = { commit, version, type: "alpha", repository: root, harness };
      const check = (value: unknown) => packageIdentity(root, id, commit, JSON.stringify(value));
      expect(await packageIdentity(root, id + "-dirty.42", commit)).toEqual({ state: "unverified", id: id + "-dirty.42" });
      await expect(check({})).rejects.toThrow("Engine release");
      for (const bad of [{ version: "3.2.2.4.13" }, { type: "stable" }, { commit: pin }]) {
        await expect(check({ ...proof, ...bad })).rejects.toThrow("Engine release");
      }
      for (const bad of [{ tagCommit: pin.slice(0, -1) + "a" }, { tagObject: "" }, { tag: "v1.2.2.5.00-alpha" }]) {
        await expect(check({ ...proof, harness: { ...harness, ...bad } })).rejects.toThrow("Harness release");
      }
      await expect(check(proof)).rejects.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
