# pinboard's recipes. Every build, run, lint, test and commit command lives here; AGENTS.md
# resolves each role to a recipe. Always `just <recipe>` — never invoke a runner directly,
# so the capture-and-summarise discipline (one run, read the log) is in one place.

# ---- build ----
#
# The front-end build runs INSIDE `cargo build`: the assets crate's build.rs runs
# `node scripts/build.mjs` and embeds the output, so the binary can never serve a stale
# bundle. Node and npm are therefore build prerequisites of the Rust tree as well. There is
# deliberately no separate JS-build recipe — a `build/` on disk is a by-product, not an
# artifact anything serves.

[doc("Build the server binary (debug). The JS bundle is built inside cargo and embedded, so the binary is the whole app.")]
build:
    cargo build -p pinboard

# ---- the range palette ----
#
# The players' range colours are EDITED in one file, themes/range-palette.json (a dark and a
# light table of six), and DECLARED in several (every theme.css, core/base.css's :root, the
# audio view's fallback list). This recipe writes the JSON into all of them; the unit tier
# fails on a copy that disagrees with the JSON, so a hand edit to a declared copy is caught.
[doc("Write themes/range-palette.json into every theme.css, base.css and the audio fallback. Run after editing the JSON.")]
range-palette:
    node scripts/apply-range-palette.mjs

# ---- run ----

# A debug build, over any folder (empty is fine). The binary's path is resolved absolutely
# before the cd so DIR can be anywhere.
#
# Debug logging is the default: one line per real request (the client's polls are at trace),
# and beneath each one the span tree of what it did — the media write, the de-dupe lookup,
# the probe, the thumbnail render. That is what you want while using the board, which is
# what this recipe is for. V=2 adds the polls at trace; V=0 is the binary's own default
# (info), for when you only want the access log. RUST_LOG=… overrides all of it (the binary
# reads it verbatim).
#
# ADDRESS is the interface to listen on, as an IP address, and is passed to the binary's
# `--bind`: without it the board is reachable from this machine only, at the localhost URL
# above. With it, the URL is http://ADDRESS:PORT — from another machine on the network. Such
# a board has no authentication: anyone who can reach the port can use it. V comes before
# ADDRESS, so an address is the fourth argument: `just serve . 8765 1 192.168.1.5`.
#
# The address goes into an array inside the recipe, never pasted into the command line: the
# binary refuses any value that is not an IP address, but a pasted value is shell source
# first — `just serve . 8765 1 '127.0.0.2; echo x'` would run the `echo`. In the array it is
# one argument to the binary, whatever it holds, and no argument at all when empty.
[doc("Build if needed, then serve DIR (default: the current folder) at http://localhost:PORT (default 8765), with debug logging. ADDRESS is passed to --bind: an IP address to listen on, so other machines can reach the board. V=2 for trace, V=0 for info.")]
serve DIR="." PORT="8765" V="1" ADDRESS="": build
    #!/usr/bin/env bash
    set -euo pipefail
    bin="{{ absolute_path('target/debug/pinboard') }}"
    # V must be a number before it is compared, because the address is the argument after it
    # and `just serve . 8765 192.168.1.5` would otherwise read the address as V and serve on
    # the default address without a word.
    if [[ ! '{{V}}' =~ ^[0-9]+$ ]]; then
        echo "just serve: '{{V}}' is not a verbosity (0, 1 or 2). The address is the FOURTH argument: just serve DIR PORT V ADDRESS" >&2
        exit 1
    fi
    flags=""
    if [[ '{{V}}' -gt 0 ]]; then flags="$(printf 'v%.0s' $(seq 1 '{{V}}'))"; fi
    bind=()
    if [[ -n '{{ADDRESS}}' ]]; then bind=(--bind '{{ADDRESS}}'); fi
    mkdir -p '{{DIR}}'
    cd '{{DIR}}' && exec "$bin" {{PORT}} "${bind[@]}" ${flags:+"-$flags"}

# ---- lint ----

[doc("The static guards: slice architecture and test shape. Zero errors, zero warnings.")]
check:
    node scripts/check_architecture.mjs
    node scripts/check_bdd.mjs
    node scripts/check_blocking_fs.mjs

