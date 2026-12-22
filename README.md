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

To launch without `--ssh`, set `PI_REMOTE_SSH` in your shell configuration.

Send a prompt to create a session with the workspace’s default sharing settings. Open **View in Roam** (or run `/roam` to see the link again). Wait for **Saved on Roam**, then quit `pir` before continuing in the browser.

## Resume a Roam session in the CLI

Start `pir` from the directory where you want your tools to run, connected to the same server. Before sending a prompt, run `/roam-resume` to pick an idle session, or `/roam-resume <session-id-or-url>` to open it directly.

See the [usage guide](USAGE.md) for launch options, finding sessions without a browser link, and how resume works.

## Pilot and open questions

**Local execution cannot yet reserve the native Roam run queue.** If you send from the browser while the CLI is working, Roam can start a competing turn. The CLI stops its agent on a detected conflict and refuses to retry, but tools that already ran may have changed files.

The main [Durable / Chord feature request](DURABLE-FEATURE-REQUEST.md) is to admit a turn through Durable’s existing queue, then let an external CLI execute it locally. Roam would expose that operation over Chord. A browser prompt could then wait behind the local turn instead of racing it. The open question is whether a supported delegation API already exists or Durable needs to add one.

Reconnecting after an unconfirmed save, sign-in for invited collaborators, and image import are not supported. See [blockers and review notes](BLOCKERS.md).
