# pi-remote-session

Run stock `pi` in your terminal, with your local model configuration, tools, and working directory. The opt-in launcher stores the transcript in a native Pi Roam session instead of a local JSONL file. Plain `pi` is unchanged.

## Why Roam needs a plugin

The CLI uses stock Roam's API to create the session. A normal Roam prompt starts a turn on the server; we haven't found a supported client API for saving an already-executed turn, including its tool results, without running it again. The `tavon.remote-session` worker plugin exposes that operation over Chord. It checks the caller's access and whether the conversation has advanced, writes native Durable entries, and replies after the commit. It does not reserve a turn in Roam's queue.

If Roam adds a supported transcript-import API with those checks, the sequential pilot would no longer need this plugin. Coordinating simultaneous turns is a separate [Durable feature request](DURABLE-FEATURE-REQUEST.md).

## Set up the pilot

The pilot is for people with SSH access as the owner of their Pi Roam server. A browser invitation alone is not enough. The launcher assumes Roam listens on `127.0.0.1:8799` on the server and that the owner's `pi-roam` command is at `~/.local/bin/pi-roam`.

1. On the server, stage the `roam/` directory from this repository and run `~/.local/bin/pi-roam plugin check <staged-directory>`. Copy the directory into one of the plugin directories reported by `~/.local/bin/pi-roam paths --json`. Run `~/.local/bin/pi-roam apply` and verify `tavon.remote-session` is `loaded` in `~/.local/bin/pi-roam plugin list --json`. Do not install `test/fixture/`.
2. On your computer, use Node 26.15.1 or later and have `pi` and `ssh` on `PATH`. Verify that SSH key login works without a prompt: `ssh -o BatchMode=yes alice@roam.example.com true`. Substitute your own SSH destination here and in the launch command.
3. From a checkout of this repository, install and link the launcher:

   ```sh
   npm ci --ignore-scripts
   npm link --ignore-scripts
   ```

4. From your project directory, launch Pi:

   ```sh
   pi-remote-session --ssh alice@roam.example.com
   ```

Without `npm link`, run `/path/to/pi-remote-session/bin/pi-remote-session.js` with the same options. Send your first prompt in the CLI: it creates a native session in Roam before the local turn starts. Opening and quitting Pi without prompting does not create a session. Open your usual Roam URL, sign in as the Pi owner, and look for the session in the session list. Its default title is `CLI · <directory> · <timestamp>`; `--name` overrides it. The launcher creates a private session at the Pi root by default; `--project <workspace-id>` places it below a specific project. Turns are written as they finish, not token by token. **Saved on Roam** means the Durable commit returned successfully.

**Wait until you quit the terminal Pi before sending a prompt from Roam.** The pilot does not reserve Roam's run queue. After quit, continue in the same Roam session; select a Roam model if the session has no default. Roam uses its own working directory and tools. It does not get your local checkout or rerun historical tools.

## How SSH and sign-in work

SSH forwards `127.0.0.1:18799` on your computer to `127.0.0.1:8799` on the server. If `18799` is in use, pass `--local-port <port>` to change the local end only. The tunnel does not expose Roam publicly or change any existing proxy.

Roam still requires its own sign-in. The launcher runs `pi-roam` over SSH to request a one-time owner link, redeems it through the tunnel, and uses the returned token to connect to Roam as the owner. It does not read browser credentials. When Pi exits, the launcher attempts to sign out and closes the tunnel. This flow does not sign in as an invited collaborator.

## Pilot limits

- Each launch with a prompt creates a new native Roam session. Continuing from the CLI, switching sessions, reloading the extension, and importing images are not supported.
- If a save cannot be confirmed, the CLI stops accepting prompts. It does not retry blindly or write a local transcript. Check the last entries visible in Roam before continuing; a lost response does not imply a failed commit.
- If you prompt in Roam while the CLI is working, Roam can start its turn. The CLI watches the native conversation and aborts its agent when it detects the overlap. If the watch misses a short run, the worker still rejects a stale save. After a conflict the CLI blocks further turns and does not retry; local tool effects are not undone. This is not a shared turn queue. See [blockers and review notes](BLOCKERS.md) for what full multiplayer needs.

## Develop and verify

The installable worker facet is in `roam/`; do not install the disposable `test/fixture/` plugin. The offline tests run stock Pi against an isolated Roam server, with fake model providers and no real provider credentials.

```sh
npm ci --ignore-scripts
npm run check
npm test
```
