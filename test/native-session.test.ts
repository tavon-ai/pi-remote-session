// External progress and a native parked task do not reserve the native run queue.
import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, sessionOf, until, withTicks } from "@earendil-works/pi-roam/v1";
import { AgentConversation, ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView } from "@earendil-works/pi-roam/v1/worker";
import { LocalParked, LocalProgress, Progress } from "./fixture/contract.ts";

it("a passive first prompt and a conversation-owned task do not hold browser sends", async (t) => {
	const fixture = fileURLToPath(new URL("./fixture/", import.meta.url));
	const server = await testServer({ plugins: [TEST_MODEL_PROVIDER, fixture] }, context);
	t.after(() => server.close(context));
	const maker = await owner(server, context);
	const store = await thingsStore(server.host, context);
	const provider = await testModelProvider(
		server,
		{ workspace: store.pi, by: maker, script: ["Roam ran the browser prompt"] },
		context,
	);
	const session = sessionOf(await store.makeWorkspace({
		kind: SessionWorkspace.name,
		workspace: store.pi,
		name: "Remote session probe",
		input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
		by: { kind: "person", person: maker.person },
	}, context));
	const participant = await person(server, { name: "Browser participant", in: [session], role: "participant" }, context);
	const terminal = await server.client(maker, context);
	const browser = await server.client(participant, context);
	const params = { session, conversation: ROOT_MAIN };

	const task = await terminal.root(async (ctx) => {
		const progress = withTicks(await ctx.get(Progress, params), "send");
		assert.ok(progress);
		assert.deepEqual(await progress.writePrompt({ text: "Run the first prompt on my CLI" }, ctx), { done: true, busy: false });
		await progress.publish({ text: "Local tool still running" }, ctx);
		return progress.park({}, ctx);
	}, context);
	// The simulated local tool waits for a signal. A queue reservation would hold the next send.
	await browser.root(async (ctx) => {
		const feed = withTicks(await ctx.get(AgentConversation, params), "read", "send");
		assert.ok(feed);
		await until(feed.view, (raw) => {
			// The Roam feed exposes Durable's view as an opaque wire value at this boundary.
			const view = raw as ConversationView | null;
			if (view === null) return false;
			const hasPrompt = view.entries.some((entry) => {
				const message = entry.model?.[0];
				if (message?.role !== "user") return false;
				return typeof message.content === "string" ? message.content === "Run the first prompt on my CLI"
					: message.content.some((part) => part.type === "text" && part.text === "Run the first prompt on my CLI");
			});
			return hasPrompt && view.entries.some((entry) => LocalProgress.is(entry)) && view.entries.some((entry) => LocalParked.is(entry));
		}, within("passive prompt, progress and parked task", ctx));
		await feed.submit({ parts: ["From the browser"], requestId: "browser-1", whenBusy: "followUp" }, ctx);
		await until(feed.view, (raw) => {
			const view = raw as ConversationView | null;
			return view?.entries.some((entry) => entry.kind === "pi.assistant" && entry.model?.[0]?.role === "assistant"
				&& entry.model[0].content.some((part) => part.type === "text" && part.text === "Roam ran the browser prompt")) ?? false;
		}, within("Roam answered without waiting for local completion", ctx));
	}, context);
	await terminal.root(async (ctx) => {
		const progress = withTicks(await ctx.get(Progress, params), "send");
		assert.ok(progress);
		assert.equal(await progress.finish({ task }, ctx), "delivered", "the local task was still waiting");
	}, context);
});
