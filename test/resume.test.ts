// Resume the same native Roam conversation in stock Pi, with no tool replay or local transcript.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { type JsonAgentSessionEvent, RpcClient, type RpcExtensionUIRequest } from "@earendil-works/pi-coding-agent";
import { BACKGROUND_CONTEXT as context, PI_WORKSPACE, sessionOf, until, withTicks, Workspace } from "@earendil-works/pi-roam/v1";
import { AgentConversation, AgentKind, ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, TEST_MODEL_PROVIDER, testModelProvider, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { connect } from "../cli/chord.ts";
import { localContextStore } from "../cli/local-context.ts";

it("resumes after a browser turn and appends only the new local turn", async (t) => {
	const home = await mkdtemp(join(tmpdir(), "remote-resume-"));
	t.after(() => rm(home, { recursive: true, force: true }));
	const profile = join(home, "profile");
	await mkdir(profile);
	await writeFile(join(home, "local-only.txt"), "Read in the first CLI");
	const file = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
	const server = await testServer({ plugins: [TEST_MODEL_PROVIDER, file("../roam/")] }, context);
	t.after(() => server.close(context));
	const principal = await owner(server, context);
	const store = await thingsStore(server.host, context);
	const provider = await testModelProvider(server, { workspace: store.pi, by: principal, script: ["Continued in browser"] }, context);
	const host = `127.0.0.1:${server.port}`;
	const options = { url: `http://${host}`, host, token: server.token(principal) };
	const title = "Native resume";
	const destination = "test@roam.example.com";
	const state = join(home, "state");
	const local = localContextStore(destination, state);
	const launch = () => new RpcClient({
		cliPath: file("../node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
		args: ["--no-session", "-ne", "-e", file("../cli/extension.ts"), "-e", file("./local-provider.ts")],
		provider: "local-probe", model: "faux-1", cwd: home,
		env: { PI_OFFLINE: "1", PI_CODING_AGENT_DIR: profile, PI_REMOTE_URL: options.url, PI_REMOTE_HOST: host, PI_REMOTE_TOKEN: options.token, PI_REMOTE_NAME: title, PI_REMOTE_DESTINATION: destination, XDG_STATE_HOME: state },
	});
	const browser = await server.client(principal, context);
	const first = launch();
	await first.start();
	let session: ReturnType<typeof sessionOf>;
	try {
		await first.promptAndWait("First local turn");
		session = await browser.root(async (ctx) => {
			const root = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
			const children = await until(root.children, ({ rows }) => rows.some(({ name }) => name === title), within("CLI-created session", ctx));
			return sessionOf(children.rows.find(({ name }) => name === title)!.workspace);
		}, context);
		const secondWriter = await connect(options, { kind: "resume", session });
		try {
			await assert.rejects(secondWriter.history(), /Another CLI import is still open/);
		} finally {
			await secondWriter.close();
		}
	} finally {
		await first.stop();
	}

	assert.deepEqual(await local.read(session), { directory: await realpath(home), branch: undefined });
	const stale = await connect(options, { kind: "resume", session });
	try {
		const history = await stale.history();
		await browser.root(async (ctx) => {
			const agent = (await store.placesIn(session, ctx)).find(({ kind }) => kind === AgentKind.name);
			assert.ok(agent);
			const settings = withTicks(await ctx.get(AgentKind.contract, { workspace: session, thing: ids.thing(agent.thing, AgentKind) }), "configure");
			assert.ok(settings);
			await settings.setModel({ model: { provider, model: ids.model("faux-1"), thinking: "off" } }, ctx);
			const feed = withTicks(await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN }), "read", "send");
			assert.ok(feed);
			await feed.submit({ parts: ["Browser turn"], requestId: "browser-1", whenBusy: "followUp" }, ctx);
			await until(feed.view, (raw) => {
				// Roam exposes the conversation view as an opaque Durable wire value.
				const view = raw as ConversationView | null;
				return view?.entries.some((entry) => entry.model?.[0]?.role === "assistant"
					&& entry.model[0].content.some((part) => part.type === "text" && part.text === "Continued in browser")) === true
					&& (view.docs["pi.live"] as { run?: object } | undefined)?.run === undefined;
			}, within("browser turn finished", ctx));
		}, context);
		await assert.rejects(stale.resume(history.last), /Roam history changed while loading/);
	} finally {
		await stale.close();
	}

	await writeFile(join(home, "local-only.txt"), "Read in the resumed CLI");
	// Simulate a state directory that became unwritable without disturbing the Roam transcript.
	await rm(join(state, "pi-remote-session"), { recursive: true });
	await writeFile(join(state, "pi-remote-session"), "not a directory");
	const resumed = launch();
	const notices: string[] = [];
	const tools: string[] = [];
	resumed.onEvent((event: JsonAgentSessionEvent | RpcExtensionUIRequest) => {
		if (event.type === "extension_ui_request" && event.method === "notify") notices.push(event.message);
		if (event.type === "tool_execution_start") tools.push(event.toolName);
	});
	await resumed.start();
	try {
		assert.equal(await resumed.prompt(`/roam-resume https://relay.example.test/pi/device/at/w/${session}`), "handled");
		const history = await resumed.getMessages();
		assert.deepEqual(history.map(({ role }) => role), ["user", "assistant", "toolResult", "assistant", "user", "assistant"], notices.join("\n"));
		assert.equal(await resumed.getLastAssistantText(), "Continued in browser");
		assert.match(JSON.stringify(history[2]), /Read in the first CLI/);
		assert.deepEqual(tools, []);
		await resumed.promptAndWait("Resumed local turn");
		assert.equal(await resumed.getLastAssistantText(), "Local Pi answered");
		assert.deepEqual(tools, ["read"]);
	} finally {
		await resumed.stop();
	}
	await browser.root(async (ctx) => {
		const feed = withTicks(await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN }), "read");
		assert.ok(feed);
		const page = await feed.entries({ limit: 50, order: "ascending" }, ctx);
		const messages = (page.items as EntryRecord[]).flatMap((entry) => entry.model ?? []);
		assert.equal(messages.filter(({ role }) => role === "user").length, 3);
		const results = messages.filter(({ role }) => role === "toolResult");
		assert.equal(results.length, 2);
		assert.match(JSON.stringify(results[1]), /Read in the resumed CLI/);
		const root = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
		const children = await until(root.children, () => true, within("native session list", ctx));
		assert.deepEqual(children.rows.filter(({ name }) => name === title).map(({ workspace }) => workspace), [session]);
	}, context);
	const next = await connect(options, { kind: "resume", session });
	try {
		assert.equal((await next.history()).messages.filter(({ message }) => message.role === "user").length, 3);
	} finally {
		await next.close();
	}
	assert.ok(!(await readdir(profile, { recursive: true })).some((path) => path.endsWith(".jsonl")));
});
