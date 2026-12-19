// Release-script pre-push and built-output scanning: verifies `scripts/release.sh check`,
// `cut ... --dry-run` failing fast on missing or failing pre-push hooks before building in `.verify/`,
// and `check_built_dist` rejecting machine home paths in built `dist/` files.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";

const RELEASE_SH = resolve(import.meta.dir, "../../scripts/release.sh");
const TEST_AUTHOR_NAME = "Example Maintainer";
const TEST_AUTHOR_EMAIL = "maintainer@example.invalid";

interface RunResult {
  code: number;
  out: string;
  err: string;
}

const roots: string[] = [];

afterEach(async () => {
  while (roots.length > 0) {
    const dir = roots.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function run(cmd: string[], cwd: string, env?: Record<string, string | undefined>): RunResult {
  const merged: Record<string, string | undefined> = env ? { ...process.env, ...env } : { ...process.env };
  if (env) {
    for (const [key, val] of Object.entries(env)) {
      if (val === undefined) delete merged[key];
    }
  }
  const proc = Bun.spawnSync(cmd, {
    cwd,
    env: merged,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: proc.exitCode,
    out: proc.stdout.toString(),
    err: proc.stderr.toString(),
  };
}

function git(cwd: string, args: string[]): RunResult {
  const res = run(["git", ...args], cwd);
  if (res.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${res.code}): ${res.err || res.out}`);
  }
  return res;
}

async function makeTempRepo(options: { withReleaseFiles?: boolean } = {}): Promise<{ root: string; repo: string; hookPath: string }> {
  const root = await mkdtemp(join(tmpdir(), "rpe-release-scan-"));
  roots.push(root);
  const repo = join(root, "repo");
  await mkdir(repo, { recursive: true });
  git(repo, ["init", "-q", "-b", "release/1.2.3"]);
  git(repo, ["config", "user.name", TEST_AUTHOR_NAME]);
  git(repo, ["config", "user.email", TEST_AUTHOR_EMAIL]);

  await writeFile(join(repo, "VERSION"), "1.2.3.4.00\n");
  await writeFile(join(repo, "CHANGELOG.md"), "## 1.2.3.4.00\n\n- Added pre-build hygiene scan.\n");
  // Exercise the real release gates in the synthetic repository, including their source inputs.
  const sources = [
    "scripts/check-plan-manifest.ts", "src/turn/ledger.ts", "src/store/store.ts",
    "src/store/projections/index.ts", "src/story/routes.ts", "src/play/due.ts", "src/turn/rooms/controls.ts",
  ];
  if (options.withReleaseFiles) {
    sources.push("scripts/build-identity.ts", "scripts/proof/gate/pin.ts", "scripts/proof/route/pin.ts",
      "src/shared/build-identity.ts", "src/shared/json.ts");
    const harness = join(repo, "node_modules/rp-harness");
    await mkdir(harness, { recursive: true });
    await writeFile(join(harness, "CHANGELOG.md"), '## 1.2.3.4.00 "Tide" (alpha), 1 Nov 2026\n\nA change.\n');
    await writeFile(join(harness, "names.json"), JSON.stringify({ series: { "1.2": "Harbour" }, releases: { "1.2.3": "Coast" }, builds: ["Tide"] }));
    await writeFile(join(repo, ".gitignore"), ".verify/\n.verify.last-cut\ndist/\n");
    await mkdir(join(repo, "docs"), { recursive: true });
    await writeFile(join(repo, "docs", "guide.md"), "# Guide\n");
    await writeFile(join(repo, "LICENSE"), "Copyright (c) 2026 Example. All rights reserved.\n");
    await writeFile(join(repo, "README.md"), "# Example\n");
    await writeFile(join(repo, "NOTICE"), "Notice\n");
    await writeFile(join(repo, "THIRD-PARTY-NOTICES.md"), "Third-party notices\n");
    await writeFile(join(repo, "spindle.json"), JSON.stringify({ name: "example-ext", version: "0.0.0" }, null, 2) + "\n");
    await writeFile(join(repo, "package.json"), JSON.stringify({ name: "example-pkg", version: "0.0.0", type: "module", engines: { bun: ">=1.0.0" }, bin: {} }, null, 2) + "\n");
  }
  for (const path of sources) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await copyFile(resolve(import.meta.dir, "../..", path), join(repo, path));
  }
  git(repo, ["add", "."]);
  git(repo, ["commit", "-q", "-m", "Initial release commit"]);

  if (options.withReleaseFiles) git(repo, ["tag", "-a", "v1.2.3.4.00-alpha", "-m", "Tide"]);
  const hookPath = join(repo, ".git", "hooks", "pre-push");
  await rm(hookPath, { force: true });
  return { root, repo, hookPath };
}

async function writeHook(hookPath: string, script: string, executable = true): Promise<void> {
  await mkdir(join(hookPath, ".."), { recursive: true });
  await writeFile(hookPath, script);
  await chmod(hookPath, executable ? 0o755 : 0o644);
}

async function writeFakeBun(root: string): Promise<string> {
  const binDir = join(root, "bin");
  await mkdir(binDir, { recursive: true });
  const fakeBun = join(binDir, "bun");
  const realBun = process.execPath;
  const script = `#!/usr/bin/env bash
set -euo pipefail
case "\${1:-}" in
  install) exit 0 ;;
  run)
    case "\${2:-}" in
      api|settings|reference|tables) exit 0 ;;
      build)
        mkdir -p dist
        if [ -n "\${TEST_DIST_POISON:-}" ]; then
          printf 'const leak = "%s";\\n' "$TEST_DIST_POISON" > dist/rpe.js
        else
          printf 'console.log("clean bundle");\\n' > dist/rpe.js
        fi
        if [ -n "\${TEST_DS_STORE_POISON:-}" ]; then
          printf 'ignored=%s\\n' "$TEST_DS_STORE_POISON" > dist/.DS_Store
        fi
        exit 0
        ;;
      *) exit 1 ;;
    esac
    ;;
  x)
    if [ "\${2:-}" = "tsc" ] && [ "\${3:-}" = "--version" ]; then
      echo "Version 5.0.0"
      exit 0
    fi
    exit 0
    ;;
  dist/rpe.js)
    if [ "\${2:-}" = "--version" ]; then
      printf 'rpe %s\\n' "$(git rev-parse --short=8 HEAD)"
      exit 0
    fi
    exit 0
    ;;
  -e)
    exec "${realBun}" "$@"
    ;;
  *)
    exec "${realBun}" "$@"
    ;;
