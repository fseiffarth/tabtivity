"""What `agy usage` prints, in a scratch home, so a release that moves it is seen.

    python3 -I scripts/verify-cli/antigravity/quota.py <label> <bin> [--home <dir>]

Runs `agy usage --json` and `agy usage` (1.5.22+; the JSON omits an unknown
bucket's `remaining_amount` / `remaining_fraction` from 1.5.29) on a scratch
home, signed out unless `--home` names a home that already holds a login
(a throwaway account only: this script never copies the user's). Prints each
run's exit code, stdout and stderr, and for a JSON answer every object that
looks like a quota bucket (`display_name`, `remaining_fraction`,
`remaining_amount`, `reset_time`) with its path, which is what
`agent_usage::antigravity_panel` walks for. Signed out, this is
`Error: Please sign in to view account usage. ...` and exit 1: the signed-in
shape has never been seen, so the first signed-in run is the one to keep
(account names removed) beside `docs/third_party_update_checklist.md`.
Writes `tmp/verify-cli/antigravity/<label>/quota.txt`. No model turn is made.
"""
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

label, binp = sys.argv[1], common.binary(sys.argv[2])
home = sys.argv[sys.argv.index("--home") + 1] if "--home" in sys.argv else common.out_dir("antigravity", label, "h-quota")
env = {k: v for k, v in os.environ.items() if k not in ("TABTIVITY_TAB_UID", "ELDRUN_TAB_UID")}
env.update(common.scratch_env(home))
KEYS = ("display_name", "remaining_fraction", "remaining_amount", "reset_time")


def buckets(node, path="$"):
    """Every object that carries a quota field, with where it sits."""
    if isinstance(node, dict):
        if any(k in node for k in KEYS[1:]):
            yield path, {k: node[k] for k in KEYS if k in node}
        for key, child in node.items():
            yield from buckets(child, f"{path}.{key}")
    elif isinstance(node, list):
        for i, child in enumerate(node):
            yield from buckets(child, f"{path}[{i}]")


out = []
for args in (["usage", "--json"], ["usage"]):
    run = subprocess.run([binp, *args], env=env, cwd=home, capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL)
    out += [f"$ agy {' '.join(args)}  -> exit {run.returncode}", "stdout:", run.stdout.rstrip(), "stderr:", run.stderr.rstrip(), ""]
    if args[-1] == "--json" and run.stdout.strip():
        try:
            found = list(buckets(json.loads(run.stdout)))
        except ValueError:
            found = None
        out.append("buckets: not JSON" if found is None else f"buckets found: {len(found)}")
        out += [f"  {path}: {fields}" for path, fields in found or []]
        out.append("")
text = "\n".join(out)
print(text)
with open(os.path.join(common.out_dir("antigravity", label), "quota.txt"), "w") as handle:
    handle.write(text + "\n")
