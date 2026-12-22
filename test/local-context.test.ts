import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { formatLocalContext, inspectLocalContext, localContextStore, shortDirectoryLabels } from "../cli/local-context.ts";

it("uses just enough path to distinguish directories", () => {
	const paths = ["/first/team/project", "/second/team/project", "/temp/project", "/project", "/first/unique", "/first/unique", "/"];
	assert.deepEqual([...shortDirectoryLabels(paths).values()], [
		"…/first/team/project", "…/second/team/project", "…/temp/project", "/project", "unique", "/",
	]);
});

it("uses the checkout root even from a subdirectory and distinguishes detached HEAD and non-Git directories", async (t) => {
	const home = await mkdtemp(join(tmpdir(), "remote-context-git-"));
	t.after(() => rm(home, { recursive: true, force: true }));
	const checkout = join(home, "my checkout");
	const subdirectory = join(checkout, "nested");
	await mkdir(subdirectory, { recursive: true });
	const git = (...args: string[]) => execFileSync("git", args, { cwd: checkout, stdio: "pipe" });
	git("init", "-b", "main");
	git("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "initial");
	const directory = await realpath(checkout);
	assert.deepEqual(await inspectLocalContext(subdirectory), { directory, branch: "main" });
	git("switch", "--detach");
	const detached = await inspectLocalContext(subdirectory);
	assert.deepEqual(detached, { directory, detached: true });
	assert.match(formatLocalContext(detached), /my checkout \[detached HEAD\]$/);
	assert.deepEqual(await inspectLocalContext(home), { directory: await realpath(home) });
});

it("keeps private hints separate by destination and session and ignores corrupt hints", async (t) => {
	const state = await mkdtemp(join(tmpdir(), "remote-context-store-"));
	t.after(() => rm(state, { recursive: true, force: true }));
	const a = localContextStore("alice@roam", state);
	const alias = localContextStore("roam-alias", state);
	const info = { directory: join(state, "project"), branch: "main" };
	assert.equal(await a.read("one"), undefined);
	await a.write("one", info);
	assert.equal(await alias.read("one"), undefined);
	assert.equal(await a.read("two"), undefined);
	const directory = join(state, "pi-remote-session", "sessions");
	const [name] = await readdir(directory);
	assert.ok(name);
	const file = join(directory, name);
	assert.equal((await stat(directory)).mode & 0o077, 0);
	assert.equal((await stat(file)).mode & 0o077, 0);
	await writeFile(file, "bad data");
	assert.equal(await a.read("one"), undefined);
	const updated = { ...info, branch: "new" };
	await Promise.all([a.write("one", updated), a.write("two", info), alias.write("one", info)]);
	assert.deepEqual(await a.read("one"), updated);
	assert.deepEqual(await a.read("two"), info);
	assert.deepEqual(await alias.read("one"), info);
	assert.equal((await readdir(directory)).length, 3);
});
