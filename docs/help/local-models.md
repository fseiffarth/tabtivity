---
id: local-models
title: Local models with Ollama
keywords: [ollama, local model, model, gpu, vram, pull, download, offline, vibe, mistral, autocomplete, qwen, llama, gemma, vllm, runtime, model server, shared server]
related: [agent-clis, files-and-viewers, root-console, mail-calendar]
---

Tabtivity runs open-weight models on your own machine through Ollama. Nothing
leaves the machine. Local models power Local Model agent tabs, editor
autocomplete and the mail assistant.

## 1. Install Ollama

1. Click the **Models & agents** button in the status bar (chip icon) and pick
   the **Ollama** tile (hovering it and picking **Install Ollama…** lands on
   the same section) — or open **Settings → Agents → Ollama Models**.
2. **Linux**: click **Install Ollama**. A terminal tab runs
   `curl -fsSL https://ollama.com/install.sh | sh`; enter your password when the
   script asks for sudo (it registers a system service). The panel moves on by
   itself once Ollama answers, or click **Re-check**.
3. **macOS / Windows**: **Install Ollama** runs the installer without a
   terminal. If that fails, click **Run in terminal**:
   - macOS: `curl -fsSL https://ollama.com/install.sh | sh`
   - Windows: `winget install --id Ollama.Ollama -e --silent --accept-source-agreements --accept-package-agreements`
     (approve the UAC prompt if asked).

   Then click **Re-check**. Tabtivity then starts the server.
4. You can also download it from `https://ollama.com/download`.

An Ollama you installed with Homebrew's formula (`brew install ollama`) on a
Mac is updated by that Homebrew: the update button runs `brew upgrade ollama`,
since the script's app would stay behind the formula's `ollama`. A server
`brew services` runs is restarted through it. The formula can trail Ollama's
releases, so the notice may stay until Homebrew has the new version.

## 2. Check the server

- The Ollama panel's header says **Server running** or **Server not
  running** with a **Start** button. Tabtivity prefers the system service
  (`systemctl start ollama`) and falls back to `ollama serve`; a server Tabtivity
  started itself is stopped again when Tabtivity quits.
- **Restart Ollama** hands a server back to whoever ran it: the system service,
  a `brew services` job, a Linux snap (which may ask for your password), or on
  Windows and macOS Ollama's own tray / menu bar app, which is started again and
  keeps running after you quit Tabtivity. Tabtivity runs the server itself (and
  stops it on quit) when no app was running, when you chose a context window,
  keep-alive, cache precision or model folder here, after **Reset**, and from
  the small-context question before an agent tab.
- **Upgrade** uses the installer the copy came from: ollama.com's, Homebrew,
  snap, Scoop or Chocolatey (which asks for administrator rights). On Linux, a
  copy elsewhere (say `~/.local/bin`) comes before anything the install script
  writes, so the panel names it instead of offering an upgrade.
- The Models & agents menu shows "Ollama running" / "Ollama stopped".
- From a terminal: `ollama --version` and `ollama list`. The default address is
  `127.0.0.1:11434`.

## 3. Download (pull) a model

1. In **Settings → Agents → Ollama Models**, go to **Browse the Ollama
   registry**.
2. Type an exact name into the pull field (for example `qwen2.5-coder:7b`) and
   click **Pull**, or search, sort and filter the catalog and click **pull**
   on a size.
   The **Download** filter (≤ / ≥ / > a number of GB) keeps models whose
   largest variant downloads that much; cloud-only models drop out of it.
3. A progress bar tracks the download; you can pause and resume it, and an
   interrupted download can be continued.
4. **Model download location** changes where models are stored (useful when
   the home disk is small). For a systemd-managed server, **Apply to the
   service…** runs the one-time service change in a terminal tab.

### Models from Hugging Face

Ollama also pulls GGUF models straight from Hugging Face. In **Browse the
Ollama registry**, switch **Source** to **Hugging Face**: the list shows GGUF
repos, and each card's picker lists the repo's quantizations (`Q4_K_M` first
when there is one). **Pull** downloads `hf.co/<user>/<repo>:<quant>`. You can
also type such a name into the pull field, for example
`hf.co/bartowski/Qwen2.5-7B-Instruct-GGUF:Q4_K_M`.

