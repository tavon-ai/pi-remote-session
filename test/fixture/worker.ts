// The test facet commits external progress and can keep a native conversation-owned task parked.
import { bool, defineFacet, invalid, until } from "@earendil-works/pi-roam/v1";
import { conversationId, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { admitBySessionAccess, defineExtension, defineSignal, defineTask, LiveDoc } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { LocalParked, LocalProgress, Progress } from "./contract.ts";

const Finish = defineSignal({ name: "tavon.remote-session-probe.finish", version: 1, schema: bool() });

const LocalWork = defineTask<null, { phase: "park" } | { phase: "done" }, null>({
	name: "tavon.remote-session-probe.local-work",
	version: 1,
	initial: () => ({ phase: "park" }),
	phases: {
		park: (_task, runtime, ctx) => runtime.commit(async (tx) => {
			await tx.appendEntry(LocalParked, runtime.conversationId, { data: null });
			return { status: "sleeping", checkpoint: { phase: "done" }, signals: [Finish.key("finished")] };
		}, ctx),
		done: (_task, runtime, ctx) => runtime.commit(
			() => ({ status: "terminal", outcome: { status: "completed", result: null } }),
			ctx,
		),
	},
	abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

export default defineFacet((host, facet) => {
	facet.contribute(HarnessPlugins, [defineExtension({ name: LocalWork.definition.name, tasks: [LocalWork] })]);
	host.serve(Progress, ({ conversation }, _principal, _admitted, self) => {
		const open = self.registry(SessionHarness);
		const needHarness = async (ctx: Parameters<typeof until>[2]) => {
			const harness = await until(open, (value) => value !== undefined, ctx);
			if (harness === undefined) throw invalid("args", "No session harness");
			return harness;
		};
		const needTarget = async (ctx: Parameters<typeof until>[2]) => {
			const harness = await needHarness(ctx);
			const target = await harness.durable.conversation(conversationId(conversation), ctx);
			if (target === undefined) throw invalid("args", "No such conversation");
			return { harness, target };
		};
		return {
			publish: async ({ text }, ctx) => {
				const { target } = await needTarget(ctx);
				await target.commit((tx) => tx.appendEntry(LocalProgress, target.id, { data: { text } }), ctx);
				return null;
			},
			writePrompt: async ({ text }, ctx) => {
				if (ctx.principal?.kind !== "person") throw invalid("args", "A prompt needs a person");
				const { harness, target } = await needTarget(ctx);
				await harness.ready(ctx);
				const author = { kind: "person", person: ctx.principal.person, name: ctx.principal.name } as const;
				const draft = inputDraft(author, text, []);
				const submission = await target.submit({
					type: "write",
					entry: { ...draft.entry, model: [{ role: "user", content: draft.content, timestamp: Date.now() }] },
				}, ctx);
				const result = await submission.status(ctx);
				const busy = await target.commit(async (tx) => (await tx.doc(LiveDoc, target.id)).run !== undefined, ctx);
				return { done: result.status === "done", busy };
			},
			park: async (_args, ctx) => {
				const { harness, target } = await needTarget(ctx);
				await harness.ready(ctx);
				const task = await target.commit((tx) => tx.createTask(LocalWork, null, { ownership: { kind: "conversation" } }), ctx);
				harness.durable.resume();
				return task;
			},
			finish: async ({ task }, ctx) => {
				const harness = await needHarness(ctx);
				const result = await harness.durable.signal(task, Finish, "finished", true, ctx);
				return result === "delivered" ? result : "not_delivered";
			},
		};
	}, { admit: admitBySessionAccess(Progress) });
});
