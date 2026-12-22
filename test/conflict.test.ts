// An overlapping browser turn stops the stock Pi agent without importing its unsaved transcript.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BACKGROUND_CONTEXT as context, PI_WORKSPACE, sessionOf, until, withAbortSignal, withTicks, Workspace } from "@earendil-works/pi-roam/v1";
import { AgentConversation, AgentKind, ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, TEST_MODEL_PROVIDER, testModelProvider, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { connect } from "../cli/chord.ts";

it("stops the local agent on a browser turn and does not import the losing transcript", async (t) => {
	const home = await mkdtemp(join(tmpdir(), "remote-conflict-"));
	t.after(() => rm(home, { recursive: true, force: true }));
	const cwd = join(home, "workspace");
	const profile = join(home, "profile");
	await mkdir(cwd);
	await mkdir(profile);
	await writeFile(join(cwd, "local-only.txt"), "Read locally, not by Roam");
	const file = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
	const server = await testServer({ plugins: [TEST_MODEL_PROVIDER, file("../roam/")] }, context);
	t.after(() => server.close(context));
	const principal = await owner(server, context);
	const store = await thingsStore(server.host, context);
	const provider = await testModelProvider(server, { workspace: store.pi, by: principal, script: ["Roam won"] }, context);
	const addr = `127.0.0.1:${server.port}`;
	const token = server.token(principal);
	const title = "Overlapping turns";
	const running = promisify(execFile)(process.execPath, [
		file("../node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
		"--no-session", "-ne", "-e", file("../cli/extension.ts"), "-e", file("./local-provider.ts"),
		"--provider", "local-probe", "--model", "faux-1", "-p", "Read local-only.txt", "Try a later CLI turn",
	], { cwd, timeout: 15_000, env: {
		...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: profile, PI_REMOTE_TEST_HOLD: "1",
		PI_REMOTE_URL: `http://${addr}`, PI_REMOTE_HOST: addr, PI_REMOTE_TOKEN: token, PI_REMOTE_NAME: title,
	} });
	const stopped = assert.rejects(running, {
		code: 1,
		stdout: "",
		stderr: /Roam started a competing turn[\s\S]*observed agent abort/,
	});
	void stopped.catch(() => {});
	const lines = createInterface({ input: running.child.stderr! });
	running.child.stdin!.end();
	let reachedTool = false;
	for await (const line of lines) {
		if (line === "local-probe: tool result waiting for abort") {
			reachedTool = true;
			break;
		}
	}
	assert.ok(reachedTool, "stock Pi must reach its local tool before the browser sends");

	const browser = await server.client(principal, context);
	const submit = async (session: ReturnType<typeof sessionOf>) => browser.root(async (ctx) => {
		const agent = (await store.placesIn(session, ctx)).find(({ kind }) => kind === AgentKind.name);
		assert.ok(agent);
		const settings = withTicks(await ctx.get(AgentKind.contract, { workspace: session, thing: ids.thing(agent.thing, AgentKind) }), "configure");
		assert.ok(settings);
		await settings.setModel({ model: { provider, model: ids.model("faux-1"), thinking: "off" } }, ctx);
		const feed = withTicks(await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN }), "read", "send");
		assert.ok(feed);
		await feed.submit({ parts: ["From Roam"], requestId: "browser-1", whenBusy: "followUp" }, ctx);
		await until(feed.view, (raw) => {
			const view = raw as ConversationView | null;
			return view?.entries.some((entry) => entry.model?.[0]?.role === "assistant"
				&& entry.model[0].content.some((part) => part.type === "text" && part.text === "Roam won")) === true
				&& (view.docs["pi.live"] as { run?: object } | undefined)?.run === undefined;
		}, within("browser turn finished", ctx));
	}, withAbortSignal(AbortSignal.timeout(10_000), context));
	const session = await browser.root(async (ctx) => {
		const root = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
		const children = await until(root.children, (list) => list.rows.some(({ name }) => name === title), within("CLI-created session", ctx));
		return sessionOf(children.rows.find(({ name }) => name === title)!.workspace);
	}, withAbortSignal(AbortSignal.timeout(10_000), context));
	await submit(session);
	await stopped;
	await browser.root(async (ctx) => {
		const feed = withTicks(await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN }), "read");
		assert.ok(feed);
		const page = await feed.entries({ limit: 30, order: "ascending" }, ctx);
		// The feed carries opaque Durable entries, including Roam's own system messages.
		const messages = (page.items as EntryRecord[]).flatMap((entry) => entry.model ?? []);
		assert.deepEqual(messages.filter(({ role }) => role !== "system").map(({ role }) => role), ["user", "assistant"]);
	}, withAbortSignal(AbortSignal.timeout(10_000), context));
	assert.ok(!(await readdir(profile, { recursive: true })).some((path) => path.endsWith(".jsonl")));

	// Exercise the commit fence without a watcher: even after the browser is idle, a delayed writer loses.
	const stale = await connect({ url: `http://${addr}`, host: addr, token }, { kind: "new", project: "", name: "Delayed save" });
	try {
		await submit(stale.session);
		assert.deepEqual(await stale.append([{ kind: "user", at: Date.now(), text: "Uncommitted local prompt" }]), {
			kind: "conflict", reason: "transcript-advanced",
		});
		await stale.finish();
	} finally {
		await stale.close();
	}
});