- Only GGUF files work; a repo with only safetensors is not listed. A
  quantization split into several files (`-00001-of-00003`) is not offered:
  Hugging Face does not serve it to Ollama.
- A **gated** repo needs its terms accepted on Hugging Face and Ollama's public
  key added to your account (Settings → SSH keys). **Copy Ollama's key** on the
  gated card puts it on the clipboard: `~/.ollama/id_ed25519.pub`, or
  `/usr/share/ollama/.ollama/id_ed25519.pub` for the system service. No Hugging
  Face token or login is entered in the app: Ollama signs the pull with that key.
  Pull a gated repo as `huggingface.co/<user>/<repo>:<quant>` (the browse list
  does this for you); `hf.co/…` is refused even with access granted.
- Once downloaded, a Hugging Face model works like any other: load it, open a
  Local Model tab with it, check it for updates.

Delete a model from **Downloaded Models** with **Delete**; **Update**
re-pulls it.

## Which model to start with

Pick by the memory the model must fit into: GPU memory (VRAM) if you have a
dedicated GPU, otherwise system RAM. Sizes are approximate download sizes.

| Your machine | Suggested model | Size |
|---|---|---|
| Under 8 GB RAM, no GPU | `qwen2.5-coder:1.5b` or `llama3.2:1b` | about 1 GB |
| 8–16 GB RAM, no GPU | `qwen2.5-coder:3b` or `llama3.2:3b` | about 2 GB |
| 16 GB+ RAM, or a GPU with 8 GB | `qwen2.5-coder:7b` | about 4.7 GB |
| GPU with 16 GB or more | `qwen2.5-coder:14b` or `gemma3:12b` | about 8–9 GB |

For autocomplete, a small model (1.5b–3b) answers fastest even on a big
machine. For agent tabs, Mistral included, the model must support tool
calling; the Models & agents menu tags models without it "no tools". Mistral
sends its own file and shell tools with every request whatever its settings
say, so a "no tools" model gets no Mistral tab (it used to open one that
could only chat).

## 4. Load a model onto the GPU

1. Open the **Models & agents** menu. Models are grouped as "Running models"
   and "Models on disk".
2. On a model, click **GPU** (every layer offloaded) or **CPU**. The model
   stays loaded until you unload it.
3. Click a loaded model's name to make it the **default** local model.
4. Optional role chips assign a loaded model to a task: **Autocomplete**,
   **Prose autocomplete**, **Tabs** (the model Local Model tabs use),
   **Mail** and **Suggestions** (the model that proposes an agent chat's next
   prompt, see below). An Ollama cloud model (a `-cloud` tag) runs on ollama.com, so
   its **Mail** chip is greyed out, and a single loaded cloud model is never
   given the roles on its own.
5. **Clear** on a model deletes its stored Mistral Vibe conversations, after
   you confirm, so no tab can continue one. Once any tab of a model has read
   mail, every tab of that model has its calendar and board changes held for
   your approval; clearing its conversations ends that for new tabs. Close
   the model's tabs first: the menu names any that are still open. Settings
   and logins are kept.
6. **Unload** frees a model's memory, and it stays unloaded: prompt
   suggestions, prompt and mail autocomplete and the editor's automatic
   completions skip it rather than load it back. **Load** it again (here or
   from the phone) to bring them back; restarting Tabtivity does too. What
   you start yourself — a Local Model tab, a mail summary, a completion you
   ask for — still loads it.
7. Optional: under **Load on Tabtivity start** in the Ollama panel, tick models to
   load automatically at launch (not in Energy Saver mode unless you allow it).
8. From a paired phone, Home → **Local models** loads and unloads installed
   models too (help topic `mobile`, "Local models from the phone").

