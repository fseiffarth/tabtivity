---
id: server
title: The Tabtivity server — several people, one Linux machine
keywords: [server, hosted, self-hosted, multi-user, team, browser, web, gateway, install, admin, administrator, tt-admin, tabtivity-admin-helper, pairing code, invite, sign in, single sign-on, sso, oidc, connect to a server, server window, secrets key, recovery code, unlock, keyring, podman, containers, api key, key broker, budget, deb, tailscale serve]
related: [server-sharing, mobile, agent-clis, containers-boxes]
---

A Tabtivity server lets a few trusted people use Tabtivity from a browser, a
phone or the desktop app, while their projects, agents and terminals run on
one shared Linux machine. It is **experimental**: built and tested, but not
yet run on a real server for long.

## What it needs

- A Linux machine that is always on (Ubuntu 24.04 or Debian 13 or newer for
  the release package; anything else builds from source). On Windows or
  macOS, run it in a Linux virtual machine.
- `sudo` on that machine.
- **Tailscale** on the server and on every device that uses it, with MagicDNS
  and HTTPS certificates on. People reach the server only through your
  tailnet; it is never on the public internet.

## Setting it up (administrator)

The full walk-through, with every command, is in the project's
`docs/guide/server.md`. In short:

1. Download `tabtivity-server_<version>_amd64.deb` from the releases page,
   check its signature, `sudo apt install` it.
2. `tabtivity-admin-helper install --origin https://HOST.TAILNET.ts.net
   --content-origin https://HOST.TAILNET.ts.net:8443` (try `--dry-run` first),
   then add the `/proc` line it prints to `/etc/fstab`.
3. `tailscale serve` ports 443 and 8443 to the server — **Serve, never
   Funnel**.
4. `tabtivity-admin-helper check` until no line says `FAIL`.
5. `user-add <name> --admin` for yourself, `user-add <name>` for others: each
   prints a one-time **pairing code** (`name:12345678`); `invite <name>` makes
   another for a new device.
6. `cli-install claude` (and others) installs the agent CLIs once for
   everybody; the same command updates one, and `cli-remove` removes it.

Updating is installing the newer `.deb`; it restarts every server service,
and agents keep running in tmux. An administrator who is signed in is told
about newer releases: once a day their session looks for a newer server
package, agent CLI and Ollama (a card in the corner and the badges under
Models & agents; other users' sessions ask nothing). Nothing is downloaded from
the browser: **Settings → Updates** only says what is new, and you install the
server package with `apt`, a CLI with `tabtivity-admin-helper cli-install`. To try it out, `scripts/server-vm.sh` in a
source checkout builds a test server in a virtual machine in one command.

## Using it

- On a phone or laptop on the tailnet, open `https://HOST.TAILNET.ts.net/`
  and enter your pairing code. On a laptop, `https://HOST.TAILNET.ts.net/desktop/`
  is the full desktop interface.
- Each person signs in to their own agent accounts from inside their own
  agent tabs, as on the desktop.
- In the browser, "this computer" means the server: a file picker shows the
  server's files. A few actions need the computer you sit at (for example
  parking its windows); the browser says so instead of running them.
- The browser is one window and one screen. **Present** a PDF or a slide deck
  full screen in the page (the screen is kept awake; there is no separate
  audience window), tabs stay docked instead of popping out, and printing goes
  through the browser's own print dialog.
- Pasting a picture into a terminal or chat takes it from your browser's
  clipboard. Session exports and files in the global inbox download to the
  device you are on; a project export stays on the server.
- Controls that only make sense on the computer running the app (showing a
  folder in its file manager, forwarding a port, dictation, local-models-only
  privacy) are not shown.

## Agent messages, print requests and notes

Your agent tabs on the server get the same Tabtivity tools as on a desktop
(**Settings → Agents → Tabtivity tools**), and the browser is where you see and
answer them:

- **Tab messages** (`agent-clis`): the cockpit's Messages fold and a project's
  Board, Deliver, your own posts, Stop, the idle wake and helper requests.
  Everything stays inside your own account. With several browser pages open a
  notice is still typed once. With no page open, messages wait and are read by
  the agents as usual, but nothing wakes an idle tab. An approved helper runs
  on the server itself: it goes on with every page closed, its answer reaches
  the tab that asked, and any page can open its screen. It ends with **End**,
  with that tab, or when your server process restarts.