esac
`;
  await writeFile(fakeBun, script);
  await chmod(fakeBun, 0o755);
  return fakeBun;
}

describe("scripts/release.sh hygiene and privacy scans", () => {
  test("missing or non-executable pre-push hook fails closed on check and cut --dry-run", async () => {
    const { repo, hookPath } = await makeTempRepo();

    const checkMissing = run([RELEASE_SH, "check"], repo);
    expect(checkMissing.code).not.toBe(0);
    expect(checkMissing.err).toContain("pre-push hook is missing or cannot run");

    const dryMissing = run([RELEASE_SH, "cut", "alpha", "--dry-run"], repo);
    expect(dryMissing.code).not.toBe(0);
    expect(dryMissing.err).toContain("pre-push hook is missing or cannot run");
    expect(existsSync(join(repo, ".verify"))).toBe(false);

    await writeHook(hookPath, "#!/bin/sh\nexit 0\n", false);
    const checkNonExec = run([RELEASE_SH, "check"], repo);
    expect(checkNonExec.code).not.toBe(0);
    expect(checkNonExec.err).toContain("pre-push hook is missing or cannot run");
  });

  test("failing pre-push hook rejects check and cut --dry-run immediately before .verify/ builds anything", async () => {
    const { root, repo, hookPath } = await makeTempRepo();
    const remote = join(root, "origin.git");
    git(root, ["init", "-q", "--bare", remote]);
    git(repo, ["remote", "add", "origin", remote]);
    git(repo, ["push", "-q", "-u", "origin", "release/1.2.3"]);

    await writeFile(join(repo, "notes.txt"), "contains canary-private-token in unpushed commit\n");
    git(repo, ["add", "notes.txt"]);
    git(repo, ["commit", "-q", "-m", "Add unpushed canary"]);

    await writeHook(
      hookPath,
      `#!/bin/sh