**What's next suggestions.** With a loaded model on the **Suggestions** role,
the Chat of an agent tab (and the navigation prompt box) offers a dimmed
one-line next prompt after each turn; Tab or → takes it, and a chip names who
wrote it (Claude's own suggestion or the local model). The chip **While
typing** beside the role chip also lets that model continue a prompt you are
typing, dimmed after your text. An Ollama cloud model cannot take this role,
and an unloaded model is skipped.

**Test speed.** A running model's card in the Models view (and each runtime
model row) has **Test speed**: it sends one fixed prompt (about 1000 tokens in,
128 out) and shows a chip such as 42 t/s; hover for generation and prompt
rates, time to first token, load time and when it was tested. The result
survives a restart, and the `+` menu's Local Model group shows the tested speed
beside the model.

## Other runtimes (llama.cpp, LM Studio, Lemonade, oMLX)

Only Ollama has been tested so far, so the other runtimes are hidden until you
turn on **Settings → System → Experimental → Other local runtimes**. Turning it
off hides them again, on the phone too; saved runtimes are kept, and a tab
already open on one keeps running.

With the switch on, a Mac with Apple Silicon and macOS 15, 26 or 27 shows
**Models → Local models → Managed oMLX**, for testing a separate copy (other
computers do not show it). Choose **Install oMLX**, then
**Download** on the test model. The card shows the download size; installing
needs about 2.6 GB of free space. You can
cancel and try again. **Start** checks that the server sees the downloaded
model. Choose **Stop** before updating the program or changing models.
**Delete** asks first and removes only that managed model; the program itself
cannot be removed from here yet. The server stops
when you quit. Turning the switch off hides the card but leaves a server you
started running until then. This experiment covers setup only: no agent tab
uses this copy, and Ollama defaults stay unchanged.

