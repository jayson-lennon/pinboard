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

[doc("Build the server binary in release mode. The JS bundle is built inside cargo and embedded, so the binary is the whole app.")]
build:
    cargo build --release -p pinboard

# ---- run ----

# The one recipe a user needs. A project folder is any folder — empty is fine — and holds
# only board.json and media/. The binary's path is resolved absolutely before the cd so it
# can be run from any DIR.
[doc("Build if needed, then serve DIR (default: the current folder) at http://localhost:PORT (default 8765).")]
serve DIR="." PORT="8765": build
    #!/usr/bin/env bash
    set -euo pipefail
    bin="{{ absolute_path('target/release/pinboard') }}"
    mkdir -p '{{DIR}}'
    echo "pinboard: serving $(cd '{{DIR}}' && pwd) at http://localhost:{{PORT}}/"
    cd '{{DIR}}' && exec "$bin" {{PORT}}

# ---- lint ----

[doc("The static guards: slice architecture, test shape, keybind table. Zero errors, zero warnings.")]
check:
    node scripts/check_architecture.mjs
    node scripts/check_bdd.mjs
    node scripts/check_keybinds.mjs

[doc("ESLint over src/, scripts/ and e2e/, then the static guards, then the Rust half (fmt, clippy, test-attr guard). The commit gate.")]
lint:
    node_modules/.bin/eslint src/ scripts/ e2e/
    just check
    just rust-lint

# ---- test: unit (Node, no browser; ~800 tests in about a second) ----

[doc("The unit tier: every *.test.mjs under src/, randomized order (the seed is printed).")]
unit:
    node --test --test-randomize "src/**/*.test.mjs"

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
[doc("Build, then run the e2e tier: Playwright, several workers, shuffled (the seed is printed).")]
e2e:
    #!/usr/bin/env bash
    set -euo pipefail
    just build
    scripts/e2e-hermetic.sh node_modules/.bin/playwright test --config e2e/playwright.config.mjs --shuffle --reporter=list
    echo '==> e2e green'

[doc("Build, then run only the spec files matching SPEC; GREP, when given, narrows it to tests whose title matches.")]
e2e-one SPEC GREP="":
    #!/usr/bin/env bash
    set -euo pipefail
    just build
    grep_args=()
    if [[ -n '{{GREP}}' ]]; then grep_args=(--grep '{{GREP}}'); fi
    scripts/e2e-hermetic.sh node_modules/.bin/playwright test --config e2e/playwright.config.mjs '{{SPEC}}' "${grep_args[@]}" --reporter=list
    echo '==> e2e-one green'

# ---- test: python (the reference server, stdlib unittest) ----
#
# server.py stays in tree as the reference the Rust port is checked against until the port
# is confirmed; this tier keeps its tests honest. It is NOT how the server is run — that
# is `just serve`.
[doc("The Python reference server's test tier: server.py and its CLI, via unittest discover. Not the way to run the server — see `just serve`.")]
python-test:
    python3 -m unittest discover -s test -p "test_*.py"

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
