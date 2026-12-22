# pi-remote-session

## Idea

I want to work in my local terminal, keep the session history in [Roam](https://pi.dev/roam), and pick up the same conversation in the browser. My terminal Pi should still use my local tools, files, and model configuration. Only the transcript should sync—not my checkout or execution environment.

The idea: **the CLI uses a native Roam session instead of a local transcript.** The first prompt creates the session in Roam, then stock Pi runs the turn locally and saves its transcript as it goes. You can watch in Roam and continue there after quitting the CLI. Turns started in Roam use Roam’s own tools and files. Plain `pi` is unchanged.

## Getting started

You need Node 26.15.1 or later, stock `pi` on your `PATH`, and SSH key access as the owner of a Roam server. Install the [`tavon.remote-session` plugin](roam/README.md#install-the-worker-plugin) on that server first. It saves turns the CLI already ran without running them again. See the [plugin guide](roam/README.md) for server setup and sign-in details.

From a checkout of this repository:

```sh
npm ci --ignore-scripts
npm link --ignore-scripts
```

Then, from your project directory, replace the example SSH destination with your own:

```sh
pi-remote-session --ssh alice@roam.example.com
```

To omit the flag in future launches, add `export PI_REMOTE_SSH=alice@roam.example.com` to your shell configuration. `--ssh` overrides it. There is no built-in hostname. You can launch several terminal sessions at once: each uses its own private SSH tunnel socket by default.

Send a prompt to create the session. Like sessions started in the Roam UI, it inherits the workspace’s sharing default (shared with people who already have access, unless the default is set to Private).

Pi shows **View in Roam** with the full browser URL; type `/roam` to see it again. Click the URL (your terminal may require a modifier key), or copy it if your terminal does not support hyperlinks. The link does not sign you in or grant access. If Roam has no public address (a configured hostname or Radius address), look for `CLI · <directory> · <timestamp>` in Roam’s session list instead. Use `--name` if you want a custom title.

**Saved on Roam** means the transcript commit succeeded. Quit the terminal Pi before sending a prompt from Roam; you can then continue in that same session.

## Pilot and open questions

**Local execution cannot yet reserve the native Roam run queue.** If you send from the browser while the CLI is working, Roam can start a competing turn. The CLI stops its agent on a detected conflict and refuses to retry, but tools that already ran may have changed files.

The main [Durable / Chord feature request](DURABLE-FEATURE-REQUEST.md) is to admit a turn through Durable’s existing queue, then let an external CLI execute it locally. Roam would expose that operation over Chord. A browser prompt could then wait behind the local turn instead of racing it. The open question is whether a supported delegation API already exists or Durable needs to add one.

Each CLI launch starts a new session on its first prompt. Resuming in the CLI, reconnecting after an unconfirmed save, sign-in for invited collaborators, and image import are not supported. See [blockers and review notes](BLOCKERS.md).