With the switch on, Ollama is not the only server. In the Models view, **Add runtime…** (after the
Ollama tab) saves another server that runs models on this machine: a **llama.cpp
server**, **LM Studio**, **Lemonade**, on a Mac **oMLX**, or any
**OpenAI-compatible server**. Pick
the kind, type the address (it is pre-filled with the kind's usual port), press
**Probe** to see whether it answers (engine, version, model count) and **Add**.
Each saved runtime gets a tab beside Ollama and its own block in the Models &
agents menu (a runtime that is down shows **Not running**). The Local models
page also offers **Install** cards for the three that Tabtivity can install.

- **Status and process.** The tab shows the address, whether it answers, engine
  and version. **Start** and **Stop** work only on a copy Tabtivity installed
  itself, on a loopback address; a server you started some other way is only
  connected to, never stopped from here. Tabtivity stops the ones it started
  when it quits. A llama.cpp or Lemonade server Tabtivity starts gets a new
  random key each time and answers only requests that carry it: Tabtivity's
  own, and the agent tabs you open on it (a tab that was open across a restart
  of its runtime needs restarting too). Web pages and other agents get no
  answer. Its downloads and settings stay in Tabtivity's folder for that
  runtime, not your own `~/.cache`. LM Studio's server has no such key from the
  command line. **Install** downloads and checks the program (llama.cpp and
  Lemonade against a pinned checksum), unpacks it into Tabtivity's own folder in
  the install sandbox, and shows the installer's last line; **Update** appears
  when a newer version is pinned. It says so where no install is offered (LM
  Studio does not support Intel Macs, so none is offered there).
- **Models.** Rows list the runtime's models, with **Load** / **Unload** where
  the runtime allows it (llama.cpp needs its router mode), **Test speed**, and
  **Delete** after a confirmation (only models the runtime itself downloaded).
  **Download a model** takes `user/repo` or `user/repo:quant` (Hugging Face) for
  llama.cpp and LM Studio, or a catalog name for Lemonade, with progress.
- **Parallel requests** (LM Studio, and a llama.cpp server Tabtivity starts)
  is how many requests one loaded model answers at the same time, 1 to 8. With
  1, two agent tabs on the same model take turns. Each request keeps its full
  context window, so memory use grows with the number: try 2 first on a small
  GPU. It applies when the model is next loaded from here (LM Studio: unload it
  first) or the server next started from here (llama.cpp: **Stop**, then
  **Start**). An LM Studio model with a small maximum context gets fewer. For many
  people on one GPU machine, use a shared vLLM server (below).
- **External oMLX** (Macs with Apple Silicon). Install it, start it
  and download or delete its models in its own app, then add it here (it usually
  listens on port 8000). oMLX's app has you set an API key when you first open
  it. Create a **sub key** in its security settings and save that one in the
  **API key** field of the runtime's tab; it goes into your keychain. Agent tabs
  on this runtime get the key too, and the main key could also change oMLX's
  settings. Its rows have **Load**, **Unload**, **Test speed** and **Open
  with …**.
- **Open with …** on a model row lists the coding agents that can run on that
  runtime and model; one that cannot is greyed with its reason (for example
  Pi, Cline, Droid, OpenClaw and Copilot run on Ollama only for now, or the model lacks
  tool calls). A pick opens the tab in the current project, the root console or
  the box, loading the model first when needed. In a **Local models only**
  project only Ollama models are offered for now.
- A generic OpenAI-compatible address cannot be shown to run on this machine
  (a proxy may forward to a cloud model), so it is marked **not verified
  local** and never counts as a local model. An address on another computer
  needs the setting that allows a server on another computer first. Runtimes
  are not available on a hosted server.

## A model server on another machine (vLLM)

This needs **Other local runtimes** (above) turned on. A runtime can also be a server on a machine you reach over SSH: a remote
project's host or one of the status bar's **Machines** entries. It is made for a
shared **vLLM**: one account runs the server and several people use it, each
through their own SSH login.

- **Start the server on that machine's own loopback**, for example
  `vllm serve <model> --host 127.0.0.1 --port 8000 --enable-auto-tool-choice
  --tool-call-parser <parser>`. Give an API key in the `VLLM_API_KEY`
  environment variable, not on the command line, which every account on the
  machine can read.
- **Add it.** Models view → **Add runtime…** → **Where: A connected machine**.
  Pick the machine (**Connect…** when it is not connected), the server (vLLM
  or another OpenAI-compatible one), its port, the account that runs the server
  when that is not you, and the key if it has one. Tabtivity asks once, naming
  the machine and the port, then connects and lists the models. In the `+` menu,
  **Find models on <machine>** does the same for vLLM's usual port 8000.
- **How it is reached.** The port is forwarded over your SSH connection to a
  private socket on this computer; no network port is opened. Before it
  connects, and again while the connection is in use, Tabtivity checks which
  account runs the server on the machine: yours or the one you named. For any
  other account nothing is sent, and the status line names that account with
  **Use this account's server**.
- **The key** is kept in the system keychain and is never shown again. An agent
  on this computer does not get it; an agent that runs on the machine itself
  can read it.
- **Status line.** The runtime's tab shows the machine, the port and the state
  with its action: **Connect…** for the machine, **Connect tunnel**,
  **Disconnect**, or the key field when the server asks for a key. Nothing on
  the machine is started, installed, downloaded or deleted from here.
- **Tabs.** Once the runtime has listed its models, the `+` menu has a group
  **<name> models · <machine>**: pick a model, then the agent. In a remote
  project on that same machine, **<agent> on <machine>** (OpenCode, Claude Code
  or Codex) runs the agent on the machine, beside the server and without a
  tunnel; **<agent> on this computer** goes through the tunnel.
- **After a restart** a tab whose tunnel is closed does not start by itself:
  click the tab and the tunnel opens again. A connection that dropped and came
  back reopens the tunnel while its tabs still run.
- **Limits.** Prompts and every file the agent reads are sent to that machine,
  and whoever runs the server can read them. Such a runtime is not a local
  model: a **Local models only** project does not offer it. A Windows desktop
  cannot reach a model on another machine yet.

## 5. Open a Local Model tab

1. Install a runner. **OpenCode** is the first choice when installed; the
   Ollama panel also offers **Install Vibe** for **Mistral Vibe** (no
   administrator rights needed; Linux/macOS
   `curl -LsSf https://mistral.ai/vibe/install.sh | bash`).
2. Click `+` on a tab bar. The **Local Model · <model>** group lists the
   agents that can drive your Tabs/default model: **OpenCode** and **Pi**
   first, then **Mistral**, then any installed Claude Code, Codex, Droid,
   OpenClaw, Cline or Copilot (through `ollama launch`) — every one only when the model
   supports tool calling. A ⚠ marks the agents built around hosted frontier
   models, which a local model may answer badly.
   With Ollama 0.40.26 or later, the first **Pi** tab in a project downloads
   Ollama's Pi plugin, so it needs an internet connection; later ones do not.
   The group's **Model:** row picks which local model the tabs use (a model
   that cannot call tools gets no agent).