[doc("ESLint over src/, scripts/ and e2e/, then the static guards (architecture, BDD shape, no std::fs in a handler), then the Rust half (fmt, clippy, test-attr guard). The commit gate.")]
lint:
    node_modules/.bin/eslint src/ scripts/ e2e/
    just check
    just rust-lint

# ---- test: unit (Node, no browser; ~800 tests in about a second) ----

[doc("The unit tier: every *.test.mjs under src/ and scripts/, randomized order (the seed is printed).")]
unit:
    node --test --test-randomize "src/**/*.test.mjs" "scripts/**/*.test.mjs"

[doc("Only the unit tests whose file path or name matches FILTER (a node --test filter).")]
unit-one FILTER:
    node --test --test-randomize "{{FILTER}}"

# ---- test: e2e (Playwright; ~100 tests, several workers, shuffled) ----

# The e2e tier serves the binary (with the bundle embedded), so it builds first: a run
# against a stale binary is the trap this recipe exists to prevent.
#
# Every Playwright run goes through scripts/e2e-hermetic.sh: a network namespace holding
# only loopback, so the tier cannot reach the live network. The browser flags the harness
# sets for the capture browser are not enough on their own (Chromium's DNS-over-HTTPS probe
# bypasses them); the namespace is the wall, and the flags keep its attempts few.
#
# Every Playwright run is preceded by `just e2e-clean`: a worker killed before its teardown
# (Ctrl-C, a crash) leaves its scratch project and server behind, and the sweep — scoped to
# THIS worktree's scratch root — is what keeps them from piling up in the temp dir.

# Remove this worktree's leftover e2e scratch projects and kill their stray servers. Scoped
# by the worktree's name, so two checkouts never touch each other's live projects. Runs
# before every e2e recipe; safe to run by hand.
[doc("Remove this worktree's leftover e2e scratch projects and kill their stray servers. Runs before every e2e recipe.")]
e2e-clean:
    node scripts/e2e-scratch.mjs --clean

[doc("Build, then run the e2e tier: Playwright, several workers, shuffled (the seed is printed).")]
e2e:
    #!/usr/bin/env bash
    set -euo pipefail
    just build
    just e2e-clean
    scripts/e2e-hermetic.sh node_modules/.bin/playwright test --config e2e/playwright.config.mjs --project=chromium --shuffle --reporter=list
    echo '==> e2e green'

[doc("Build, then the Firefox project alone: the interact specs in the one other engine with its own Alt semantics. Opt-in — three unrelated specs fail deterministically there (see playwright.config.mjs).")]
e2e-firefox:
    #!/usr/bin/env bash
    set -euo pipefail
    just build
    just e2e-clean
    scripts/e2e-hermetic.sh node_modules/.bin/playwright test --config e2e/playwright.config.mjs --project=firefox --shuffle --reporter=list
    echo '==> e2e (firefox) green'

[doc("Build, then run only the spec files matching SPEC; GREP, when given, narrows it to tests whose title matches.")]
e2e-one SPEC GREP="" FF="":
    #!/usr/bin/env bash
    set -euo pipefail
    just build
    just e2e-clean
    grep_args=()
    if [[ -n '{{GREP}}' ]]; then grep_args=(--grep '{{GREP}}'); fi
    # FF=1 (a recipe argument, not an env var: `just e2e-one <spec> <grep> FF=1`) runs the
    # Firefox project only; otherwise the run is Chromium, like every default run. Without
    # --project at all Playwright would run BOTH projects for a matching spec.
    if [[ -n '{{FF}}' ]]; then grep_args+=(--project=firefox); else grep_args+=(--project=chromium); fi
    scripts/e2e-hermetic.sh node_modules/.bin/playwright test --config e2e/playwright.config.mjs '{{SPEC}}' "${grep_args[@]}" --reporter=list
    echo '==> e2e-one green'

# ---- test: everything, once ----

# One suite run: every tier, full output captured to .test-output.log with a summary and
# the failing test names — details via `just test-failures`, never a re-run to tally. Builds
# first: the e2e tier serves the binary, and a run against a stale one fails on code that
# has already changed — the single most expensive way to lose an hour.
[doc("Build, then run every tier once, capturing full output to .test-output.log and printing a summary with failing test names.")]
test: build
    node scripts/test-all.mjs

