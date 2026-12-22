// Append native entries without starting Roam generation or replaying historical tools.
import { AssistantEntry, CompactionEntry, defineFacet, forbidden, invalid, type PiRoamPrincipal, ToolResultEntry, until } from "@earendil-works/pi-roam/v1";
import { conversationId, inputDraft, type InputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { admitBySessionAccess, defineDoc, type EntryId, InboxDoc, type JsonObject, LiveDoc, type Tx } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { type LocalEntry, RemoteSession } from "./contract.ts";
import { remoteSessionPlugin } from "./plugin.ts";

// Authorization for transcript imports only. This does not claim Durable's native run queue.
const ImportOwner = defineDoc<{ owner?: string; finished?: true; last?: EntryId }>({
	kind: remoteSessionPlugin.id("import-owner"), version: 1, scope: "conversation",
	history: "latest", fork: "initial", initial: () => ({}), checkpointWhen: () => true,
});

export default defineFacet((host) => {
	host.serve(RemoteSession, ({ conversation }, _principal, _admitted, self) => {
		const open = self.registry(SessionHarness);
		const needTarget = async (ctx: Parameters<typeof until>[2]) => {
			const harness = await until(open, (value) => value !== undefined, ctx);
			const target = await harness?.durable.conversation(conversationId(conversation), ctx);
			if (target === undefined) throw invalid("args", "No such conversation");
			return target;
		};
		return {
			begin: async (ctx) => {
				const person = needPerson(ctx.principal);
				const target = await needTarget(ctx);
				await target.commit(async (tx) => {
					const importState = await tx.doc(ImportOwner, target.id);
					if (importState.owner !== undefined || await tx.latestEntryId(target.id) !== undefined
						|| (await tx.doc(LiveDoc, target.id)).run !== undefined) {
						throw forbidden("A remote import requires a new, empty conversation");
					}
					importState.owner = person.person;
				}, ctx);
				return null;
			},
			history: async (_args, ctx) => {
				needPerson(ctx.principal);
				const target = await needTarget(ctx);
				const last = await target.commit((tx) => resumableTail(tx, target.id), ctx);
				if (last === undefined) return { messages: [] };
				const { head, entries, contributions, messages } = await target.context(ctx, { at: last });
				// Compaction summaries stand before the retained range in Pi, even when Roam stored the marker later.
				const source = new Map(contributions.flatMap((group, index) => {
					const entry = entries[index]!;
					return group.map((message) => [message, entry === head ? (head.head ?? head.id) : entry.id] as const);
				}));
				return {
					last,
					// Use the local system prompt. Durable may synthesize a missing tool result with no source entry.
					messages: messages.flatMap((message) => message.role === "system" ? [] : [{ entry: source.get(message), message }]),
				};
			},
			resume: async ({ last }, ctx) => {
				const person = needPerson(ctx.principal);
				const target = await needTarget(ctx);
				await target.commit(async (tx) => {
					if (await resumableTail(tx, target.id) !== last) throw forbidden("Roam history changed while loading; try again");
					const state = await tx.doc(ImportOwner, target.id);
					state.owner = person.person;
					if (last === undefined) delete state.last;
					else state.last = last;
					delete state.finished;
				}, ctx);
				return null;
			},
			check: async (ctx) => {
				const person = needPerson(ctx.principal);
				const target = await needTarget(ctx);
				await target.commit(async (tx) => {
					const state = await needImport(tx, target.id, person.person);
					if ((await tx.doc(LiveDoc, target.id)).run !== undefined || (await tx.doc(InboxDoc, target.id)).items.length > 0) {
						throw forbidden("Roam has a running or queued turn");
					}
					if (await tx.latestEntryId(target.id) !== state.last) throw forbidden("Roam advanced the conversation");
				}, ctx);
				return null;
			},
			append: async ({ entries }, ctx) => {
				const person = needPerson(ctx.principal);
				const author = { kind: "person", person: person.person, name: person.name } as const;
				const target = await needTarget(ctx);
				return target.commit(async (tx) => {
					const state = await needImport(tx, target.id, person.person);
					if ((await tx.doc(LiveDoc, target.id)).run !== undefined) return { kind: "conflict", reason: "roam-running" } as const;
					if (await tx.latestEntryId(target.id) !== state.last) return { kind: "conflict", reason: "transcript-advanced" } as const;
					const ids: EntryId[] = [];
					for (const entry of entries) ids.push(await append(tx, target.id, entry, author));
					state.last = ids.at(-1);
					return { kind: "saved", ids } as const;
				}, ctx);
			},
			finish: async (ctx) => {
				const person = needPerson(ctx.principal);
				const target = await needTarget(ctx);
				await target.commit(async (tx) => { (await needImport(tx, target.id, person.person)).finished = true; }, ctx);
				return null;
			},
		};
	}, { admit: admitBySessionAccess(RemoteSession) });
});

function needPerson(principal: PiRoamPrincipal | undefined) {
	if (principal?.kind !== "person") throw forbidden("Remote session writes require a person");
	return principal;
}

async function resumableTail(tx: Tx, id: ReturnType<typeof conversationId>) {
	const state = await tx.doc(ImportOwner, id);
	if (state.owner !== undefined && state.finished !== true) throw forbidden("Another CLI import is still open");
	if ((await tx.doc(LiveDoc, id)).run !== undefined || (await tx.doc(InboxDoc, id)).items.length > 0) {
		throw forbidden("Roam has a running or queued turn");
	}
	return tx.latestEntryId(id);
}

async function needImport(tx: Tx, id: ReturnType<typeof conversationId>, person: string) {
	const state = await tx.doc(ImportOwner, id);
	if (state.owner !== person || state.finished === true) throw forbidden("No open remote import for this person");
	return state;
}

async function append(tx: Tx, id: ReturnType<typeof conversationId>, entry: LocalEntry, author: InputAuthor): Promise<EntryId> {
	switch (entry.kind) {
		case "user": {
			const draft = inputDraft(author, entry.text, []);
			return (await tx.appendEntry(id, { ...draft.entry, model: [{ role: "user", content: draft.content, timestamp: entry.at }] })).id;
		}
		case "assistant":
			return (await tx.appendEntry(AssistantEntry, id, { model: [{
				role: "assistant",
				content: entry.content.map((part) => part.type === "toolCall" ? { type: "toolCall", id: part.id, name: part.name, arguments: readArgs(part.args) } : part),
				api: entry.api,
				provider: entry.provider,
				model: entry.model,
				stopReason: entry.stopReason,
				errorMessage: entry.errorMessage,
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				timestamp: entry.at,
			}] })).id;
		case "toolResult":
			return (await tx.appendEntry(ToolResultEntry, id, { data: { diagnostics: [] }, model: [{
				role: "toolResult", toolCallId: entry.id, toolName: entry.name, isError: entry.isError,
				content: [{ type: "text", text: entry.text }], timestamp: entry.at,
			}] })).id;
		case "compaction":
			return (await tx.appendEntry(CompactionEntry, id, { head: entry.firstKept, data: { reason: "manual" }, model: [{
				role: "user", content: [{ type: "text", text: `Summary of earlier local work:\n${entry.summary}` }], timestamp: entry.at,
			}] })).id;
	}
}

function readArgs(raw: string): JsonObject {
	const args: unknown = JSON.parse(raw);
	if (args === null || typeof args !== "object" || Array.isArray(args)) throw invalid("args", "Tool arguments must be a JSON object");
	// JSON.parse produces only JSON values; the check above narrows the root to an object.
	return args as JsonObject;
}