3. If the model is not on the GPU yet, the group offers **Load onto GPU to
   start an agent** first.
4. Pick an entry; the tab runs fully on your machine.

## 6. Autocomplete in the editor

1. Reveal the file panel, open its **Project settings**, and in the **Native
   Viewers** table tick **Autocomplete** for the file types you want. It is
   off by default and local-only.
   The editor toolbar's **Autocomplete** button turns it on for that one tab;
   beside it pick **Local** or **Copilot** (with the experimental Copilot
   feature on) and **Auto** or **On request**. Both default to Auto, which
   asks after a pause with the caret at the end of a line; pick On request
   (Ctrl+Space only) to spend fewer of a Copilot account's completions. A short note says why nothing comes
   (no local model loaded, Copilot not allowed for this project).
2. In the editor, pause typing (Auto) or press **Ctrl+Space**. **Tab** accepts,
   **Ctrl+→** takes one word, **Alt+→** the rest of the line, **Shift+Tab** cycles the length (sentence → block
   → scope), **Esc** dismisses.

## Troubleshooting

- **"unable to spawn vibe"** in a Local Model tab: install Vibe (step 5).
- **The Local Model group is empty**: the model has no tool calling,
  or no agent CLI is installed. Pick a tool-capable model (for example
  `qwen2.5-coder`).
- **"Running on CPU — load onto GPU"**: click it; if the model still lands on
  the CPU, it may not fit into VRAM — choose a smaller size.
