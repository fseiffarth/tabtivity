"""Copilot's `help <topic>` pages, for `diff -ru` between two versions.

    python3 scripts/verify-cli/copilot/help_topics.py <label> <copilot-bin> [topic ...]
    → tmp/verify-cli/copilot/<label>/help/<topic>.txt

`flags.sh` covers `--help` and subcommands; the settings, environment variables
and permission rules the app leans on (`COPILOT_HOME`, `COPILOT_AUTO_UPDATE`,
`storeTokenPlaintext`, `COPILOT_GITHUB_TOKEN`, the BYOK `COPILOT_PROVIDER_*`
names) are documented only in these pages. Default topics: config, environment,
permissions, providers, logging, monitoring, hooks (a page a release
lacks is saved as the CLI's own error). No model, no network, scratch HOME,
the tab variables stripped; run it for both labels and diff the `help/` folders.
"""
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import common  # noqa: E402

TOPICS = ["config", "environment", "permissions", "providers", "logging", "monitoring", "hooks"]


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    label, bin_ = sys.argv[1], common.binary(sys.argv[2])
    topics = sys.argv[3:] or TOPICS
    out = common.out_dir("copilot", label, "help")
    home = common.out_dir("copilot", label, "h-help")
    env = common.clean_environ(common.scratch_env(home, {"COPILOT_HOME": os.path.join(home, ".copilot"),
                                                         "COPILOT_AUTO_UPDATE": "false", "NO_COLOR": "1"}))
    for topic in topics:
        r = subprocess.run([bin_, "help", topic], env=env, stdin=subprocess.DEVNULL, capture_output=True,
                           text=True, timeout=60)
        with open(os.path.join(out, f"{topic}.txt"), "w") as f:
            f.write(r.stdout + r.stderr)
        print(f"{topic}: exit {r.returncode}, {len(r.stdout)} bytes")
    print(out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
