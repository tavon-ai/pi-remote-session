# pi-remote-session

Run stock `pi` locally and store the session in a native Pi Roam conversation instead of writing a local transcript. The CLI keeps its local model configuration, tools, and working directory. Roam adds live viewing, collaboration, and continuation. A turn run by Roam uses Roam's own tools and files; this project does not sync files or redirect tools.

**Status: feasibility spike, not an installable integration.** The current test fixture uses disposable data and must not be installed on a live Pi.

## What the spike established

The test uses released Pi Roam 1.11.0, a native session, and two authenticated Chord clients. A worker facet appends a local-progress entry through Durable. It awaits the commit before returning, so the terminal's acknowledgment is the normal Chord method result. The second client observes the entry through Roam's native `AgentConversation.view`. There is no separate acknowledgment or transport protocol.

That commit does **not** make the conversation busy, even if a native task owned by the conversation is parked waiting for the local tool to finish. A second client's follow-up starts its own Roam model run. See [blockers and review notes](BLOCKERS.md) for the reproduction on exe.dev and the upstream API question.

## Next implementation decision

Find or agree on a supported Roam/Durable extension point for a run executed by the local CLI. It must reserve the same conversation used by normal Roam sends, publish progress to the native view, and let queued inputs proceed when the run finishes or is recovered. The server must reject writes from a stale run. Keep Chord for authenticated calls and their results and Durable for transcript and queue state; do not introduce a parallel acknowledgment protocol, queue, or draft transcript store.

Once that boundary is available, wire the CLI extension to `pi --no-session`. Verify a local-only fixture through a local tool, watch the progress in Roam, queue a browser prompt, then continue with the Roam worker's tools. Test disconnect and retry without rerunning a local tool or falling back to a local session file.

## Run the probe

Requires Node 26.15.1 or later. Uses a fake model provider; no live Roam deployment or provider credentials are needed.

```sh
npm ci --ignore-scripts
npm run check
npm test
```
