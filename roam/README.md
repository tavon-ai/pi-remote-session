# Pi Remote Session

The launcher uses stock Roam to create the session. A normal Roam prompt starts a turn on the server; we haven’t found a supported client API for saving a turn stock Pi already ran locally without re-executing it. This worker plugin exposes that operation over Chord. It checks access and rejects stale writes, then returns the normal Chord result after the native Durable commit.

The plugin does not reserve a place in Roam’s turn queue. If Roam starts a competing turn or advances the conversation, an append returns a conflict without saving the batch. The CLI watches Roam’s existing conversation feed to abort an overlapping local turn before it tries to save. A supported transcript-import API could replace the plugin for the sequential pilot; [turn coordination](../DURABLE-FEATURE-REQUEST.md) is a separate problem.

## Install the worker plugin

Use the worker bundled with your installed `@tavon-ai/pir` package (`$(npm root -g)/@tavon-ai/pir/roam` after a global npm install), or use `roam/` from the same checkout if you installed from source. Update the CLI and worker together; the resume command requires the matching writer contract.

1. On the Roam server, stage a copy of this `roam/` directory and run `~/.local/bin/pi-roam plugin check <staged-directory>`. Do not install `test/fixture/`.
2. Copy the checked directory into one of the plugin directories reported by `~/.local/bin/pi-roam paths --json`. Run `~/.local/bin/pi-roam apply` and verify `tavon.remote-session` is `loaded` in `~/.local/bin/pi-roam plugin list --json`. If an update reports `needs_install` after a package metadata change, follow your deployment’s procedure for restarting Roam and check again.
3. From your computer, verify that SSH key login works without a prompt: `ssh -o BatchMode=yes alice@roam.example.com true`. Substitute the SSH account that owns the Roam server. The launcher assumes Roam listens there on `127.0.0.1:8799` and that the owner’s `pi-roam` command is at `~/.local/bin/pi-roam`.

## How SSH and sign-in work

Each launch forwards a private Unix socket on your computer to `127.0.0.1:8799` on the server, so simultaneous launches don’t compete for a local port. If you need a specific local TCP port instead, pass `--local-port <port>`. The tunnel does not expose Roam publicly or change any existing proxy.

Roam still requires its own sign-in. The launcher runs `pi-roam` over SSH to request a one-time owner link, redeems it through the tunnel, and uses the returned token to connect to Roam as the owner. It does not read browser credentials. When Pi exits, the launcher attempts to sign out and closes the tunnel. A browser invitation alone is not enough for this flow.

## Develop and verify

From the repository root, run `npm ci --ignore-scripts`, `npm run check`, and `npm test`. The tests run stock Pi against an isolated Roam server with fake model providers; they need no real provider credentials.