[doc("Show the failing tests from the last `just test`, read from .test-output.log. Re-runs nothing.")]
test-failures:
    node scripts/test-failures.mjs

# ---- rust ----

[doc("The Rust tier: every crate's tests, each under the global RSTEST_TIMEOUT (see .cargo/config.toml).")]
rust-test:
    cargo test --workspace --no-fail-fast

[doc("Only the Rust tests matching FILTER (a cargo test filter). The cheap fix loop.")]
rust-test-one FILTER:
    cargo test --workspace --no-fail-fast {{FILTER}}

[doc("The Rust half of the lint gate: fmt check, then clippy with warnings denied, then the test-attr guard.")]
rust-lint:
    cargo fmt -- --check
    cargo clippy --workspace --all-targets -- -D warnings
    just lint-testattr

[doc("Apply rustfmt to the Rust tree.")]
rust-fmt:
    cargo fmt

# The production tree compiled for Windows, where a path separator bug is invisible on the
# machine that writes it. `cargo xwin` supplies the MSVC headers and libs a plain
# `cargo check --target` would look for and not find; the source is unchanged by the check.
[doc("Compile the production tree for x86_64-pc-windows-msvc (cargo xwin), so a path bug cannot hide on Linux.")]
windows-check:
    cargo xwin build -p pinboard --target x86_64-pc-windows-msvc

# Fail on bare test attributes missing their rstest companion. A #[test] or #[tokio::test]
# without #[rstest::rstest] runs with NO timeout, which is exactly the hang the rstest
# timeout exists to bound; the guard reads the attribute region of every test so a
# bare one cannot slip in beside a stack of rstest cases.
[doc("Fail on test attributes missing their rstest companion (the timeout would not apply).")]
lint-testattr:
    #!/usr/bin/env python3
    import os
    import re
    import sys

    SKIP_DIRS = {"target", "vendor", "node_modules"}

    def is_test_attr(s):
        if re.fullmatch(r"#\[test\]", s):
            return True
        return bool(re.fullmatch(r"#\[tokio::test(?:\([^()]*(?:\([^()]*\)[^()]*)?\))?\]", s))

    offenders = []
    for dirpath, dirnames, filenames in os.walk("crates"):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for fn in filenames:
            if not fn.endswith(".rs"):
                continue
            fpath = os.path.join(dirpath, fn)
            with open(fpath, encoding="utf-8") as f:
                lines = f.readlines()
            i, n = 0, len(lines)
            while i < n:
                s = lines[i].strip()
                if s.startswith("#["):
                    depth = 0
                    has_rstest = False
                    has_bare = False
                    bare_line = None
                    j = i
                    while j < n:
                        sj = lines[j].strip()
                        depth += sj.count("[") + sj.count("(")
                        depth -= sj.count("]") + sj.count(")")
                        if "rstest" in sj:
                            has_rstest = True
                        if depth == 0 and is_test_attr(sj):
                            has_bare = True
                            bare_line = j + 1
                        if depth <= 0:
                            nxt = j + 1
                            if nxt < n and lines[nxt].strip().startswith("#["):
                                j = nxt
                                continue
                            break
                        j += 1
                    if has_bare and not has_rstest:
                        offenders.append((fpath, bare_line))
                    i = j + 1
                else:
                    i += 1

    for rel, ln in offenders:
        print(f"ERROR: {rel}:{ln}: bare test attribute lacks an #[rstest::rstest] companion", file=sys.stderr)
    if offenders:
        print(
            f"\n{len(offenders)} test(s) would run WITHOUT the rstest timeout.\n"
            "Stack #[rstest::rstest] above the attribute.",
            file=sys.stderr,
        )
        sys.exit(1)

# ---- commit ----