set -eu
remote="\${1:-origin}"
while read -r local_ref local_sha remote_ref remote_sha; do
  if git log -p "$local_sha" --not "--remotes=$remote" | grep -q "canary-private-token"; then
    echo "pre-push: refused $local_ref -> $remote_ref: private canary hit" >&2
    exit 1
  fi
done
`,
    );

    const checkRes = run([RELEASE_SH, "check"], repo);
    expect(checkRes.code).not.toBe(0);
    expect(checkRes.err).toContain("private canary hit");
    expect(checkRes.err).toContain("pre-push check failed");

    const cutRes = run([RELEASE_SH, "cut", "alpha", "--dry-run"], repo);
    expect(cutRes.code).not.toBe(0);
    expect(cutRes.err).toContain("private canary hit");
    expect(existsSync(join(repo, ".verify"))).toBe(false);
  });

  test("passing pre-push hook succeeds on release.sh check", async () => {
    const { root, repo, hookPath } = await makeTempRepo();
    const remote = join(root, "origin.git");
    git(root, ["init", "-q", "--bare", remote]);
    git(repo, ["remote", "add", "origin", remote]);

    // Pushed commits are excluded when scanning unpushed history against origin.
    await writeFile(join(repo, "pushed.txt"), "canary-private-token\n");
    git(repo, ["add", "pushed.txt"]);
    git(repo, ["commit", "-q", "-m", "Already pushed commit"]);
    git(repo, ["push", "-q", "-u", "origin", "release/1.2.3"]);

    await writeFile(join(repo, "clean.txt"), "neutral invented story text\n");
    git(repo, ["add", "clean.txt"]);
    git(repo, ["commit", "-q", "-m", "Clean unpushed commit"]);

    await writeHook(
      hookPath,
      `#!/bin/sh
set -eu
remote="\${1:-origin}"
seen=0
while read -r local_ref local_sha remote_ref remote_sha; do
  seen=1
  if git log -p "$local_sha" --not "--remotes=$remote" | grep -q "canary-private-token"; then
    echo "pre-push: refused: canary hit" >&2
    exit 1
  fi
done
[ "$seen" -eq 1 ]
`,
    );

    const res = run([RELEASE_SH, "check"], repo);
    expect(res.code).toBe(0);
    expect(res.out).toContain("check passed");
  });

  test("check_built_dist rejects machine home paths in built dist/ and ignores .DS_Store", async () => {
    const { root, repo, hookPath } = await makeTempRepo({ withReleaseFiles: true });
    await writeHook(hookPath, "#!/bin/sh\ncat >/dev/null\nexit 0\n");
    const fakeBun = await writeFakeBun(root);
    const homeDir = process.env.HOME || `/home/${userInfo().username}`;

    for (const noRg of ["", "1"]) {
      const poisoned = run([RELEASE_SH, "cut", "alpha", "--dry-run"], repo, {
        BUN: fakeBun, RPH_REPO: repo,
        TEST_DIST_POISON: join(homeDir, "secret-project"),
        LRE_NO_RG: noRg || undefined,
      });
      expect(poisoned.code).not.toBe(0);
      expect(poisoned.err).toContain("contain a local path or owner identifier");
      expect(existsSync(join(repo, ".verify", ".tree"))).toBe(false);
    }

    const clean = run([RELEASE_SH, "cut", "alpha", "--dry-run"], repo, {
      BUN: fakeBun, RPH_REPO: repo,
      TEST_DIST_POISON: "",
      TEST_DS_STORE_POISON: join(homeDir, "ignored-finder-meta"),
    });
    expect(clean.code, clean.err).toBe(0);
    expect(clean.out).toContain("dry run: the tree is in");
    expect(existsSync(join(repo, ".verify", ".tree", "dist", "rpe.js"))).toBe(true);
    expect(existsSync(join(repo, ".verify", ".tree", "LICENSE"))).toBe(true);
  });
});
