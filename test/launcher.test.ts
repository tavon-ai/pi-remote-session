// Verify SSH destination selection without opening a network connection.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

it("requires an SSH destination and lets the flag override the environment", async (t) => {
	const path = await mkdtemp(join(tmpdir(), "remote-launcher-"));
	t.after(() => rm(path, { recursive: true, force: true }));
	const launcher = fileURLToPath(new URL("../bin/pi-remote-session.js", import.meta.url));
	// An empty search directory lets a valid destination reach the SSH spawn without running SSH.
	const run = (args: string[], destination?: string) => spawnSync(process.execPath, [launcher, ...args], {
		encoding: "utf8",
		env: { PATH: path, PI_REMOTE_SSH: destination },
		timeout: 5_000,
	});
	const missing = run([]);
	assert.equal(missing.status, 1);
	assert.match(missing.stderr, /Set an SSH destination with --ssh or PI_REMOTE_SSH/);
	assert.match(run([], "alice@roam.example.com").stderr, /spawnSync ssh ENOENT/);
	assert.match(run(["--ssh", "alice@roam.example.com"], "invalid host").stderr, /spawnSync ssh ENOENT/);
	assert.match(run(["--ssh", "invalid host"], "alice@roam.example.com").stderr, /Invalid SSH destination/);
	assert.equal(run(["--help"]).status, 0);
});