# The message is passed as data, never through the shell: it is written to a file through
# a quoted heredoc and read back with -F, so quotes, backticks and `$` in a message are
# literal, and a message may span several lines. A shebang recipe keeps the heredoc intact.
[doc("Stage everything (dotfiles included) and commit with the given message.")]
commit MSG:
    #!/usr/bin/env bash
    set -euo pipefail
    msg_file="$(mktemp)"
    trap 'rm -f "$msg_file"' EXIT
    cat > "$msg_file" <<'JUST_COMMIT_MSG'
    {{ MSG }}
    JUST_COMMIT_MSG
    if ! grep -q '[^[:space:]]' "$msg_file"; then
        echo "just commit: the message is empty" >&2
        exit 1
    fi
    git add -A
    git commit -q -F "$msg_file"

# ---- version ----

# Bump version (major/minor/patch), commit, and tag in git. The semver arithmetic
# lives in scripts/bump-version.rs (a rust-script, so `cargo` is its only prerequisite);
# the Cargo.lock edit is `cargo update --workspace`, which rewrites only the workspace
# crates' own versions and never touches a dependency's.
[doc("Bump the workspace version by LEVEL (major|minor|patch), commit, and tag v<version>. Must run on a clean main.")]
bump LEVEL:
    #!/usr/bin/env bash
    set -euo pipefail

    # --- Validate input ---
    case "{{LEVEL}}" in
        major|minor|patch) ;;
        *) echo "Usage: just bump <major|minor|patch>" >&2; exit 1 ;;
    esac

    # --- Pre-flight: must be on main ---
    BRANCH=$(git branch --show-current)
    if [ "$BRANCH" != "main" ]; then
        echo "Error: must be on main (currently on '$BRANCH')" >&2
        exit 1
    fi

    # --- Pre-flight: working tree must be clean ---
    if [ -n "$(git status --porcelain)" ]; then
        echo "Error: working tree has uncommitted changes" >&2
        exit 1
    fi

    # --- Compute new version ---
    CURRENT=$(sed -n '/^\[workspace\.package\]/,/^\[/{s/^version = "\(.*\)"/\1/p}' Cargo.toml)
    NEW=$(rust-script scripts/bump-version.rs "$CURRENT" "{{LEVEL}}")

    # --- Resolve tag conflicts ---
    CANDIDATE="$NEW"
    ATTEMPTS=0
    while git rev-parse -q --verify "refs/tags/v${CANDIDATE}" >/dev/null; do
        echo "Tag v${CANDIDATE} already exists, skipping..."
        ATTEMPTS=$((ATTEMPTS + 1))
        if [ "$ATTEMPTS" -ge 100 ]; then
            echo "Error: too many tag collisions, aborting" >&2
            exit 1
        fi
        CANDIDATE=$(rust-script scripts/bump-version.rs "$CANDIDATE" "patch")
    done

    # --- Update files ---
    sed -i "/^\[workspace\.package\]/,/^\[/{s/^version = \".*\"/version = \"$CANDIDATE\"/}" Cargo.toml

    # --- Regenerate Cargo.lock for the new workspace version ---
    cargo update --workspace

    # --- Commit (through the one recipe that commits) and tag (annotated) ---
    just commit "Bump version to ${CANDIDATE}"
    git tag -a -m "v${CANDIDATE}" "v${CANDIDATE}"

    echo "Bumped to ${CANDIDATE}, committed and tagged as v${CANDIDATE}"

# Push main (and its annotated tags) to GitHub
[doc("Push main and its annotated tags to the pinboard GitHub repo (refuses if origin is not that repo).")]
sync-github:
   #!/usr/bin/env bash
   set -euo pipefail

   GITHUB_REMOTE="git@github.com:jayson-lennon/pinboard.git"

   # Invariant check: this recipe's contract is "publish to the pinboard GitHub
   # repo". If origin has been repointed, fail loudly instead of pushing
   # somewhere unexpected under muscle memory.
   ACTUAL=$(git remote get-url --push origin)
   if [ "$ACTUAL" != "$GITHUB_REMOTE" ]; then
       echo "Error: origin points at '$ACTUAL', expected '$GITHUB_REMOTE'" >&2
       exit 1
   fi

   echo '==> Pushing main and tags to GitHub'
   # --follow-tags pushes annotated tags reachable from main (what `just bump`
   # creates) without sweeping in every historical tag the way --tags would.
   git push origin main --follow-tags

