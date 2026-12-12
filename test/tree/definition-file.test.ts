// Single-key YAML writer (`src/shared/definition-file.ts`): sets or removes one key of an agent's YAML
// file while preserving every other line, blank line and comment byte-for-byte, creating a new file when
// none exists, quoting special keys, writing `~` for null, and pruning empty ancestor blocks on removal.

import { describe, expect, test } from "bun:test";
import { YAML } from "bun";
import { removeYamlKey, setYamlKey, setYamlKeys } from "../../src/shared/definition-file";

describe("single-key YAML writer", () => {
  test("creates a new YAML file from empty text for top-level, nested, null (~) and quoted keys", () => {
    const text = setYamlKeys("", [
      { path: ["connection"], value: "fast-conn" },
      { path: ["effort"], value: null },
      { path: ["limits", "calls"], value: 12 },
      { path: ["limits", "seconds"], value: 90 },
      { path: ["pins", "@global/notes/house-style.md"], value: "on" },
      { path: ["skills", "*"], value: "listed" },
      { path: ["session", "character:mara", "profile"], value: "quiet" },
    ]);
    expect(text).toContain("effort: ~\n");
    expect(text).toContain('"*": "listed"\n');
    expect(YAML.parse(text)).toEqual({
      connection: "fast-conn",
      effort: null,
      limits: { calls: 12, seconds: 90 },
      pins: { "@global/notes/house-style.md": "on" },
      skills: { "*": "listed" },
      session: { "character:mara": { profile: "quiet" } },
    });
  });

  test("replaces an existing key while preserving every unrelated line, comment and blank line byte-for-byte", () => {
    const before = [
      "# Top comment for this agent",
      "# Second line of header",
      "",
      "connection: main-conn # keep this comment? No, only this line changes",
      "model: claude-haiku",
      "",
      "# Limits tuned for long scenes",
      "limits:",
      "  # Keep calls small",
      "  calls: 6",
      "  seconds: 120 # two minutes",
      "",
      "as:",
      "  job:",
      "    profile: night-run",
      "",
    ].join("\n");

    const after = setYamlKey(before, ["limits", "calls"], 10);
    const beforeLines = before.split("\n");
    const afterLines = after.split("\n");
    expect(afterLines.length).toBe(beforeLines.length);
    for (let i = 0; i < beforeLines.length; i++) {
      if (i === 9) expect(afterLines[i]).toBe("  calls: 10");
      else expect(afterLines[i]).toBe(beforeLines[i]);
    }
  });

  test("inserts a new sibling key inside an existing mapping block without altering unrelated lines or comments", () => {
    const before = [
      "# Agent tuning",
      "connection: primary",
      "limits:",
      "  # Existing limit",
      "  calls: 4",
      "# Tail note",
      "effort: medium",
      "",
    ].join("\n");

    const after = setYamlKey(before, ["limits", "seconds"], 60);
    expect(after).toContain("# Agent tuning\nconnection: primary\n");
    expect(after).toContain("  # Existing limit\n  calls: 4\n  seconds: 60\n");
    expect(after).toContain("# Tail note\neffort: medium\n");
    expect(YAML.parse(after)).toEqual({
      connection: "primary",
      limits: { calls: 4, seconds: 60 },
      effort: "medium",
    });
  });

  test("removes a key and prunes empty ancestor blocks without touching surrounding comments or keys", () => {
    const before = [
      "# Header comment",
      "connection: primary",
      "as:",
      "  job:",
      "    profile: night",
      "# Footer comment",
      "effort: low",
      "",
    ].join("\n");

    const after = removeYamlKey(before, ["as", "job", "profile"]);
    expect(after).toBe(["# Header comment", "connection: primary", "# Footer comment", "effort: low", ""].join("\n"));
    expect(YAML.parse(after)).toEqual({ connection: "primary", effort: "low" });
  });

  test("removing the only key in a file produces empty text, while setting null writes ~", () => {
    const withNull = setYamlKey("effort: high\n", ["effort"], null);
    expect(withNull).toBe("effort: ~\n");
    expect(YAML.parse(withNull)).toEqual({ effort: null });

    const removed = removeYamlKey(withNull, ["effort"]);
    expect(removed).toBe("");
  });

  test("expands inline flow mappings cleanly when setting or removing a nested key", () => {
    const before = [
      "# Flow limits",
      "limits: { calls: 4, seconds: 60 }",
      "effort: low",
      "",
    ].join("\n");

    const updated = setYamlKey(before, ["limits", "calls"], 8);
    expect(updated).toContain("# Flow limits\n");
    expect(updated).toContain("effort: low\n");
    expect(YAML.parse(updated)).toEqual({ limits: { calls: 8, seconds: 60 }, effort: "low" });

    const removed = removeYamlKey(before, ["limits", "calls"]);
    expect(removed).toContain("# Flow limits\n");
    expect(removed).toContain("effort: low\n");
    expect(YAML.parse(removed)).toEqual({ limits: { seconds: 60 }, effort: "low" });
  });

  test("replaces a ~ parent mapping with a nested block when setting a child key", () => {
    const before = "connection: main\nlimits: ~\neffort: low\n";
    const after = setYamlKey(before, ["limits", "calls"], 5);
    expect(YAML.parse(after)).toEqual({ connection: "main", limits: { calls: 5 }, effort: "low" });
  });

  test("handles YAML keyword and special keys safely via quoting", () => {
    const text = setYamlKeys("", [
      { path: ["pins", "notes/yes"], value: "on" },
      { path: ["tools", "true"], value: "held" },
      { path: ["given", "story:brief"], value: "first" },
      { path: ["reads", "WORLD.md"], value: "on" },
    ]);
    expect(YAML.parse(text)).toEqual({
      pins: { "notes/yes": "on" },
      tools: { true: "held" },
      given: { "story:brief": "first" },
      reads: { "WORLD.md": "on" },
    });
  });
});
