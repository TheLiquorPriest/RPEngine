#!/usr/bin/env bash
# Cuts and publishes a build of RPE.
#
#   scripts/release.sh cut <alpha|beta|rc|stable> [--dry-run]
#   scripts/release.sh check
#   scripts/release.sh publish
#
# check: runs the repository's local pre-push hygiene and privacy hook on HEAD, verifies the plan manifest,
# builds a fresh dist/, and runs the real-Linux container runtime check before cutting or pushing.
#
# cut: the committed tree is first checked with the local pre-push hygiene and privacy hook, then built in a
# clean checkout (.verify/) and checked: the generated documents are current, src typechecks, the build says
# its own id, two builds are the same, the built dist/ files contain no machine home paths or account
# identifiers, and the built dist/ passes the real-Linux container runtime check. The built files are then
# written to the install repository, which is the one Lumiverse installs RPE from and holds nothing else. Its
# channel branches carry the names of the branches here that a build is cut from: alpha (from release/A.B.C),
# dev (beta and rc, from dev), main (stable, from main). The source commit and the built-files commit get the
# same tag, v<VERSION>-<type> (no suffix for stable). Nothing leaves this machine. --dry-run stops once the
# built tree is assembled and writes nothing outside .verify/. Finder's .DS_Store files, which macOS may drop
# into any folder at any moment, are left out of the comparison of the two builds, the assembled tree, its
# count and the install repository's commit; nothing else is left out. A folder the script removes (the
# build's dist, left from the last cut and again between the two builds, and the assembled tree) is cleared of
# those files first and the removal is tried a few times, so one dropped in while it goes does not stop the
# cut; if something else stays in the way, the script says what.
#
# A build carries its entry in CHANGELOG.md, under the heading "## <VERSION>": what a user sees added, changed
# and mended, and what to know before updating. The cut refuses a version with no entry, the file goes into
# the install repository's tree with the built files, and cut and publish both print the entry, for the report
# of the build.
#
# publish: pushes exactly what the last cut made: this repository's branch and tag, and the install
# repository's built-files commit to its channel with the tag. Cut first, play the build in the environment,
# then publish.
#
# VERSION (A.B.C.D.aa) at the root names the build. Environment: BUN (the Bun to build with, default bun),
# RPE_INSTALL_REPO (default ../lumirpengine), RPH_REPO (default ../rpharness).
# RPE_UPDATE_SIGNING_KEY is the external Ed25519 private PEM path, required
# for every real cut. Keep the same signing key across releases. Only its
# public half goes into dist/. An unsigned --dry-run uses the source key.
# RPE_RELEASE_SEQ is a strictly increasing positive safe integer across
# channels. It defaults to the Unix time in seconds at the start of the cut.
set -euo pipefail