# --- Release (cargo-binstall) -----------------------------------------------
#
# `pinboard` is distributed as a prebuilt binary attached to GitHub releases.
# `cargo-binstall` downloads it (see [package.metadata.binstall] in
# crates/pinboard/Cargo.toml). Source tarballs are auto-generated by GitHub per
# tag — no work needed.
#
# Prerequisite: install the GitHub CLI and authenticate once:
#     https://cli.github.com/   then   gh auth login

# Cross-build the release tarball for TARGET. Requires cargo-xwin for the
# Windows target: run `just setup-windows-cross` once before first use.
[doc("Cross-build the release tarball for TARGET (default: x86_64-unknown-linux-gnu).")]
build-release-tarball TARGET="x86_64-unknown-linux-gnu":
    #!/usr/bin/env bash
    set -euo pipefail

    VERSION=$(sed -n '/^\[workspace\.package\]/,/^[\[]/{s/^version = "\(.*\)"/\1/p}' Cargo.toml)
    TARGET="{{TARGET}}"
    STAGE="pinboard-${TARGET}-v${VERSION}"
    TARBALL="${STAGE}.tgz"

    # --- Prerequisites for cross targets ---
    case "${TARGET}" in
        x86_64-pc-windows-msvc)
            if ! command -v cargo-xwin >/dev/null 2>&1; then
                echo "Error: cargo-xwin is not installed." >&2
                echo "  Run: just setup-windows-cross" >&2
                exit 1
            fi
            ;;
    esac
    if ! rustup target list --installed 2>/dev/null | grep -qx "${TARGET}"; then
        echo "Error: rustup target '${TARGET}' is not installed." >&2
        echo "  Run: rustup target add ${TARGET}" >&2
        exit 1
    fi

    # Binary name: cargo emits foo.exe for windows targets, foo otherwise.
    BIN="pinboard"
    case "${TARGET}" in
        *windows*) BIN="pinboard.exe" ;;
    esac

    echo "==> Building release binary (target ${TARGET})"
    case "${TARGET}" in
        x86_64-pc-windows-msvc)
            # Cross-build via cargo-xwin (clang-cl for C, lld-link for link,
            # MSVC CRT + Windows SDK fetched by xwin). Scoped to this process:
            # no [target.*] config is checked in, so native Windows builders
            # are unaffected. +crt-static keeps the binary self-contained
            # (no VC runtime needed).
            #
            # /ignore:4099 tells lld-link to drop the LNK4099 "Cannot use
            # debug info" warning at the source, rather than suppressing the
            # whole class of linker diagnostics via `-A linker_messages`. The
            # static CRT .lib files reference Microsoft-internal debug-info
            # PDBs (D:\a\_work\1\s\binaries\...) that were never
            # redistributable, so a cross link always emits ~60 of these.
            # Only debug info is dropped — the linked binary is unaffected.
            # Narrowing to one code keeps genuine linker warnings (LNK4217,
            # LNK4199, ...) visible; `release` validates the artifact
            # structurally regardless.
            export XWIN_ARCH=x86_64
            export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER=lld-link
            export RUSTFLAGS="-Ctarget-feature=+crt-static -Clink-arg=/ignore:4099"
            cargo xwin build --release --target "${TARGET}" -p pinboard
            ;;
        *)
            cargo build --release --target "${TARGET}" -p pinboard
            ;;
    esac

    echo "==> Packaging ${TARBALL}"
    STAGE_DIR="$(mktemp -d)"
    mkdir -p "${STAGE_DIR}/${STAGE}"
    cp "target/${TARGET}/release/${BIN}" "${STAGE_DIR}/${STAGE}/${BIN}"
    tar -czf "${TARBALL}" -C "${STAGE_DIR}" "${STAGE}"
    rm -rf "${STAGE_DIR}"

    echo "==> Created ${TARBALL}"

