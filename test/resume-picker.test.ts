// Exercise stock Pi's session picker, including cancellation and duplicate titles in separate places.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import type { JsonAgentSessionEvent, RpcExtensionUIRequest, RpcResponse } from "@earendil-works/pi-coding-agent";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, Place, TEST_PLACES, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import { connect, listSessions } from "../cli/chord.ts";
import { inspectLocalContext, localContextStore } from "../cli/local-context.ts";

it("resumes the selected native session and can move it between Roam workspaces", async (t) => {
	const home = await mkdtemp(`${tmpdir()}/remote-picker-`);
	t.after(() => rm(home, { recursive: true, force: true }));
	const file = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
	const checkout = join(home, "main-checkout", "project");
	const other = join(home, "other-checkout", "project");
	const git = (...args: string[]) => execFileSync("git", args, { stdio: "pipe" });
	git("init", "-b", "main", checkout);
	git("-C", checkout, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "initial");
	git("-C", checkout, "worktree", "add", "-b", "other", other);
	const state = join(home, "state");
	const destination = "test@roam.example.com";
	const local = localContextStore(destination, state);
	const server = await testServer({ plugins: [TEST_PLACES, file("../roam/"), file("./public-base/")] }, context);
	t.after(() => server.close(context));
	const principal = await owner(server, context);
	const by = { kind: "person", person: principal.person } as const;
	const store = await thingsStore(server.host, context);
	const host = `127.0.0.1:${server.port}`;
	const options = { url: `http://${host}`, host, token: server.token(principal) };
	const cli = spawn(process.execPath, [file("../node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
		"--mode", "rpc", "--no-session", "-ne", "-e", file("../cli/extension.ts"), "-e", file("./local-provider.ts"),
		"--provider", "local-probe", "--model", "faux-1",
	], { cwd: checkout, env: {
		...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: home, XDG_STATE_HOME: state,
		PI_REMOTE_URL: options.url, PI_REMOTE_HOST: host, PI_REMOTE_TOKEN: options.token, PI_REMOTE_DESTINATION: destination,
	}, stdio: ["pipe", "pipe", "inherit"] });
	const closed = once(cli, "close");
	const lines = createInterface({ input: cli.stdout })[Symbol.asyncIterator]();
	const read = async () => {
		const line = await lines.next();
		assert.ok(!line.done, "Pi exited before answering");
		// These JSON lines come from the stock Pi RPC protocol, not the SDK's filtered event stream.
		return JSON.parse(line.value) as RpcExtensionUIRequest | RpcResponse | JsonAgentSessionEvent;
	};
	const send = (message: object) => cli.stdin.write(`${JSON.stringify(message)}\n`);
	const select = async (id: string, match?: RegExp, target = "") => {
		send({ id, type: "prompt", message: `/roam-resume${target ? ` ${target}` : ""}` });
		const notices: string[] = [];
		const confirmations: string[] = [];
		let offered: string[] | undefined;
		while (true) {
			const event = await read();
			if (event.type === "extension_ui_request") {
				if (event.method === "notify") notices.push(event.message);
				if (event.method === "confirm") {
					confirmations.push(event.message);
					send({ type: "extension_ui_response", id: event.id, confirmed: false });
				}
				if (event.method === "select") {
					offered = event.options;
					const warned = offered.some((label) => /^\d+\. ⚠ /.test(label));
					assert.equal(event.title, warned ? "Resume a Roam session\n⚠ Last used in a different directory" : "Resume a Roam session");
					const value = match && offered.find((label) => match.test(label));
					if (match !== undefined) assert.ok(value, `No match in ${offered.join(", ")}`);
					send({ type: "extension_ui_response", id: event.id, ...(value === undefined ? { cancelled: true } : { value }) });
				}
			}
			if (event.type === "response" && event.id === id) {
				assert.equal(event.success, true);
				return { notices, offered, confirmations };
			}
		}
	};
	try {
		assert.deepEqual(await select("empty"), { offered: undefined, notices: ["No Roam sessions found."], confirmations: [] });
		const make = async (name: string) => {
			const workspace = await store.makeWorkspace({ workspace: store.pi, kind: Place.name, name, input: {}, by }, context);
			return store.makeWorkspace({ workspace, kind: SessionWorkspace.name, name: "Planning", input: {}, by }, context);
		};
		const first = await make("First place");
		const second = await make("Second place");
		await local.write(sessionOf(first), await inspectLocalContext(other));
		const cancelled = await select("cancel");
		assert.deepEqual(cancelled.notices, []);
		assert.equal(cancelled.offered?.length, 2);
		assert.ok(cancelled.offered?.some((label) => /^\d+\. ⚠ .*First place.*last used locally: …\/other-checkout\/project \[other\]/.test(label)));
		assert.ok(cancelled.offered?.some((label) => label.endsWith("Second place")));
		const mismatch = await select("mismatch", /First place/);
		assert.equal(mismatch.confirmations.length, 1);
		assert.ok(mismatch.confirmations[0]!.includes(`${await realpath(other)} [other]`));
		assert.ok(mismatch.confirmations[0]!.includes(`${await realpath(checkout)} [main]`));
		for (const target of [first, `https://example.test/at/w/${first}`]) {
			assert.deepEqual((await select("direct", undefined, target)).confirmations, mismatch.confirmations);
		}
		const writer = await connect(options, { kind: "resume", session: sessionOf(first) });
		try {
			assert.deepEqual((await writer.history()).messages, []);
		} finally {
			await writer.close();
		}
		await local.write(sessionOf(second), { directory: await realpath(checkout), branch: "old-branch" });
		const chosen = await select("choose", /Second place/);
		assert.deepEqual(chosen.confirmations, []);
		assert.ok(chosen.offered?.some((label) => label.includes("Second place · last used locally: …/main-checkout/project [old-branch]") && !/^\d+\. ⚠ /.test(label)));
		send({ id: "link", type: "prompt", message: "/roam" });
		const notices: string[] = [];
		while (true) {
			const event = await read();
			if (event.type === "extension_ui_request" && event.method === "notify") notices.push(event.message);
			if (event.type === "response" && event.id === "link") break;
		}
		assert.ok(notices.some((message) => message.endsWith(`/at/w/${second}`)), notices.join("\n"));
		assert.ok(notices.every((message) => !message.endsWith(`/at/w/${first}`)));

		const project = await store.makeWorkspace({ workspace: store.pi, kind: Project.name, name: "Roam project", input: { folder: await realpath(checkout) }, by }, context);
		const move = async (target: string, confirmed: boolean, args = "") => {
			send({ id: "move", type: "prompt", message: `/roam-move${args ? ` ${args}` : ""}` });
			const notices: string[] = [];
			let asked = false;
			while (true) {
				const event = await read();
				if (event.type === "extension_ui_request") {
					if (event.method === "select") {
						assert.equal(args, "", "a direct destination skips the picker");
						assert.equal(event.title, "Move this Roam session to…");
						const value = event.options.find((label) => label.endsWith(target));
						assert.ok(value, `No ${target} in ${event.options.join(", ")}`);
						send({ type: "extension_ui_response", id: event.id, value });
					}
					if (event.method === "confirm") {
						assert.ok(event.message.includes(`Move Planning to ${target}?`));
						asked = true;
						send({ type: "extension_ui_response", id: event.id, confirmed });
					}
					if (event.method === "notify") notices.push(event.message);
				}
				if (event.type === "response" && event.id === "move") {
					assert.equal(event.success, true);
					assert.ok(asked, notices.join("\n"));
					return notices;
				}
			}
		};
		const parentOf = async (session: string) => (await listSessions(options, AbortSignal.timeout(10_000)))
			.find((row) => row.workspace === session)?.path.at(-2)?.workspace;
		const original = await parentOf(second);
		assert.ok(original);
		assert.deepEqual(await move("Roam project", false), []);
		assert.equal(await parentOf(second), original);
		assert.deepEqual(await move("Roam project", true), ["Moved Roam session to Roam project."]);
		assert.equal(await parentOf(second), project);
		assert.deepEqual(await move("Global (no project)", false), []);
		assert.equal(await parentOf(second), project);
		assert.deepEqual(await move("Global (no project)", true, "global"), ["Moved Roam session to Global (no project)."]);
		assert.equal(await parentOf(second), store.pi);
		assert.notEqual(await parentOf(first), store.pi, "the unselected session did not move");
	} finally {
		cli.stdin.end();
		await closed;
	}
});
