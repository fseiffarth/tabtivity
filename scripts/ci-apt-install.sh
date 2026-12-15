#!/usr/bin/env bash
# The apt install of ci-cd.yml's Linux jobs:
#
#   bash scripts/ci-apt-install.sh <package>...
#
# A stalled Ubuntu mirror once held test-ubuntu's install for 43 minutes and
# the job hit its timeout with every test step still to finish. So the index
# update and the downloads, where a mirror can stall, run under a time limit
# and are tried again; only the install from the downloaded files runs
# unbounded, and that never touches the network.
set -euo pipefail

[ "$#" -gt 0 ] || { echo "usage: $0 <package>..." >&2; exit 2; }

# The runner image's Microsoft apt repo can answer 403 and fail the update;
# nothing installed here comes from it.
grep -rl packages.microsoft.com /etc/apt/sources.list.d/ | xargs -r sudo rm -f

# man-db rebuilds its index after every install, for minutes; CI reads no
# man page.
sudo rm -f /var/lib/man-db/auto-update

# A dead connection is dropped after 30 s and its file fetched again.
opts=(-o Acquire::Retries=3 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30)

fetched=""
for try in 1 2 3; do
  if sudo timeout --kill-after=30 120 apt-get "${opts[@]}" update \
    && sudo timeout --kill-after=30 300 apt-get "${opts[@]}" install -y --download-only "$@"; then
    fetched=1
    break
  fi
  echo "::warning::apt update or download stalled or failed (attempt $try of 3)"
  sleep 15
done
[ -n "$fetched" ] || { echo "::error::apt could not fetch the packages in 3 attempts"; exit 1; }

sudo apt-get "${opts[@]}" install -y "$@"