# One-time setup for cross-building the Windows release tarball from Linux
# (idempotent; safe to re-run). Installs the rustup target, the cargo-xwin
# driver (clang-cl for C, lld-link for link), and prefetches the MSVC CRT +
# Windows SDK subsets xwin needs.
[doc("One-time setup for cross-building Windows release tarballs from Linux.")]
setup-windows-cross:
    #!/usr/bin/env bash
    set -euo pipefail

    fail() {
        echo "Error: $1" >&2
        echo "  $2" >&2
        exit 1
    }

    TARGET="x86_64-pc-windows-msvc"

    # --- Prerequisites: cargo/rustup + LLVM binutils (clang-cl, lld-link) ---
    command -v rustup >/dev/null 2>&1 || fail "rustup is not installed." "Install from https://rustup.rs"
    command -v cargo >/dev/null 2>&1 || fail "cargo is not installed." "Install from https://rustup.rs"
    command -v clang-cl >/dev/null 2>&1 \
        || fail "clang-cl is not on PATH." \
           "  Arch: pacman -S clang lld   Debian/Ubuntu: apt install clang lld"
    command -v lld-link >/dev/null 2>&1 \
        || fail "lld-link is not on PATH." \
           "  Arch: pacman -S clang lld   Debian/Ubuntu: apt install clang lld"

    # --- Install the rustup target ---
    rustup target add "${TARGET}"

    # --- Install cargo-xwin ---
    cargo install cargo-xwin --locked

    # --- Prefetch the MSVC CRT + Windows SDK subsets and validate the toolchain ---
    echo '==> Prefetching MSVC CRT/SDK via cargo-xwin (a few hundred MB, cached locally)...'
    PREFETCH_DIR="$(mktemp -d)"
    cargo init --name xwin_prefetch --vcs none "${PREFETCH_DIR}"
    (
        cd "${PREFETCH_DIR}" \
            && XWIN_ARCH=x86_64 cargo xwin build --release --target "${TARGET}"
    )
    rm -rf "${PREFETCH_DIR}"
    echo "==> Windows cross toolchain ready (target ${TARGET})"

