# pir — Pi Remote Session

## Idea

I want to use my beloved local Pi but keep the session history in [Roam](https://pi.dev/roam). My terminal Pi should still use my local tools, files, and model configuration. Only the transcript should sync—not my checkout or execution environment.

The idea: **the CLI uses a native Roam session instead of a local transcript.** The first prompt creates the session in Roam, then stock Pi runs the turn locally and saves its transcript as it goes. You can watch in Roam and continue there after quitting the CLI. Turns started in Roam use Roam’s own tools and files. Plain `pi` is unchanged.

## Getting started

You need Node 26.15.1 or later and SSH key access as the owner of a Roam server.

1. **Install [stock Pi](https://pi.dev/)** and make sure `pi` is on your `PATH`. `pir` launches your existing Pi with an extension; it does not install or replace Pi.
2. **Install `pir` on your computer:**

   ```sh
   npm install -g @tavon-ai/pir
   ```

3. **Install the bundled [worker plugin](roam/README.md#install-the-worker-plugin) on your Roam server.** Use the `roam/` directory from your installed package (`$(npm root -g)/@tavon-ai/pir/roam`) so the CLI and worker match. The npm install does not touch your server.
4. **Run `pir` from your local project directory**, replacing the example SSH destination with your own:

   ```sh
   pir --ssh alice@roam.example.com
   ```

To omit the flag in future launches, add `export PI_REMOTE_SSH=alice@roam.example.com` to your shell configuration. `--ssh` overrides it. There is no built-in hostname. You can launch several terminal sessions at once: each uses its own private SSH tunnel socket by default.

Send a prompt to create the session. Like sessions started in the Roam UI, it inherits the workspace’s sharing default (shared with people who already have access, unless the default is set to Private).

Pi shows **View in Roam** with the full browser URL; type `/roam` to see it again. Click the URL (your terminal may require a modifier key), or copy it if your terminal does not support hyperlinks. The link does not sign you in or grant access. If Roam has no public address (a configured hostname or Radius address), look for `<directory> · YYYY-MM-DD HH:mm` (UTC) in Roam’s session list instead. Use `--name` if you want a custom title.

**Saved on Roam** means the transcript commit succeeded. Quit the terminal Pi before sending a prompt from Roam; you can then continue in that same session.

## Resume a Roam session in the CLI

Open a fresh `pir` window connected to the same Roam server. Before sending a prompt, run `/roam-resume` to browse sessions across projects, most recently active first. Use the arrow keys to choose a session, Enter to open it, or Esc to cancel. To skip the picker, run `/roam-resume <session-id-or-url>` with the session's workspace ID or a link from **Copy link** or `/roam`. Run the CLI from the local directory where you want its tools to work; it does not switch directories to match Roam.

The picker shows the last-used local checkout and Git branch when available. It starts with the directory name and adds parent directories only when needed to distinguish paths. Outside Git it shows the local directory instead. A `⚠` marks sessions last used in a different directory. If you resume one interactively, Pi shows both paths and asks before opening the session. A branch change alone does not prompt, and Pi never switches directories or branches.

These hints are updated after a local turn saves to Roam. They’re stored only on this machine, under `${XDG_STATE_HOME:-$HOME/.local/state}/pi-remote-session/sessions/`, and are specific to the SSH destination you used. Sessions without a hint still work normally.

Pi loads the conversation history Roam would use for its next turn, including any compaction summary, into memory. It does not replay old tools, load earlier compacted-away history, or create a local transcript. New turns use your local model and tools and save to the same Roam conversation.

Update the [`tavon.remote-session` worker plugin](roam/README.md#install-the-worker-plugin) along with the CLI. Resume requires the conversation to be idle with no queued turns or open CLI import. Quit the old CLI cleanly before resuming; recovering an import left open after a crash is not supported.

## Pilot and open questions

**Local execution cannot yet reserve the native Roam run queue.** If you send from the browser while the CLI is working, Roam can start a competing turn. The CLI stops its agent on a detected conflict and refuses to retry, but tools that already ran may have changed files.

The main [Durable / Chord feature request](DURABLE-FEATURE-REQUEST.md) is to admit a turn through Durable’s existing queue, then let an external CLI execute it locally. Roam would expose that operation over Chord. A browser prompt could then wait behind the local turn instead of racing it. The open question is whether a supported delegation API already exists or Durable needs to add one.

If you don't resume, the first prompt creates a new Roam session. Reconnecting after an unconfirmed save, sign-in for invited collaborators, and image import are not supported. See [blockers and review notes](BLOCKERS.md).
