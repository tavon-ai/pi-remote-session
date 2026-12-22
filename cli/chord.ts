// Connect like Roam's Node client: an authenticated Chord link with ordinary remote method results.
import { createConnection } from "node:net";
import { createHost, webSocketLink } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { checkValue, type Ctx, Locate, NOT_ASKED, PI_WORKSPACE, type PiRoamPrincipal, PublicBase, RolePlaces, type SessionId, sessionOf, until, withTicks, Workspace, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { ContextView, ConversationView, EntryId } from "@earendil-works/pi-roam/v1/worker";
import { AgentConversation, ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import WebSocket from "ws";
import { type LocalEntry, RemoteSession } from "../roam/contract.ts";

export type Options = { url: string; socketPath?: string; host: string; token: string };
type Target = { kind: "new"; project: string; name: string } | { kind: "resume"; session: SessionId };

export async function listSessions(options: Options, signal: AbortSignal) {
	const ctx = withAbortSignal(AbortSignal.any([signal, AbortSignal.timeout(30_000)]), BACKGROUND_CONTEXT);
	const { host, close } = await openHost(options, ctx);
	try {
		return await host.root(async (context) => {
			// Use the same access-filtered list as Roam's Open search, without starting session workers.
			const { list } = await context.get(RolePlaces, {
				under: PI_WORKSPACE, kind: SessionWorkspace.name, containers: false, makes: "", activity: true,
			});
			return (await until(list, () => true, context)).rows;
		}, ctx);
	} finally {
		await close();
	}
}

export async function connect(options: Options, target: Target) {
	const ctx = deadline();
	const { host, close } = await openHost(options, ctx);
	try {
		const session = target.kind === "resume" ? target.session : await host.root(async (context) => {
			const place = withTicks(await context.get(Workspace, { workspace: projectOf(target.project) }), "make");
			if (place === undefined) throw new Error("You cannot create Roam sessions in this workspace");
			const made = await place.makeWorkspace({ kind: SessionWorkspace.name, name: target.name, input: {} }, context);
			return sessionOf(made.workspace);
		}, ctx);
		const requireWriter = async (context: Ctx<PiRoamPrincipal>) => {
			const writer = withTicks(await context.get(RemoteSession, { session, conversation: ROOT_MAIN }), "configure");
			if (writer === undefined) throw new Error("You cannot write this Roam session");
			return writer;
		};
		if (target.kind === "new") await host.root(async (context) => (await requireWriter(context)).begin(context), deadline());
		return {
			session,
			history: () => host.root(async (context) => {
				const history = await (await requireWriter(context)).history({}, context);
				// The pilot worker returns Durable's opaque model messages from its context view.
				return { ...history, messages: history.messages as { entry?: EntryId; message: Exclude<ContextView["messages"][number], { role: "system" }> }[] };
			}, deadline()),
			resume: (last: EntryId | undefined) => host.root(async (context) => (await requireWriter(context)).resume({ last }, context), deadline()),
			check: () => host.root(async (context) => (await requireWriter(context)).check(context), deadline()),
			moveTargets: (signal: AbortSignal) => host.root(async (context) => {
				const { located } = await context.get(Locate, { ...NOT_ASKED, workspace: session });
				const place = await until(located, () => true, context);
				const parent = place.kind === "ready" ? place.path.at(-2)?.workspace : undefined;
				if (parent === undefined || place.kind !== "ready" || place.placement !== "workspace" || place.row.kind !== SessionWorkspace.name) {
					throw new Error("Could not locate the Roam session");
				}
				const { list } = await context.get(RolePlaces, {
					under: PI_WORKSPACE, kind: "", containers: true, makes: "", activity: false,
				});
				const { rows } = await until(list, () => true, context);
				return { parent, name: place.row.name, targets: rows.filter((row) => row.workspace !== parent
					&& (row.kind === Project.name || row.path.length === 1)) };
			}, deadline(signal)),
			move: (parent: WorkspaceId, to: WorkspaceId, signal: AbortSignal) => host.root(async (context) => {
				const from = withTicks(await context.get(Workspace, { workspace: parent }), "move");
				if (from === undefined) throw new Error("You cannot move sessions from this workspace");
				// Use the original parent so a concurrent move cannot silently change what we confirmed.
				await from.moveWorkspace({ workspace: session, to }, context);
			}, deadline(signal)),
			browserUrl: (signal: AbortSignal) => host.root(async (context) => {
				const { base } = await context.get(PublicBase, {});
				const publicBase = await until(base, () => true, context);
				if (publicBase === null) return null;
				// Keep the Radius path prefix. Normalize the server-supplied URL before rendering terminal text.
				const url = new URL(`${publicBase}/at/w/${encodeURIComponent(session)}`);
				if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Roam did not return a web address");
				return url.href;
			}, withAbortSignal(AbortSignal.any([signal, AbortSignal.timeout(5_000)]), BACKGROUND_CONTEXT)),
			append: (entries: LocalEntry[]) => host.root(async (context) => (await requireWriter(context)).append({ entries }, context), deadline()),
			waitForRoamRun: (signal: AbortSignal) => host.root(async (context) => {
				const feed = withTicks(await context.get(AgentConversation, { session, conversation: ROOT_MAIN }), "read");
				if (feed === undefined) throw new Error("You cannot watch this Roam conversation");
				await until(feed.view, (raw) => {
					// The feed carries Durable's opaque conversation-view wire value.
					const view = raw as ConversationView | null;
					const live = view?.docs["pi.live"] as { run?: object } | undefined;
					return live?.run !== undefined;
				}, context);
			}, withAbortSignal(signal, BACKGROUND_CONTEXT)),
			finish: () => host.root(async (context) => (await requireWriter(context)).finish(context), deadline()),
			close,
		};
	} catch (error) {
		await close();
		throw error;
	}
}

async function openHost(options: Options, ctx: ReturnType<typeof deadline>) {
	const url = new URL("/chord", options.url);
	url.protocol = "ws:";
	const socketPath = options.socketPath;
	const socket = new WebSocket(url, {
		headers: { host: options.host, authorization: `Bearer ${options.token}` },
		handshakeTimeout: 10_000,
		createConnection: socketPath === undefined ? undefined : () => createConnection({ path: socketPath }),
	});
	const host = createHost<PiRoamPrincipal>({ onError: (error) => console.error(`Roam link: ${String(error)}`) });
	const close = () => { socket.close(); return host.close(BACKGROUND_CONTEXT); };
	try {
		host.connect(webSocketLink(socket), { principal: { kind: "server" } }, BACKGROUND_CONTEXT);
		await host.load([], ctx);
		return { host, close };
	} catch (error) {
		await close();
		throw error;
	}
}

function projectOf(project: string): WorkspaceId {
	if (project === "") return PI_WORKSPACE;
	if (checkValue(WorkspaceId, project) !== undefined) throw new Error("Invalid Roam workspace ID");
	// WorkspaceId's wire schema validated the string.
	return project as WorkspaceId;
}

function deadline(signal?: AbortSignal) {
	const timeout = AbortSignal.timeout(30_000);
	return withAbortSignal(signal === undefined ? timeout : AbortSignal.any([signal, timeout]), BACKGROUND_CONTEXT);
}
