# Stream test server (probe P6)

Sends the phone a small message every 25 s and a "notice" at random moments.
It has no dependencies, listens on this computer only (127.0.0.1) and carries
nothing but counters and times. Run the commands in PowerShell or a normal
terminal, not in Git Bash (it rewrites `/stream`).

## Before

```
tailscale serve status
```

Note what is listed. The commands below add HTTPS port **8446** and leave 443,
8443 and 10000 alone. If 8446 is already listed, use another free number.

## Start

Keep this window open, and keep the computer from sleeping for the 12 hours:

```
node stream.mjs
```

In a second window, make it reachable from your own tailnet:

```
tailscale serve --bg --https=8446 --set-path=/stream http://127.0.0.1:8791/stream
tailscale serve status
```

The old entries must still be there. In the phone app, enter
`https://<this computer's tailnet name>:8446` as the stream test address,
without `/stream`.

Check it from any device on the tailnet; a `hello` line must appear at once:

```
curl -N https://<this computer's tailnet name>:8446/stream
```

## Undo

```
tailscale serve --https=8446 --set-path=/stream off
tailscale serve status
```

Then press Ctrl+C in the server's window. Do not use `tailscale serve reset`:
it also removes the entry the phone page needs. Do not use `tailscale funnel`:
it would publish the port on the internet.

## Options

`--port 8791`, `--beat 25`, `--notice-min 180`, `--notice-max 720` (seconds).
The window shows when a stream opens or closes and when this computer paused.

On Linux the server's clock stands still while the computer is suspended, so a
suspend is not reported as a pause. Keep the computer awake there.
