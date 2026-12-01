#!/usr/bin/env bash
# Run a command with no network but loopback: a user + network namespace holding only `lo`.
#
# Why: the e2e tier must not touch the live network, and no browser flag makes that true.
# The Chromium that the SingleFile CLI launches for a capture probes Google's DNS-over-HTTPS
# resolver on startup whatever it is told (--disable-features, --host-resolver-rules and a dead
# proxy are all bypassed by that probe; the DnsOverHttpsMode policy that would stop it is read
# only from a root-owned /etc path). A network namespace with no route is the one wall the
# browser cannot argue with: the connect() is attempted and fails at the kernel. Everything
# the tier needs — Playwright's browser, the per-worker pinboard binary, the capture browser and
# the page it captures — talks over 127.0.0.1, which the namespace keeps; so the whole tier
# goes inside, not the capture browser alone.
#
# When the kernel or the mount refuses an unprivileged namespace, the command runs as given
# and one line says so: the tier then works but is NOT network-isolated, which is a fact a
# person reading the log should have rather than a silent downgrade.
#
#   scripts/e2e-hermetic.sh <command> [args...]
set -u

if unshare -Urn true 2>/dev/null; then
  exec unshare -Urn bash -c 'ip link set lo up 2>/dev/null || true; exec "$@"' -- "$@"
else
  echo "e2e-hermetic: no unprivileged user+net namespace here — running WITHOUT network isolation" >&2
  exec "$@"
fi
