// Exercise /roam and its automatic notice through stock Pi's RPC UI against a real Roam server.
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { type JsonAgentSessionEvent, RpcClient, type RpcExtensionUIRequest } from "@earendil-works/pi-coding-agent";
import { BACKGROUND_CONTEXT as context, Locate, NOT_ASKED, PI_WORKSPACE, until, Workspace } from "@earendil-works/pi-roam/v1";
import { owner, testServer, within } from "@earendil-works/pi-roam/v1/testing";

const file = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const noPublicAddress = "No browser link: Roam has no public address configured.";
const linkPrefix = "View in Roam:\n";

for (const setup of ["public base", "no public address"] as const) {
	it(`/roam reports the native session's link with ${setup}`, async (t) => {
		const home = await mkdtemp(join(tmpdir(), "remote-session-link-"));
		t.after(() => rm(home, { recursive: true, force: true }));
		const profile = join(home, "profile");
		await mkdir(profile);
		await writeFile(join(home, "local-only.txt"), "Read locally");
		const plugins = [file("../roam/")];
		if (setup === "public base") plugins.push(file("./public-base/"));
		const server = await testServer({ plugins }, context);
		t.after(() => server.close(context));
		const principal = await owner(server, context);
		const host = `127.0.0.1:${server.port}`;
		const title = setup === "public base" ? "Session link probe" : "";
		const prefix = `${basename(home)} · `;
		const matchesTitle = (name: string) => title ? name === title
			: name.startsWith(prefix) && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(name.slice(prefix.length));
		const cli = new RpcClient({
			cliPath: file("../node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
			args: ["--no-session", "-ne", "-e", file("../cli/extension.ts"), "-e", file("./local-provider.ts")],
			provider: "local-probe", model: "faux-1", cwd: home,
			env: {
				PI_OFFLINE: "1", PI_CODING_AGENT_DIR: profile,
				PI_REMOTE_URL: `http://${host}`, PI_REMOTE_HOST: host, PI_REMOTE_TOKEN: server.token(principal), PI_REMOTE_NAME: title,
			},
		});
		const events = new EventEmitter();
		const notices: string[] = [];
		cli.onEvent((event: JsonAgentSessionEvent | RpcExtensionUIRequest) => {
			if (event.type !== "extension_ui_request" || event.method !== "notify") return;
			notices.push(event.message);
			if (event.message.startsWith(linkPrefix) || event.message === noPublicAddress) events.emit("link");
		});
		await cli.start();
		try {
			assert.equal(await cli.prompt("/roam"), "handled");
			assert.deepEqual(notices, ["No Roam session attached. Send a prompt to create one."]);

			await Promise.all([
				once(events, "link", { signal: AbortSignal.timeout(30_000) }),
				cli.promptAndWait("Read local-only.txt"),
			]);
			assert.equal(await cli.getLastAssistantText(), "Local Pi answered");
			const reader = await server.client(principal, context);
			const session = await reader.root(async (ctx) => {
				const root = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
				const list = await until(root.children, ({ rows }) => rows.some(({ name }) => matchesTitle(name)), within("CLI-created session", ctx));
				const workspace = list.rows.find(({ name }) => matchesTitle(name))!.workspace;
				const target = await ctx.get(Locate, { ...NOT_ASKED, workspace });
				const located = await until(target.located, (answer) => answer.kind === "ready", within("addressable session", ctx));
				assert.equal(located.kind, "ready");
				assert.ok(matchesTitle(located.row.name), located.row.name);
				return workspace;
			}, context);
			const expected = setup === "public base" ? `${linkPrefix}https://relay.example.test/pi/device/at/w/${session}` : noPublicAddress;
			assert.deepEqual(notices.filter((message) => message.startsWith(linkPrefix) || message === noPublicAddress), [expected]);
			assert.equal(await cli.prompt("/roam"), "handled");
			assert.equal(notices.at(-1), expected);
			assert.equal(notices.filter((message) => message === expected).length, 2);
		} finally {
			await cli.stop();
		}
	});
}