# Release TAG to GitHub + smoke-test cargo-binstall (after `just bump`)
[doc("Publish TAG (v<version>) to GitHub with linux + windows binstall tarballs. The tag must match Cargo.toml's version.")]
release TAG:
    #!/usr/bin/env bash
    set -euo pipefail

    REPO="jayson-lennon/pinboard"
    LINUX_TARGET="x86_64-unknown-linux-gnu"
    WINDOWS_TARGET="x86_64-pc-windows-msvc"
    VERSION=$(sed -n '/^\[workspace\.package\]/,/^[\[]/{s/^version = "\(.*\)"/\1/p}' Cargo.toml)
    if [ "{{TAG}}" != "v${VERSION}" ]; then
        echo "Error: tag '{{TAG}}' does not match Cargo.toml version 'v${VERSION}'." >&2
        echo "  Run 'just bump <major|minor|patch>' first, then 'just release v${VERSION}'." >&2
        exit 1
    fi

    # --- Pre-flight: gh must be installed ---
    if ! command -v gh >/dev/null 2>&1; then
        echo "Error: GitHub CLI (gh) is not installed." >&2
        echo "  Install from https://cli.github.com/ then run: gh auth login" >&2
        exit 1
    fi

    # --- Pre-flight: gh must be authenticated ---
    if ! gh auth status >/dev/null 2>&1; then
        echo "Error: gh is not authenticated." >&2
        echo "  Run: gh auth login" >&2
        exit 1
    fi

    # --- Pre-flight: the committed sources must build, front end included ---
    # The JS bundle is compiled inside `cargo build` (the assets crate's build.rs),
    # so `just build` proves the whole app compiles from the committed sources.
    # Doing this BEFORE the push means a broken source tree fails here rather than
    # in the tarball build after the push has already published the tag.
    just build

    # --- 1. Push main (and tags) to GitHub ---
    just sync-github

    # --- 2. Build the cargo-binstall tarballs (linux + windows) ---
    just build-release-tarball "${LINUX_TARGET}"
    just build-release-tarball "${WINDOWS_TARGET}"

    TARBALL_LINUX="pinboard-${LINUX_TARGET}-v${VERSION}.tgz"
    TARBALL_WINDOWS="pinboard-${WINDOWS_TARGET}-v${VERSION}.tgz"

    # --- 3. Verify the built artifacts locally, BEFORE publishing anything ---
    # Every check below must pass before step 4 touches the GitHub release, so
    # a bad tarball or binary aborts the recipe rather than going live. The
    # recipe's `set -euo pipefail` makes the first failing check exit 1, which
    # leaves the release untouched.
    #
    # The [package.metadata.binstall] templates resolve
    # pinboard-<target>-v<version>.tgz -> pinboard-<target>-v<version>/<bin><binary-ext>,
    # so the tarball member path IS what binstall looks up. Checking the
    # members (and running each binary) verifies the template against the
    # assets we just built — no network round-trip needed.
    echo '==> Verifying tarball layouts (binstall template: {name}-{target}-v{version}/{bin}{binary-ext})'
    [ "$(tar -tzf "${TARBALL_LINUX}" | grep -cx "pinboard-${LINUX_TARGET}-v${VERSION}/pinboard")" -eq 1 ] \
        || { echo "Error: ${TARBALL_LINUX} does not contain pinboard-${LINUX_TARGET}-v${VERSION}/pinboard" >&2; exit 1; }
    [ "$(tar -tzf "${TARBALL_WINDOWS}" | grep -cx "pinboard-${WINDOWS_TARGET}-v${VERSION}/pinboard.exe")" -eq 1 ] \
        || { echo "Error: ${TARBALL_WINDOWS} does not contain pinboard-${WINDOWS_TARGET}-v${VERSION}/pinboard.exe" >&2; exit 1; }

    echo "==> Linux binary reports: $(./target/${LINUX_TARGET}/release/pinboard --version)"

    # Windows artifact checks: PE32+ x86-64 structure (msvc linker output)
    # and a static CRT — the binary must import no vcruntime*/ucrtbase DLLs
    # (kernel32 et al. are expected; a DLL CRT means +crt-static was dropped).
    PINBOARD_EXE="./target/${WINDOWS_TARGET}/release/pinboard.exe"
    # file(1) word order varies across libmagic versions ("x86-64, for MS
    # Windows" vs "for MS Windows ..., x86-64"); accept both.
    file "${PINBOARD_EXE}" | grep -Eq 'PE32\+ executable.*(x86-64.*MS Windows|MS Windows.*x86-64)' \
        || { echo "Error: ${PINBOARD_EXE} is not a PE32+ x86-64 Windows executable:" >&2; file "${PINBOARD_EXE}" >&2; exit 1; }
    echo "==> Windows binary structure: $(file -b "${PINBOARD_EXE}")"
    if command -v objdump >/dev/null 2>&1; then
        if objdump -x "${PINBOARD_EXE}" 2>/dev/null | grep -Eiq 'vcruntime|ucrtbase'; then
            echo "Error: ${PINBOARD_EXE} imports a VC runtime DLL — static CRT (+crt-static) was dropped." >&2
            exit 1
        fi
        echo '==> Windows binary CRT: static (no vcruntime/ucrtbase imports)'
    else
        echo '==> objdump not on PATH; skipping static-CRT import scan'
    fi

    if command -v wine >/dev/null 2>&1; then
        echo "==> Windows binary reports: $(WINEDEBUG=-all wine "${PINBOARD_EXE}" --version 2>/dev/null)"
    else
        echo '==> wine not on PATH; skipping windows binary run'
    fi

    # --- 4. Create the release if it doesn't exist, else upload ---
    # Reached only when every check in step 3 passed.
    if gh release view "{{TAG}}" --repo "${REPO}" >/dev/null 2>&1; then
        echo "==> Uploading tarballs to existing release {{TAG}}"
        gh release upload "{{TAG}}" "${TARBALL_LINUX}" "${TARBALL_WINDOWS}" --repo "${REPO}" --clobber
    else
        echo "==> Creating release {{TAG}} and uploading tarballs"
        gh release create "{{TAG}}" "${TARBALL_LINUX}" "${TARBALL_WINDOWS}" --repo "${REPO}" --generate-notes
    fi

    echo "==> Done. https://github.com/${REPO}/releases/tag/{{TAG}}"
