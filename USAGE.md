# Using `pir`

## Launch options

Set `export PI_REMOTE_SSH=alice@roam.example.com` in your shell configuration to launch without `--ssh`. There is no default host, and `--ssh` overrides the environment variable. By default, each launch uses its own private SSH tunnel socket, so you can run several terminal sessions at once.

## Find a session in Roam

The first prompt creates a session with the workspace’s sharing default, just like a session started in the Roam UI. Once its title is set, Pi shows **View in Roam** if the server has a public address (a configured hostname or Radius address). Use `/roam` to see the link again. The link does not sign you in or grant access.

Without a public address, look for `<directory> · YYYY-MM-DD HH:mm` (UTC) in Roam’s session list. Pass `--name` at launch to set a custom title.

## Resume from your terminal

Before your first prompt in a fresh `pir` session on the same server, use `/roam-resume` to browse sessions across projects, most recently active first. Use the arrow keys to select a session, Enter to open it, or Esc to cancel. To skip the picker, pass a workspace ID or a link from **Copy link** or `/roam` to `/roam-resume`.

The picker shows the last-used local checkout and Git branch when available. It starts with the directory name and adds parent directories only when needed to distinguish paths. Outside Git it shows the local directory instead. A `⚠` marks a different directory; if you select that session in the picker, Pi shows both paths and asks for confirmation. A branch change alone does not prompt, and Pi never switches directories or branches.

These hints are updated after a local turn saves to Roam. They’re specific to the SSH destination and stored only on this machine, under `${XDG_STATE_HOME:-$HOME/.local/state}/pi-remote-session/sessions/`. Sessions without hints can still be resumed.

Pi loads the same history Roam would use for its next turn, including any compaction summary. It doesn’t replay tools, load earlier compacted-away history, or create a local transcript. New turns use your local model and tools and save to the same Roam conversation.

Resume requires an idle conversation with no queued turns or open CLI import. Quit the old CLI cleanly before resuming; recovering an import left open after a crash is not supported. Update the [worker plugin](roam/README.md#install-the-worker-plugin) along with the CLI.

## Move a session to another project

While the current `pir` session is idle, run `/roam-move`, choose another Roam project or **Global (no project)**, and confirm. Use `/roam-move global` to skip the picker and go straight to confirmation. To move an older session, resume it first. Moving keeps its history and browser link, but can change who has access and which settings and tools it inherits from Roam. It does not change your local directory or where new sessions are created.