- **The agent forgets what you said, or writes tool calls as text**
  (`<google_search>…`): the model's context window is too small, and Ollama
  cuts the prompt without an error. Open **Manage models**: **Context window**
  shows what each loaded model has. **Automatic** gives 65,536 tokens on a
  machine with 32 GB of memory or more (RAM plus a graphics card's own) and
  32,768 below (a GPU with 48 GB keeps Ollama's own, larger default). Pick a size (at least 16,384 tokens) and
  press **Restart Ollama**, then open a new agent tab. It applies to the
  server Tabtivity starts; `OLLAMA_CONTEXT_LENGTH` set in your environment, or
  on a system service, wins.
- **The agent compacts or fails on the first message** ("the prompt is longer
  than the context length"): Ollama was started by something other than
  Tabtivity, usually its own app after a login or an update, and runs with
  4,096 tokens. Opening a local agent from **+** then asks to restart Ollama
  under Tabtivity. An agent tab that was already open keeps the small size:
  open a new one after the restart.
- **Ollama behaves oddly after you tried some settings**: **Reset Ollama
  settings** in the Ollama panel puts **Context window**, **Keep a model
  loaded after its last use** and **Context and prompt cache precision** back
  to automatic and restarts Ollama under Tabtivity. Your models, their folder
  and Ollama's own settings stay as they are.
- **Two subagents or several tabs on one model re-read their prompts on every
  switch**: Ollama keeps recent conversations in a cache that is too small at
  full precision. **Context and prompt cache precision** in the Ollama panel
  chooses 8-bit (half the memory, barely noticeable quality cost) or 4-bit (a
  quarter, less accurate); it turns on flash attention. A server Tabtivity
  starts takes it after **Restart Ollama**; for a system service, **Apply to the
  service…** opens a terminal with the command, which restarts the service and
  unloads every model. `OLLAMA_KV_CACHE_TYPE` in your environment wins.
- **An idle agent tab's next message is slow** (it waits for the model to
  load and re-reads the whole conversation): Ollama unloads a model 5 minutes
  after its last request, and agents cannot ask for longer. In **Manage
  models**, **Keep a model loaded after its last use** sets 30 minutes, 1 hour
  or until unloaded, at the cost of the memory the model holds. A server
  Tabtivity starts takes it after **Restart Ollama**; for Ollama running as a
  system service, **Apply to the service…** opens a terminal with the `sudo`
  command (a systemd drop-in), which restarts the service and unloads every
  model. `OLLAMA_KEEP_ALIVE` set in your environment wins.
- **Claude Code on a local model refuses every command** ("auto mode's
  check had no usable answer"): the tab is in Claude Code's auto mode, whose
  safety check runs on the same local model and gets no usable answer. The tab
  shows a card while its last turn ended in auto mode; press **Shift+Tab** in
  the terminal to switch to another mode (Tabtivity never picks the mode).
  Where Claude stops on **Auto mode can't check actions in this session**, the
  Chat and the phone show it as a question: **Stay in auto mode** makes Claude
  ask you for each such action, **Cancel** drops this one. Its third choice,
  accept edits mode, runs commands with no safety check and is only in the
  terminal (Shift+Tab).
- **Integrated GPU ignored**: some Ollama versions need `OLLAMA_IGPU_ENABLE=1`
  in the server's environment; the Models & agents menu offers the fix.
- **Server won't start**: run `ollama serve` in a terminal to see its error.
- **Ollama on another machine**: `ollama_host` in `settings.json` points
  Tabtivity at another address; a non-local host also needs
  `ollama_allow_remote_host`. There is no UI for this yet.

## Local models only projects

A project can be set to **Local models only** (the project pill's menu →
**Local models only…**; the pill's hover card then says so). Then no cloud model
reads it: only agent tabs on an installed local Ollama model start in it, the
**+** menu offers only the local-model rows, other projects' and boxes'
agents see an empty folder where it is, and a file of the project cannot be
dropped onto an agent that is not on a local model. Turning it on closes the
project's running cloud agent tabs.

A project in a **Docker container** can be set too. Its local-model tabs then
run in this computer's agent sandbox, not in the container (they need the
Ollama on this computer, and the sandbox is what holds them to it); its shells
and builds stay in the container, and no agent starts inside the container.
A remote or VM project cannot be set yet.

OpenCode cannot be kept on the local model while the project keeps its network
(it re-reads a config file the agent writes while it runs, so the agent could add
a cloud provider): its local row is not offered there and an OpenCode tab is
refused with a message naming the local agents that can run. It starts again when
**Cut network** is on (below). With the network on, the other local agents run
(Pi, Claude Code on Linux, Codex, Droid, OpenClaw, Cline, Copilot, Mistral).

It does not stop what a local agent does with its own network (a fetch tool, a
`curl`, a `git push`, switching to an Ollama cloud model mid-session), and
shell tabs, the root console's Host session and Windows have no sandbox that
hides the folder.

**Cut network** (Linux; the switch under Local models only in the same dialog)
takes the network away from the project's local tabs. Their sandbox has no
network at all; the only way out is a relay inside Tabtivity to the local Ollama.
It carries chat, generate, embeddings, the model list and show; it refuses
installing, copying, creating, pushing or deleting a model, and it checks that
every request names a model that runs on this machine, so a `/model` switch to
an Ollama cloud model fails. The model lists the agent sees show local models
only. The cockpit, help and markup tools and sending a file to your phone keep
working; the web tool, git push and release, the schedule and the mail tools do
not. Only **OpenCode, Claude Code and Codex** have been run with the network
cut: Pi, Droid, Cline, OpenClaw, Copilot and Mistral are refused in such a project,
naming themselves. The sandbox is built when a tab starts, so changing the
switch asks whether to restart the project's running local tabs and never does
it by itself. On macOS and Windows the switch cannot be turned on.

It is refused for remote, VM and container projects, a folder with another
project or a box folder inside it, and an Ollama that is not on this machine.
