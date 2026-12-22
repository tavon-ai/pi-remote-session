// Keep stock Pi's agent and tools local; use Roam for interactive session persistence.
import { basename } from "node:path";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { EntryId } from "@earendil-works/pi-roam/v1/worker";
import { hyperlink } from "@earendil-works/pi-tui";
import { connect } from "./chord.ts";
import { toLocalEntry } from "./transcript.ts";
import type { LocalEntry } from "../roam/contract.ts";

export default function remoteSession(pi: ExtensionAPI) {
	const { PI_REMOTE_URL: url, PI_REMOTE_SOCKET: socketPath, PI_REMOTE_HOST: host, PI_REMOTE_TOKEN: token, PI_REMOTE_PROJECT: project = "", PI_REMOTE_NAME: name = "" } = process.env;
	// Never pass a Roam sign-in to the agent's local tool subprocesses.
	delete process.env.PI_REMOTE_TOKEN;
	let remote: Awaited<ReturnType<typeof connect>> | undefined;
	let opening: Promise<Awaited<ReturnType<typeof connect>>> | undefined;
	let written = 0;
	let failure: "unavailable" | "conflict" | "unconfirmed" | undefined;
	const watch = new AbortController();
	let syncing = false;
	let flush: Promise<void> = Promise.resolve();
	const ids = new Map<string, EntryId>();

	pi.registerCommand("roam", {
		description: "Show the browser link to this Roam session",
		handler: async (_args, ctx) => showLink(ctx),
	});
	pi.on("session_start", (event, ctx) => {
		if (url === undefined || host === undefined || token === undefined || ctx.sessionManager.getSessionFile() !== undefined || event.reason === "reload") {
			failure = "unavailable";
			const message = "Launch with pi-remote-session. Reload and local persistence are not supported in remote mode.";
			ctx.ui.notify(message, "error");
			process.stderr.write(`pi-remote-session: ${message}\n`);
			ctx.shutdown();
			return;
		}
		ctx.ui.setStatus("remote-session", "First prompt opens a Roam session · local tools");
	});
	pi.on("input", async (event, ctx) => {
		if (failure !== undefined || url === undefined || host === undefined || token === undefined) {
			ctx.ui.notify("Further local turns are blocked. No local transcript was written.", "error");
			return { action: "handled" };
		}
		if (syncing || opening !== undefined) {
			ctx.ui.notify("Wait for Roam to finish the current request.", "warning");
			return { action: "handled" };
		}
		if (event.images?.length) {
			ctx.ui.notify("Remote session pilot does not upload images.", "warning");
			return { action: "handled" };
		}
		if (remote !== undefined) return { action: "continue" };

		ctx.ui.setStatus("remote-session", "Opening Roam session…");
		opening = connect({ url, socketPath: socketPath || undefined, host, token, project, name: name || `CLI · ${basename(ctx.cwd)} · ${new Date().toISOString().slice(0, 16)}` });
		try {
			remote = await opening;
			ctx.ui.setStatus("remote-session", "Roam session ready · local tools");
			if (watch.signal.aborted) return { action: "handled" };
			ctx.ui.notify("Wait until you quit Pi before prompting in Roam.", "warning");
			if (ctx.hasUI) void showLink(ctx);
			void remote.waitForRoamRun(watch.signal).then(
				() => { if (!watch.signal.aborted) stopForConflict(ctx, "roam-running"); },
				(error: unknown) => {
					if (watch.signal.aborted || failure !== undefined) return;
					failure = "unconfirmed";
					ctx.abort();
					ctx.ui.setStatus("remote-session", "Roam watch lost");
					ctx.ui.notify(`Lost the Roam conversation watch: ${String(error)}`, "error");
				},
			);
			return { action: "continue" };
		} catch (error) {
			failure = "unavailable";
			ctx.ui.setStatus("remote-session", "Roam session unavailable");
			ctx.ui.notify(`Remote session unavailable: ${String(error)}`, "error");
			process.stderr.write(`pi-remote-session: ${String(error)}\n`);
			return { action: "handled" };
		} finally {
			opening = undefined;
		}
	});
	pi.on("session_before_switch", () => ({ cancel: true }));
	pi.on("session_before_fork", () => ({ cancel: true }));
	pi.on("session_before_tree", () => ({ cancel: true }));
	pi.on("before_agent_start", (_event, ctx) => {
		if (failure !== undefined) ctx.abort();
	});
	pi.on("tool_call", () => {
		if (failure !== undefined) return { block: true, reason: "Local turn stopped: it can no longer save to Roam." };
	});
	pi.on("turn_end", (_event, ctx) => save(ctx));
	pi.on("agent_settled", (_event, ctx) => save(ctx));
	pi.on("session_compact", (_event, ctx) => save(ctx));
	pi.on("session_shutdown", async (_event, ctx) => {
		watch.abort();
		await opening?.catch(() => undefined);
		await save(ctx);
		try {
			await remote?.finish();
		} catch (error) {
			process.stderr.write(`pi-remote-session: could not close the remote writer: ${String(error)}\n`);
		} finally {
			await remote?.close();
		}
		if (failure === "unconfirmed") process.stderr.write("pi-remote-session: some entries may be unsaved; no local transcript was written.\n");
	});

	async function showLink(ctx: ExtensionContext) {
		if (remote === undefined) {
			ctx.ui.notify("No Roam session attached. Send a prompt to create one.", "info");
			return;
		}
		try {
			const url = await remote.browserUrl(watch.signal);
			if (watch.signal.aborted) return;
			if (url === null) ctx.ui.notify("No browser link: Roam has no public address configured.", "warning");
			else ctx.ui.notify(`View in Roam:\n${ctx.mode === "tui" ? hyperlink(url, url) : url}`, "info");
		} catch {
			if (!watch.signal.aborted) ctx.ui.notify("Could not look up the Roam link. Try /roam again.", "warning");
		}
	}

	function stopForConflict(ctx: ExtensionContext, reason: "roam-running" | "transcript-advanced") {
		if (failure !== undefined) return;
		failure = "conflict";
		ctx.abort();
		const cause = reason === "roam-running" ? "Roam started a competing turn" : "Roam advanced the conversation";
		const message = `${cause}. Local execution stopped; unsaved entries will not be imported and local tools may already have changed files.`;
		ctx.ui.setStatus("remote-session", "Local turn stopped · Roam won");
		ctx.ui.notify(message, "error");
		process.stderr.write(`pi-remote-session: ${message}\n`);
	}

	function save(ctx: ExtensionContext): Promise<void> {
		const connection = remote;
		if (connection === undefined || failure !== undefined) return flush;
		flush = flush.then(async () => {
			if (failure !== undefined) return;
			const branch = ctx.sessionManager.getBranch();
			if (branch.length === written) return;
			syncing = true;
			try {
				while (written < branch.length) {
					const batch = nextBatch(branch, written, ids);
					if (batch.entries.length > 0) {
						const result = await connection.append(batch.entries.map(({ entry }) => entry));
						if (result.kind === "conflict") {
							stopForConflict(ctx, result.reason);
							return;
						}
						if (failure !== undefined) return;
						batch.entries.forEach(({ id }, index) => ids.set(id, result.ids[index]!));
					}
					written = batch.end;
				}
				ctx.ui.setStatus("remote-session", "Saved on Roam · local tools");
			} catch (error) {
				if (failure !== undefined) return;
				failure = "unconfirmed";
				ctx.abort();
				ctx.ui.setStatus("remote-session", "Roam save not confirmed");
				ctx.ui.notify(`Could not confirm Roam save: ${String(error)}`, "error");
			} finally {
				syncing = false;
			}
		});
		return flush;
	}
}

function nextBatch(branch: SessionEntry[], start: number, saved: ReadonlyMap<string, EntryId>) {
	const entries: { id: string; entry: LocalEntry }[] = [];
	let end = start;
	for (; end < branch.length && entries.length < 64; end++) {
		const source = branch[end]!;
		// A compaction references entries from the previous append, not from its own batch.
		if (source.type === "compaction" && entries.length > 0) break;
		const firstKept = source.type === "compaction" ? saved.get(source.firstKeptEntryId) : undefined;
		const entry = toLocalEntry(source, firstKept);
		if (entry !== undefined) entries.push({ id: source.id, entry });
	}
	return { entries, end };
}
