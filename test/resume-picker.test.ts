// Exercise stock Pi's session picker, including cancellation and duplicate titles in separate places.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import type { JsonAgentSessionEvent, RpcExtensionUIRequest, RpcResponse } from "@earendil-works/pi-coding-agent";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, Place, TEST_PLACES, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";

it("lists native sessions across places and opens only the selected session", async (t) => {
	const home = await mkdtemp(`${tmpdir()}/remote-picker-`);
	t.after(() => rm(home, { recursive: true, force: true }));
	const file = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
	const server = await testServer({ plugins: [TEST_PLACES, file("../roam/"), file("./public-base/")] }, context);
	t.after(() => server.close(context));
	const principal = await owner(server, context);
	const by = { kind: "person", person: principal.person } as const;
	const store = await thingsStore(server.host, context);
	const host = `127.0.0.1:${server.port}`;
	const cli = spawn(process.execPath, [file("../node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
		"--mode", "rpc", "--no-session", "-ne", "-e", file("../cli/extension.ts"), "-e", file("./local-provider.ts"),
		"--provider", "local-probe", "--model", "faux-1",
	], { cwd: home, env: {
		...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: home,
		PI_REMOTE_URL: `http://${host}`, PI_REMOTE_HOST: host, PI_REMOTE_TOKEN: server.token(principal),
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
	const select = async (id: string, match?: RegExp) => {
		send({ id, type: "prompt", message: "/roam-resume" });
		const notices: string[] = [];
		let offered: string[] | undefined;
		while (true) {
			const event = await read();
			if (event.type === "extension_ui_request") {
				if (event.method === "notify") notices.push(event.message);
				if (event.method === "select") {
					assert.equal(event.title, "Resume a Roam session");
					offered = event.options;
					const value = match && offered.find((label) => match.test(label));
					if (match !== undefined) assert.ok(value, `No match in ${offered.join(", ")}`);
					send({ type: "extension_ui_response", id: event.id, ...(value === undefined ? { cancelled: true } : { value }) });
				}
			}
			if (event.type === "response" && event.id === id) {
				assert.equal(event.success, true);
				return { notices, offered };
			}
		}
	};
	try {
		assert.deepEqual(await select("empty"), { offered: undefined, notices: ["No Roam sessions found."] });
		const make = async (name: string) => {
			const workspace = await store.makeWorkspace({ workspace: store.pi, kind: Place.name, name, input: {}, by }, context);
			return store.makeWorkspace({ workspace, kind: SessionWorkspace.name, name: "Planning", input: {}, by }, context);
		};
		const first = await make("First place");
		const second = await make("Second place");
		const cancelled = await select("cancel");
		assert.deepEqual(cancelled.notices, []);
		assert.equal(cancelled.offered?.length, 2);
		assert.ok(cancelled.offered?.some((label) => label.includes("First place")));
		assert.ok(cancelled.offered?.some((label) => label.includes("Second place")));
		await select("choose", /Second place/);
		send({ id: "link", type: "prompt", message: "/roam" });
		const notices: string[] = [];
		while (true) {
			const event = await read();
			if (event.type === "extension_ui_request" && event.method === "notify") notices.push(event.message);
			if (event.type === "response" && event.id === "link") break;
		}
		assert.ok(notices.some((message) => message.endsWith(`/at/w/${second}`)), notices.join("\n"));
		assert.ok(notices.every((message) => !message.endsWith(`/at/w/${first}`)));
	} finally {
		cli.stdin.end();
		await closed;
	}
});