- **Print requests**: **Review** shows the PDF the agent named; **Approve &
  print** opens your browser's print dialog, so it prints on the computer you
  sit at, not on the server. Pages are printed as images, and two-sided is
  chosen in that dialog. A request waits up to 24 hours.
- **Cockpit notes**: a listed result opens on click, and **Dismiss** removes
  an agent's question.

The chat assistant is not offered on a server, and the phone shows the Board
read-only.

## Signing in with your organisation's account

If the administrator connected the server to an identity provider (for
example a university's single sign-on), the pairing page shows **Sign in with
…** above the invite-code field. It works for people the administrator linked
to an account, and pairs the browser or phone like an invite code would. The
administrator sets it up with `oidc-set` and links people with `user-oidc NAME
--sub <their id>`.

## The phone app on a server

On a server your own daemon answers the phone app: there is no window to keep
open. Alerts, mail, calendar and to-do work as they do with a computer, with
the same three mail switches, and a section the administrator switched off is
not shown. From the phone you can archive and restore tabs, resume an earlier
chat of a tab, move a Claude or Codex tab between a project's worktrees, start
an agent in a worktree and open a CLI's sign-in tab. Reminders also reach you
when an agent asks something or finishes while no phone is looking at its tab.

Not offered there: the assistant, the presenter clicker, the Diverged list,
moving a tab to another machine, and starting a tab with a local model, a
start mode or a stored API key.

## The desktop app as a client

**Settings → Remote & mobile → Mobile → Connect to a server**: the server's
address, an invite code and a name for this computer → **Pair**, then **Open
the server window**. That window shows the server's workspace, beside your
own, never mixed. Opening a server file downloads it into your Downloads
folder and opens it here (documents, pictures, text and media; anything else
is only saved). **Forget this server** removes this computer's key.

## The secrets key

On a server, your mail and the passwords and tokens you chose to save are
sealed under one **secrets key**, kept in memory, never on disk in the clear.
After a reboot of the server it stays locked until one of your paired devices
signs in, or you type your **recovery code**. Manage it in **Settings → Mobile
→ Server → Secrets key**: **Set up the key** and **New recovery code** (shown
once, stored nowhere) — do this from the phone app or a browser you paired.

- **Revoking a device changes the key** and re-seals everything; your mail is
  re-encrypted in the background. Make a new recovery code afterwards, as the
  panel recommends.
- If a device reports **"This server's identity key changed"**, enter your
  recovery code: the device checks the new key against it without sending it.
  A code that should fit but doesn't means it is not your server.
- Agents in sandboxed tabs cannot read the key. Your own shell tabs, an SSH
  login as you and project scripts you allowed can — by design; the key
  protects your data at rest. The server's root can read a running service.

## Copilot completion on a server

Copilot sends the text of the file you edit to GitHub. Each user allows it per
project, as on a desktop. The administrator can switch it off for everyone:
**Settings → Server → Copilot code completion**. A running completion then
stops, and the editor says why.

## Project containers on a server

"Run this project in a container" works once the administrator switches
**Project containers** on (needs `podman` and `uidmap`). Your containers are
rootless Podman containers running as you; nobody else on the server can see
or enter them.

## API keys from the administrator

Everyone signs in to agent CLIs with their own login by default. The
administrator may offer an API key per CLI (Claude, Gemini) to chosen users
under **Settings → Mobile → Server → Agent credentials**; those users then
pick **the administrator's API key** under **runs on** in Manage CLIs. The key
never enters an agent. A Claude key can go **through the key broker**: users
never receive it, and each gets a **monthly budget** in tokens. See
`agent-clis` for API keys in general.

## Sharing

Projects, calendars and to-do lists can be shared between users of the same
server: see `server-sharing`.

## Day-to-day administration

| Task | Command |
|---|---|
| Is it running? | `systemctl status tabtivity-gateway` |
| Restart one person's session | `sudo systemctl restart tabtivity-serverd@NAME` (agents keep running) |
| A lost or stolen device | `tabtivity-admin-helper device-revoke NAME <device id>` |
| Make someone admin, or not | `tabtivity-admin-helper role NAME admin` / `… user` |
| Remove someone | `tabtivity-admin-helper user-remove NAME` (their account and files stay) |
| Who did what | `/var/lib/tabtivity-gateway/audit.jsonl` |
| Everything else | `tabtivity-admin-helper help` |
