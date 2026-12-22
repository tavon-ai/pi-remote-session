// Stock Pi runs a local read tool; its only transcript is the native Roam session.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BACKGROUND_CONTEXT as context, PI_WORKSPACE, sessionOf, until, withAbortSignal, withTicks, Workspace } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, ROOT_MAIN, SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, TEST_MODEL_PROVIDER, testModelProvider, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/worker";

it("runs the local tool in stock Pi and commits the result to a native Roam session", async (t) => {
	const home = await mkdtemp(join(tmpdir(), "remote-pilot-"));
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
	const provider = await testModelProvider(server, { workspace: store.pi, by: principal, script: ["Continued in Roam"] }, context);
	const host = `127.0.0.1:${server.port}`;
	const title = "CLI remote persistence probe";
	const cli = file("../node_modules/@earendil-works/pi-coding-agent/dist/cli.js");
	const runCli = (name: string, ...prompts: string[]) => {
		const running = promisify(execFile)(process.execPath, [
			cli, "--no-session", "-ne", "-e", file("../cli/extension.ts"), "-e", file("./local-provider.ts"),
			"--provider", "local-probe", "--model", "faux-1", "-p", ...prompts,
		], { cwd, timeout: 60_000, env: {
			...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: profile,
			PI_REMOTE_URL: `http://${host}`, PI_REMOTE_HOST: host, PI_REMOTE_TOKEN: server.token(principal), PI_REMOTE_NAME: name,
		} });
		running.child.stdin!.end();
		return running;
	};
	const idleTitle = "Unprompted CLI must not create this session";
	const idle = await runCli(idleTitle);
	assert.equal(idle.stdout, "");
	assert.equal(idle.stderr, "");
	const output = await runCli(title, "Read local-only.txt");
	assert.equal(output.stderr, "");
	assert.match(output.stdout, /Local Pi answered/);
	assert.ok(!(await readdir(profile, { recursive: true })).some((path) => path.endsWith(".jsonl")));
	const client = await server.client(principal, context);
	await client.root(async (ctx) => {
		const root = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
		const children = await until(root.children, (list) => list.rows.some(({ name }) => name === title), within("CLI-created session", ctx));
		assert.ok(!children.rows.some(({ name }) => name === idleTitle));
		const workspace = children.rows.find(({ name }) => name === title)!.workspace;
		const created = await ctx.get(Workspace, { workspace });
		const info = await until(created.info, ({ present }) => present, within("CLI session visibility", ctx));
		assert.ok(info.present);
		assert.equal(info.private, false);
		const session = sessionOf(workspace);
		const feed = withTicks(await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN }), "read", "send");
		assert.ok(feed);
		const page = await feed.entries({ limit: 30, order: "ascending" }, ctx);
		// The feed exposes Durable entries as opaque wire values.
		const entries = page.items as EntryRecord[];
		assert.ok(entries.some((entry) => entry.model?.[0]?.role === "toolResult" && entry.model[0].content.some(
			(part) => part.type === "text" && part.text.includes("Read locally, not by Roam"),
		)), JSON.stringify(entries));

		const agent = (await store.placesIn(session, ctx)).find(({ kind }) => kind === AgentKind.name);
		assert.ok(agent);
		const settings = withTicks(await ctx.get(AgentKind.contract, { workspace: session, thing: ids.thing(agent.thing, AgentKind) }), "configure");
		assert.ok(settings);
		await settings.setModel({ model: { provider, model: ids.model("faux-1"), thinking: "off" } }, ctx);
		await feed.submit({ parts: ["Continue in Roam"], requestId: "roam-1", whenBusy: "followUp" }, ctx);
		await until(feed.view, (raw) => {
			const view = raw as ConversationView | null;
			return view?.entries.some((entry) => entry.model?.[0]?.role === "assistant"
				&& entry.model[0].content.some((part) => part.type === "text" && part.text === "Continued in Roam")) ?? false;
		}, within("native Roam continuation", ctx));
	}, withAbortSignal(AbortSignal.timeout(10_000), context));

	const defaults = await server.host.get(OneThing, { kind: SessionDefaultsKind.name }, context);
	const defaultsId = await until(defaults.thing, (id) => id !== "", within("Roam session defaults", context));
	await client.root(async (ctx) => {
		const edit = withTicks(await ctx.get(SessionDefaultsKind.contract, {
			workspace: PI_WORKSPACE, thing: ids.thing(defaultsId, SessionDefaultsKind),
		}), "edit");
		assert.ok(edit);
		await edit.setFields({ shared: false }, ctx);
	}, context);
	const privateTitle = "CLI session with Private default";
	await runCli(privateTitle, "Read local-only.txt");
	await client.root(async (ctx) => {
		const root = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
		const children = await until(root.children, (list) => list.rows.some(({ name }) => name === privateTitle), within("CLI-created Private session", ctx));
		const workspace = children.rows.find(({ name }) => name === privateTitle)!.workspace;
		const created = await ctx.get(Workspace, { workspace });
		const info = await until(created.info, ({ present }) => present, within("CLI session visibility", ctx));
		assert.ok(info.present);
		assert.equal(info.private, true);
	}, context);
});