say() { printf '%s\n' "$*"; }
die() { printf 'release: %s\n' "$*" >&2; exit 2; }

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
BUN="${BUN:-bun}"
# The package's scripts start `bun` themselves, so a Bun named by path leads PATH too.
case "$BUN" in */*) PATH="$(dirname "$BUN"):$PATH"; export PATH ;; esac
INSTALL="${RPE_INSTALL_REPO:-$ROOT/../lumirpengine}"
V="$ROOT/.verify"
LAST="$V.last-cut"

sums() { (cd "$1" && find . -type f ! -name .DS_Store | LC_ALL=C sort | while read -r f; do if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$f"; else sha256sum "$f"; fi; done); }
# Removes the .DS_Store files Finder dropped under a folder.
nofinder() { find "$1" -name .DS_Store -type f -exec rm -f {} +; }
# Removes a folder, though Finder may drop a .DS_Store into it while it goes and so stop the removal on
# "Directory not empty": those files go first and the removal is tried again, five times, a second apart. A
# folder that still stands is listed (the first twenty entries) and the cut stops.
remove() {
  local dir="$1" try why=""
  for try in 1 2 3 4 5; do
    [ -e "$dir" ] || return 0
    nofinder "$dir" 2>/dev/null || true
    why="$(rm -rf "$dir" 2>&1)" || true
    [ -e "$dir" ] || return 0
    sleep 1
  done
  printf 'release: what is in the way in %s:\n' "$dir" >&2
  { find "$dir" 2>&1 | head -20 >&2; } || true
  die "$dir would not go after five tries (${why:-rm said nothing})"
}

# One build's entry in the changelog, read on standard input: from its heading "## <version>" to the next build's.
entry() { awk -v v="$1" 'BEGIN { h = "## " v } !on && index($0, h) == 1 && (length($0) == length(h) || substr($0, length(h) + 1, 1) ~ /[ ,]/) { on = 1; print; next } on && /^## / { exit } on { print }'; }

# Runs the repository's pre-push hygiene and privacy hook on a source commit before building or publishing.
check_source() {
  local src="${1:-}"
  [ -n "$src" ] || src="$(git rev-parse --verify HEAD)"
  local branch common_dir hook zero="0000000000000000000000000000000000000000"
  branch="$(git rev-parse --abbrev-ref HEAD)"
  common_dir="$(git rev-parse --path-format=absolute --git-common-dir)"
  hook="$common_dir/hooks/pre-push"
  [ -x "$hook" ] || die "the pre-push hook is missing or cannot run ($hook)"
  local local_ref="HEAD" remote_ref="HEAD"
  if [ "$branch" != "HEAD" ]; then
    local_ref="refs/heads/$branch"
    remote_ref="refs/heads/$branch"
  fi
  printf '%s %s %s %s\n' "$local_ref" "$src" "$remote_ref" "$zero" | "$hook" origin || die "pre-push check failed"
}

# Scans a built dist/ directory for machine home paths or account identifiers before packaging.
check_built_dist() {
  local dir="${1:-}"
  [ -d "$dir" ] || die "built dist directory is missing ($dir)"
  local me users_dir="Users"
  me="$(id -un)" || die "couldn't read this account's name for the dist check"
  [ -n "$me" ] || die "account name is empty"

  local rg_bin="" candidate
  for candidate in "$(command -v rg 2>/dev/null || true)" /opt/homebrew/bin/rg /usr/local/bin/rg; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then rg_bin="$candidate"; break; fi
  done

  local pat_file hits_file rc=0
  pat_file="$(mktemp "${TMPDIR:-/tmp}/lre-dist-pats.XXXXXX")" || die "couldn't create pattern file for dist check"
  hits_file="$(mktemp "${TMPDIR:-/tmp}/lre-dist-hits.XXXXXX")" || { rm -f "$pat_file"; die "couldn't create output file for dist check"; }
  {
    if [ -n "${HOME:-}" ]; then printf '%s\n' "$HOME"; fi
    printf '/%s/%s\n' "$users_dir" "$me"
    printf '/home/%s\n' "$me"
    case "$me" in
      *.*|*_*) printf '%s\n' "$me" ;;
    esac
    local common_dir dist_terms
    common_dir="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
    dist_terms="${LRE_DIST_TERMS:-${common_dir:+$common_dir/info/dist-terms.txt}}"
    if [ -n "$dist_terms" ] && [ -r "$dist_terms" ]; then
      grep -v '^[[:space:]]*$' "$dist_terms" || true
    fi
  } > "$pat_file"

  if [ -n "$rg_bin" ] && [ -z "${LRE_NO_RG:-}" ]; then
    "$rg_bin" --no-config --no-ignore --hidden --no-heading -H -a -n --color never -F -i --glob '!.DS_Store' -f "$pat_file" "$dir" > "$hits_file" 2>&1 || rc=$?
  else
    grep -r -a -n -F -i -H --exclude='.DS_Store' -f "$pat_file" "$dir" > "$hits_file" 2>&1 || rc=$?
  fi
  rm -f "$pat_file"

  case "$rc" in
    0)
      head -n 15 "$hits_file" >&2
      rm -f "$hits_file"
      die "built files under $dir contain a local path or owner identifier"
      ;;
    1)
      rm -f "$hits_file"
      return 0
      ;;
    *)
      cat "$hits_file" >&2
      rm -f "$hits_file"
      die "the built files' path check failed (exit $rc)"
      ;;
  esac
}

publish() {
  [ -f "$LAST" ] || die "nothing cut here waits to be published"
  local TAG="" CHANNEL="" BRANCH="" SRC="" BUILT=""
  # shellcheck disable=SC1090
  . "$LAST"
  # The record names commits, and only those are pushed: a branch that has moved since is refused, not published.
  [ "$(git -C "$ROOT" rev-parse -q --verify "refs/tags/$TAG^{commit}" || true)" = "$SRC" ] || die "the tag $TAG in this repository is not on the commit that was cut ($SRC)"
  [ "$(git -C "$INSTALL" rev-parse -q --verify "refs/tags/$TAG^{commit}" || true)" = "$BUILT" ] || die "the tag $TAG in the install repository is not on the built files that were cut ($BUILT)"
  [ "$(git -C "$INSTALL" rev-parse -q --verify "refs/heads/$CHANNEL" || true)" = "$BUILT" ] || die "the channel $CHANNEL has moved since the cut: it is not the build that was played"
  git -C "$ROOT" merge-base --is-ancestor "$SRC" "refs/heads/$BRANCH" || die "the branch $BRANCH no longer holds the commit that was cut"
  git -C "$ROOT" push --atomic origin "refs/heads/$BRANCH" "refs/tags/$TAG"
  git -C "$INSTALL" push --atomic origin "$BUILT:refs/heads/$CHANNEL" "refs/tags/$TAG"
  rm -f "$LAST"
  say "published $TAG: source $BRANCH, channel $CHANNEL"
  local version="${TAG#v}"; version="${version%-*}"
  say "its entry in the changelog:"
  git -C "$ROOT" show "$SRC:CHANGELOG.md" 2>/dev/null | entry "$version" || true
}

cut() {
  local type="${1:-}" dry=0
  [ "${2:-}" = "--dry-run" ] && dry=1
  local signing_key="${RPE_UPDATE_SIGNING_KEY:-}"
  unset RPE_UPDATE_SIGNING_KEY RPE_RELEASE_PUBLIC_PEM
  export RPE_RELEASE_SEQ="${RPE_RELEASE_SEQ-$(date +%s)}"
  "$BUN" -e '
    const seq = process.env.RPE_RELEASE_SEQ;
    if (!/^[1-9][0-9]*$/.test(seq) || !Number.isSafeInteger(Number(seq))) process.exit(1);
  ' || die "RPE_RELEASE_SEQ must be a positive safe integer"
  if [ -n "$signing_key" ]; then
    [ -f "$signing_key" ] && [ -r "$signing_key" ] || die "RPE_UPDATE_SIGNING_KEY must name a readable PEM file"
    RPE_RELEASE_PUBLIC_PEM="$("$BUN" -e '
      import { createPrivateKey, createPublicKey } from "node:crypto";
      const key = createPrivateKey(await Bun.file(process.argv[1]).text());
      if (key.asymmetricKeyType !== "ed25519") throw Error("Expected Ed25519");
      const pem = k => k.export({type:"spki",format:"pem"});
      const value = pem(createPublicKey(key));
      const path = process.env.RPE_UPDATE_PUBLIC_KEY;
      if (path && pem(createPublicKey(await Bun.file(path).text())) !== value) throw Error("Mismatched update keys");
      process.stdout.write(value);
    ' "$signing_key")" || die "Check the Ed25519 signing key"
    export RPE_RELEASE_PUBLIC_PEM
  elif [ "$dry" = 0 ]; then
    die "RPE_UPDATE_SIGNING_KEY is required for a signed cut"
  fi
  local channel branch
  branch="$(git rev-parse --abbrev-ref HEAD)"
  case "$type" in
    alpha) channel=alpha; case "$branch" in release/*) ;; *) die "an alpha build is cut from a release/A.B.C branch, and this is $branch" ;; esac ;;
    beta | rc) channel=dev; [ "$branch" = dev ] || die "a $type build is cut from dev, and this is $branch" ;;
    stable) channel=main; [ "$branch" = main ] || die "a stable build is cut from main, and this is $branch" ;;
    *) die "the type is alpha, beta, rc or stable" ;;
  esac
  [ -z "$(git status --porcelain)" ] || die "the tree has changes that are not committed"
  local version; version="$(tr -d ' \n\r' < VERSION)"
  printf '%s' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\.[0-9]{2}$' || die "VERSION is not A.B.C.D.aa: $version"
  local a b c d aa
  IFS=. read -r a b c d aa <<EOF
$version
EOF
  # The build's entry in the changelog: a heading for this version, and something under it.
  [ -n "$(entry "$version" < CHANGELOG.md 2>/dev/null | sed 1d | tr -d '[:space:]')" ] || die "CHANGELOG.md has no entry for $version: write what the build adds, changes and mends under the heading \"## $version\""
  local src id tag
  src="$(git rev-parse HEAD)"; id="$(git rev-parse --short=8 HEAD)"
  check_source "$src"
  "$BUN" "$ROOT/scripts/check-plan-manifest.ts" "$ROOT" || die "check-plan-manifest refused this commit"
  "$BUN" "$ROOT/scripts/check-kernel-execution.ts" || die "check-kernel-execution refused this commit"
  "$BUN" "$ROOT/scripts/check-boundaries.ts" || die "check-boundaries refused this commit"
  "$BUN" "$ROOT/scripts/check-no-stubs-or-mini-widgets.ts" || die "check-no-stubs-or-mini-widgets refused this commit"
  tag="v$version"; [ "$type" = stable ] || tag="$tag-$type"
  if [ "$dry" = 0 ]; then
    [ -f "$LAST" ] && die "a cut waits to be published or thrown away ($LAST): publish it, or undo it as the cut-build skill says"
    git rev-parse -q --verify "refs/tags/$tag" >/dev/null && die "the tag $tag exists: raise VERSION"
    [ -d "$INSTALL/.git" ] || die "the install repository is not at $INSTALL"
    git -C "$INSTALL" rev-parse -q --verify "refs/tags/$tag" >/dev/null && die "the tag $tag exists in the install repository: an earlier cut was left half done; undo it there first"
    [ -z "$(git -C "$INSTALL" status --porcelain)" ] || die "the install repository has changes that are not committed"
  fi

  # The clean checkout: this commit and nothing else.
  if ! git worktree list --porcelain | grep -qx "worktree $V"; then git worktree add -q --detach "$V" "$src"; fi
  git -C "$V" checkout -q -f --detach "$src"
  remove "$V/dist"
  git -C "$V" clean -fdxq -e node_modules
  (
    cd "$V"
    "$BUN" install --frozen-lockfile >/dev/null
    for g in api settings reference tables; do "$BUN" run "$g" >/dev/null; done
    "$BUN" scripts/operations.ts --check >/dev/null
    [ -z "$(git status --porcelain)" ] || { git status --short >&2; die "the generated documents are not current: run the five generators and commit"; }
    # The typecheck's own exit says nothing here (dev/preview is outside the build and may fail it), so its
    # lines are read: any error outside dev/preview refuses the build. It must have run to be believed.
    "$BUN" x tsc --version >/dev/null || die "the typecheck did not run"
    checked="$("$BUN" x tsc --noEmit -p . 2>&1 || true)"
    faults="$(printf '%s\n' "$checked" | grep -v '^dev/preview/' | grep 'error TS' || true)"
    [ -z "$faults" ] || { printf '%s\n' "$faults" | head -20 >&2; die "src does not typecheck"; }
    # Both builds must verify the installed Harness against its own annotated tag.
    # The sibling checkout may already be on the next version.
    rph_repo="${RPH_REPO:-$ROOT/../rpharness}"
    if [ ! -d "$rph_repo/.git" ] && [ ! -f "$rph_repo/.git" ]; then
      main_root="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
      if [ -d "$main_root/../rpharness" ]; then rph_repo="$main_root/../rpharness"; fi
    fi
    RPE_RELEASE_PROVENANCE="$("$BUN" -e '
      import { execFileSync } from "node:child_process";
      import { parseChangelog, tagOf } from "./scripts/build-identity";
      const [, version, type, commit, repository] = process.argv;
      const read = name => Bun.file("node_modules/rp-harness/" + name);
      const [head] = parseChangelog(await read("CHANGELOG.md").text(), await read("names.json").json());
      const tag = tagOf(head);
      const resolve = suffix => execFileSync("git", ["--no-replace-objects", "-C", repository,
        "rev-parse", "--verify", "refs/tags/" + tag + suffix], { encoding: "utf8" }).trim();
      const harness = { version: head.version, type: head.type, tag, tagObject: resolve(""), tagCommit: resolve("^{commit}") };
      console.log(JSON.stringify({ version, type, commit, repository, harness }));
    ' "$version" "$type" "$src" "$rph_repo")"
    export RPE_RELEASE_PROVENANCE
    "$BUN" run build >/dev/null
    [ "$("$BUN" dist/rpe.js --version | head -1)" = "rpe $id" ] || die "the build does not say rpe $id"
    sums dist > "$V.sums-1"
    remove dist
    "$BUN" run build >/dev/null
    sums dist > "$V.sums-2"
    cmp -s "$V.sums-1" "$V.sums-2" || die "two builds of the same commit differ"
    rm -f "$V.sums-1" "$V.sums-2"
    check_built_dist "$V/dist"
    "$BUN" "$V/scripts/verify-linux-runtime.ts" "$V/dist" || die "real-Linux container runtime check failed"
  )

  # The tree Lumiverse installs: the built files, the manifest with this version, and what a reader needs.
  local tree="$V/.tree"
  remove "$tree"; mkdir -p "$tree"
  cp -R "$V/dist" "$tree/dist"
  cp -R "$V/docs" "$tree/docs"
  cp "$V/LICENSE" "$V/README.md" "$V/CHANGELOG.md" "$V/NOTICE" "$V/THIRD-PARTY-NOTICES.md" "$tree/"
  RPE_VERSION="$version" RPE_SEMVER="$a.$b.$c+$d.$aa" "$BUN" -e '
    const dir = process.argv[1], out = process.argv[2];
    const manifest = JSON.parse(await Bun.file(dir + "/spindle.json").text());
    manifest.version = process.env.RPE_VERSION;
    await Bun.write(out + "/spindle.json", JSON.stringify(manifest, null, 2) + "\n");
    // No dependencies are declared: Lumiverse installs none for an extension whose built files are tracked.
    const pkg = JSON.parse(await Bun.file(dir + "/package.json").text());
    const lean = { name: pkg.name, version: process.env.RPE_SEMVER, private: true, license: "SEE LICENSE IN LICENSE", type: pkg.type, engines: pkg.engines, bin: pkg.bin };
    await Bun.write(out + "/package.json", JSON.stringify(lean, null, 2) + "\n");
  ' "$V" "$tree"
  if [ -n "$signing_key" ]; then
    RPE_VERSION="$version" RPE_CHANNEL="$type" RPE_INSTALL_TAG="$tag" "$BUN" -e '
      import { createHash, createPrivateKey, sign, verify } from "node:crypto";
      import { stat } from "node:fs/promises";
      import { join } from "node:path";
      const [treeDir, keyPath] = process.argv.slice(1);
      const version = process.env.RPE_VERSION!;
      const channel = process.env.RPE_CHANNEL!;
      const filename = {alpha:"manifest.json", beta:"manifest-beta.json", rc:"manifest-rc.json", stable:"manifest.json"}[channel];
      // A later RC replaces the dev tree. Each manifest must still address
      // the exact bytes it signed, including the previous beta on that branch.
      const rawBase = "https://raw.githubusercontent.com/TheLiquorPriest/LumiRPEngine/" + process.env.RPE_INSTALL_TAG + "/";
      const files: { path: string; size: number; sha256: string; url: string }[] = [];
      for await (const rel of new Bun.Glob("**/*").scan({ cwd: treeDir, dot: true, onlyFiles: true })) {
        if (rel.split("/").some(p => p === ".git" || p === ".DS_Store") || /^manifest[^/]*\.json$/.test(rel)) continue;
        const full = join(treeDir, rel);
        const info = await stat(full);
        const sha = createHash("sha256");
        for await (const chunk of Bun.file(full).stream()) sha.update(chunk);
        files.push({ path: rel, size: info.size, sha256: sha.digest("hex"), url: rawBase + rel });
      }
      files.sort((a, b) => (a.path < b.path ? -1 : 1));
      const seqNum = Number(process.env.RPE_RELEASE_SEQ);
      const statement = await Bun.file(join(treeDir,"dist/rpe.files.json")).json();
      if (statement.releaseSeq !== seqNum || statement.channel !== channel || statement.version !== version)
        throw Error("The installed release identity does not match the cut");
      const payload = JSON.stringify({ channel, version, schemaVersion: 51, releaseSeq: seqNum, files });
      const key = createPrivateKey(await Bun.file(keyPath).text());
      const signature = sign(null, Buffer.from(payload), key).toString("base64");
      const publicKey = await Bun.file(join(treeDir,"dist/update-public.pem")).text();
      if (!verify(null, Buffer.from(payload), publicKey, Buffer.from(signature,"base64")))
        throw Error("The shipped public key cannot verify this release");
      await Bun.write(join(treeDir, filename), JSON.stringify({ payload, signature }, null, 2) + "\n");
    ' "$tree" "$signing_key"
  fi
  nofinder "$tree"
  local files; files="$(find "$tree" -type f ! -name .DS_Store | wc -l | tr -d ' ')"
  say "built $version ($type) from $id: $files files, the build checked twice"
  if [ "$dry" = 1 ]; then say "dry run: the tree is in $tree; nothing was written elsewhere"; return 0; fi

  # Into the install repository, on the channel's branch.
  (
    cd "$INSTALL"
    # A channel's first build starts a branch with no history, so it holds built files and nothing else.
    if git rev-parse -q --verify "refs/heads/$channel" >/dev/null; then git switch -q "$channel"
    elif git rev-parse -q --verify "refs/remotes/origin/$channel" >/dev/null; then git switch -q -c "$channel" --track "origin/$channel"
    else git switch -q --orphan "$channel"; fi
    if [ "$channel" = dev ]; then
      local peer=manifest-beta.json
      [ "$type" = beta ] && peer=manifest-rc.json
      if git cat-file -e "HEAD:$peer" 2>/dev/null; then
        git show "HEAD:$peer" > "$tree/$peer"
        files=$((files + 1))
      fi
    fi
    git rm -rqf --ignore-unmatch . >/dev/null
    git clean -fdq
    cp -R "$tree"/. .
    nofinder .
    # Every file of the tree is committed, whatever an ignore rule on this machine says, and no .DS_Store.
    (cd "$tree" && find . -type f ! -name .DS_Store -print0) | git add -f --pathspec-from-file=- --pathspec-file-nul
    [ "$(git ls-files | wc -l | tr -d ' ')" = "$files" ] || die "the commit would not hold every built file"
    local prev_head=""
    prev_head="$(git rev-parse -q --verify HEAD || true)"
    git commit -q -m "RPE $version $type" -m "The built files of $src."
    local install_common install_hook
    install_common="$(git rev-parse --path-format=absolute --git-common-dir)"
    install_hook="$install_common/hooks/pre-push"
    if [ -x "$install_hook" ]; then
      local zero="0000000000000000000000000000000000000000"
      local built_sha; built_sha="$(git rev-parse HEAD)"
      if ! printf 'refs/heads/%s %s refs/heads/%s %s\n' "$channel" "$built_sha" "$channel" "$zero" | "$install_hook" origin; then
        if [ -n "$prev_head" ]; then
          git reset -q --hard "$prev_head"
        else
          git update-ref -d "refs/heads/$channel" 2>/dev/null || true
          git rm -rqf --ignore-unmatch . >/dev/null 2>&1 || true
        fi
        die "the install repository's pre-push hook refused the built commit"
      fi
    fi
    git tag "$tag"
  )
  local built; built="$(git -C "$INSTALL" rev-parse "refs/heads/$channel")"
  git tag "$tag" "$src"
  printf 'TAG=%s\nCHANNEL=%s\nBRANCH=%s\nSRC=%s\nBUILT=%s\n' "$tag" "$channel" "$branch" "$src" "$built" > "$LAST"
  say "cut $tag on the channel $channel. Play it in the environment, then: scripts/release.sh publish"
  say "its entry in the changelog:"
  entry "$version" < "$V/CHANGELOG.md"
}

case "${1:-}" in
  cut) shift; cut "$@" ;;
  check)
    check_source
    "$BUN" "$ROOT/scripts/check-plan-manifest.ts" "$ROOT" || die "check-plan-manifest failed"
    "$BUN" "$ROOT/scripts/check-kernel-execution.ts" || die "check-kernel-execution failed"
    "$BUN" "$ROOT/scripts/check-boundaries.ts" || die "check-boundaries failed"
    "$BUN" "$ROOT/scripts/check-no-stubs-or-mini-widgets.ts" || die "check-no-stubs-or-mini-widgets failed"
    "$BUN" run build >/dev/null || die "build failed before real-Linux container runtime check"
    "$BUN" "$ROOT/scripts/verify-linux-runtime.ts" "$ROOT/dist" || die "real-Linux container runtime check failed"
    say "check passed ($(git rev-parse --short=8 HEAD))"
    ;;
  publish) publish ;;
  *) die "usage: scripts/release.sh cut <alpha|beta|rc|stable> [--dry-run] | check | publish" ;;
esac
