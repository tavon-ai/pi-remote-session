# pi-remote-session

Run stock `pi` in your terminal, with your local model configuration, tools, and working directory. The opt-in launcher stores the transcript in a native Pi Roam session instead of a local JSONL file. Plain `pi` is unchanged.

## Try the pilot on exe.dev

Use Node 26.15.1 or later and have `pi` and `ssh` on `PATH`. Your SSH key must already work for `mdl-pi.exe.xyz` without a password prompt. The pilot worker is installed on that Pi Roam server.

```sh
git clone git@github.com:tavon-ai/pi-remote-session.git
cd pi-remote-session
npm ci --ignore-scripts
npm link --ignore-scripts
cd /path/to/your/project
pi-remote-session --name "Local CLI test"
```

Without `npm link`, run `/path/to/pi-remote-session/bin/pi-remote-session.js` from your project directory. Wait for **Roam session ready** before prompting. On [mdl-pi.exe.xyz](https://mdl-pi.exe.xyz), look for the named session in the session list while signed in as the Pi owner. The launcher creates a private session at the Pi root by default; `--project <workspace-id>` places it below a specific project. Turns are written as they finish, not token by token. **Saved on Roam** means the Durable commit returned successfully.

**Wait until you quit the terminal Pi before sending a prompt from Roam.** The pilot does not reserve Roam's run queue. After quit, continue in the same Roam session; select a Roam model if the session has no default. Roam uses its own working directory and tools. It does not get your local checkout or rerun historical tools.

The launcher uses SSH forwarding to the server's loopback listener and redeems a one-time owner sign-in. It does not change the private HTTPS proxy or use browser credentials. Use the launcher only with SSH access to your own Pi. `--help` lists the launch options.

## Pilot limits

- Each launch creates a new native Roam session. Continuing from the CLI, switching sessions, reloading the extension, and importing images are not supported.
- If a save cannot be confirmed, the CLI stops accepting prompts. It does not retry blindly or write a local transcript. Check the last entries visible in Roam before continuing; a lost response does not imply a failed commit.
- Simultaneous CLI and browser turns are not supported. The worker refuses an import after Roam has advanced the conversation, but that cannot prevent a browser prompt from starting while local tools are still running. See [blockers and review notes](BLOCKERS.md) for what full multiplayer needs.

## Develop and verify

The installable worker facet is in `roam/`; do not install the disposable `test/fixture/` plugin. The offline tests run stock Pi against an isolated Roam server, with fake model providers and no real provider credentials.

```sh
npm ci --ignore-scripts
npm run check
npm test
```
