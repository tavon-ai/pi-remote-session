// Connect like Roam's Node client: an authenticated Chord link with ordinary remote method results.
import { createConnection } from "node:net";
import { createHost, webSocketLink } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { checkValue, type Ctx, PI_WORKSPACE, type PiRoamPrincipal, PublicBase, sessionOf, until, withTicks, Workspace, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ConversationView } from "@earendil-works/pi-roam/v1/worker";
import { AgentConversation, ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import WebSocket from "ws";
import { type LocalEntry, RemoteSession } from "../roam/contract.ts";

export type Options = { url: string; socketPath?: string; host: string; token: string; project: string; name: string };

export async function connect(options: Options) {
	const url = new URL("/chord", options.url);
	url.protocol = "ws:";
	const socketPath = options.socketPath;
	const socket = new WebSocket(url, {
		headers: { host: options.host, authorization: `Bearer ${options.token}` },
		handshakeTimeout: 10_000,
		createConnection: socketPath === undefined ? undefined : () => createConnection({ path: socketPath }),
	});
	const host = createHost<PiRoamPrincipal>({ onError: (error) => console.error(`Roam link: ${String(error)}`) });
	const ctx = deadline();
	try {
		host.connect(webSocketLink(socket), { principal: { kind: "server" } }, BACKGROUND_CONTEXT);
		await host.load([], ctx);
		const workspace = projectOf(options.project);
		const session = await host.root(async (context) => {
			const place = withTicks(await context.get(Workspace, { workspace }), "make");
			if (place === undefined) throw new Error("You cannot create Roam sessions in this workspace");
			const made = await place.makeWorkspace({ kind: SessionWorkspace.name, name: options.name, input: { shared: false } }, context);
			return sessionOf(made.workspace);
		}, ctx);
		const requireWriter = async (context: Ctx<PiRoamPrincipal>) => {
			const writer = withTicks(await context.get(RemoteSession, { session, conversation: ROOT_MAIN }), "configure");
			if (writer === undefined) throw new Error("You cannot write this Roam session");
			return writer;
		};
		await host.root(async (context) => (await requireWriter(context)).begin(context), deadline());
		return {
			session,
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
			close: () => { socket.close(); return host.close(BACKGROUND_CONTEXT); },
		};
	} catch (error) {
		socket.close();
		await host.close(BACKGROUND_CONTEXT);
		throw error;
	}
}

function projectOf(project: string): WorkspaceId {
	if (project === "") return PI_WORKSPACE;
	if (checkValue(WorkspaceId, project) !== undefined) throw new Error("Invalid Roam workspace ID");
	// WorkspaceId's wire schema validated the string.
	return project as WorkspaceId;
}

function deadline() {
	return withAbortSignal(AbortSignal.timeout(30_000), BACKGROUND_CONTEXT);
}
