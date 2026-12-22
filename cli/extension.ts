// Keep stock Pi's agent and tools local; use Roam for interactive session persistence.
import { basename } from "node:path";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { EntryId } from "@earendil-works/pi-roam/v1/worker";
import { hyperlink, replaceControlCharacters } from "@earendil-works/pi-tui";
import { connect } from "./chord.ts";
import { inspectLocalContext, type LocalContext, localContextStore } from "./local-context.ts";
import { confirmLocalDirectory, type Connection, pickSession, restoreHistory, sessionTarget, stageResume, takeResume } from "./resume.ts";
import { toLocalEntry } from "./transcript.ts";
import type { LocalEntry } from "../roam/contract.ts";

export default function remoteSession(pi: ExtensionAPI) {
	const { PI_REMOTE_URL: url, PI_REMOTE_SOCKET: socketPath, PI_REMOTE_HOST: host, PI_REMOTE_TOKEN: token, PI_REMOTE_PROJECT: project = "", PI_REMOTE_NAME: name = "" } = process.env;
	// Never pass a Roam sign-in to the agent's local tool subprocesses.
	delete process.env.PI_REMOTE_TOKEN;
	const restored = takeResume();
	const options = url === undefined || host === undefined || token === undefined ? undefined : { url, host, token, socketPath: socketPath || undefined };
	const destination = process.env.PI_REMOTE_DESTINATION;
	const local = destination ? localContextStore(destination) : undefined;
	let localTurn: { context: LocalContext; promptSaved: boolean } | undefined;
	let remote = restored?.connection;
	let opening: Promise<Connection> | undefined;
	let resuming = false;
	let moving = false;
	let replacing = false;
	let written = 0;
	let failure: "unavailable" | "conflict" | "unconfirmed" | undefined;
	const watch = new AbortController();
	let syncing = false;
	let flush: Promise<void> = Promise.resolve();
	const ids = restored?.ids ?? new Map<string, EntryId>();

	pi.registerCommand("roam", {
		description: "Show the browser link to this Roam session",
		handler: async (_args, ctx) => showLink(ctx),
	});
	pi.registerCommand("roam-move", {
		description: "Move this Roam session to another project or to Global",
		handler: async (args, ctx) => {
			const target = args.trim().toLowerCase();
			if ((target !== "" && target !== "global") || !ctx.hasUI) {
				ctx.ui.notify("Use /roam-move or /roam-move global in an interactive session.", "warning");
				return;
			}
			const connection = remote;
			if (connection === undefined) {
				ctx.ui.notify("No Roam session attached. Create or resume one before moving it.", "warning");
				return;
			}
			if (moving || syncing || failure !== undefined || !ctx.isIdle()) {
				ctx.ui.notify("Use /roam-move while the Roam session is idle and connected.", "warning");
				return;
			}
			moving = true;
			const signal = watch.signal;
			try {
				const { name, parent, targets } = await connection.moveTargets(signal);
				if (signal.aborted || failure !== undefined) return;
				const choices = targets.map((row) => {
					const global = row.path.length === 1;
					const label = global ? "Global (no project)"
						: replaceControlCharacters(row.path.slice(1).map(({ name }) => name).join(" / ")).trim() || "Untitled project";
					return { workspace: row.workspace, global, label };
				}).sort((a, b) => Number(b.global) - Number(a.global) || a.label.localeCompare(b.label) || a.workspace.localeCompare(b.workspace));
				let destination;
				if (target === "global") {
					destination = choices.find((choice) => choice.global);
					if (destination === undefined) {
						ctx.ui.notify("There is no move to Global available from this session.", "info");
						return;
					}
				} else {
					if (choices.length === 0) {
						ctx.ui.notify("No other Roam projects or Global destination available.", "info");
						return;
					}
					const menu = new Map(choices.map((choice, index) => [`${index + 1}. ${choice.label}`, choice]));
					const selected = await ctx.ui.select("Move this Roam session to…", [...menu.keys()], { signal });
					destination = selected === undefined ? undefined : menu.get(selected);
				}
				if (destination === undefined || signal.aborted || failure !== undefined) return;
				const title = replaceControlCharacters(name).trim() || "Untitled session";
				if (!await ctx.ui.confirm("Move Roam session?",
					`Move ${title} to ${destination.label}? This may change who can access the session and which settings and tools it inherits.`, { signal })) return;
				if (signal.aborted || failure !== undefined) return;
				await connection.move(parent, destination.workspace, signal);
				if (!signal.aborted) ctx.ui.notify(`Moved Roam session to ${destination.label}.`, "info");
			} catch (error) {
				if (!signal.aborted) ctx.ui.notify(`Could not move Roam session: ${String(error)}`, "warning");
			} finally {
				moving = false;
			}
		},
	});
	pi.registerCommand("roam-resume", {
		description: "Browse Roam sessions or open one by ID or link",
		handler: async (args, ctx) => {
			if (options === undefined || remote !== undefined || opening !== undefined || resuming || failure !== undefined || !ctx.isIdle()) {
				ctx.ui.notify("Run /roam-resume in a fresh pi-remote-session window before sending a prompt.", "warning");
				return;
			}
			resuming = true;
			let connection: Connection | undefined;
			let claimed = false;
			try {
				const session = args.trim() === "" ? await pickSession(options, watch.signal, ctx, local) : sessionTarget(args);
				if (session === undefined || watch.signal.aborted) return;
				if (!await confirmLocalDirectory(session, watch.signal, ctx, local) || watch.signal.aborted) return;
				connection = await connect(options, { kind: "resume", session });
				const history = await connection.history();
				if (watch.signal.aborted) return;
				await connection.resume(history.last);
				claimed = true;
				if (watch.signal.aborted) return;
				const resumed = { connection, ids: new Map<string, EntryId>() };
				stageResume(resumed);
				replacing = true;
				const result = await ctx.newSession({ setup: async (manager) => restoreHistory(manager, history.messages, resumed.ids) });
				if (!result.cancelled) connection = undefined;
			} catch (error) {
				if (!watch.signal.aborted) ctx.ui.notify(`Could not resume Roam session: ${String(error)}`, "warning");
			} finally {
				replacing = false;
				takeResume();
				try {
					if (connection !== undefined) {
						try {
							if (claimed) await connection.finish();
						} finally {
							await connection.close();
						}
					}
				} finally {
					resuming = false;
				}
			}
		},
	});
	pi.on("session_start", (event, ctx) => {
		if ((options === undefined && restored === undefined) || ctx.sessionManager.getSessionFile() !== undefined || event.reason === "reload") {
			failure = "unavailable";
			const message = "Launch with pi-remote-session. Reload and local persistence are not supported in remote mode.";
			ctx.ui.notify(message, "error");
			process.stderr.write(`pi-remote-session: ${message}\n`);
			ctx.shutdown();
			return;
		}
		if (restored === undefined) ctx.ui.setStatus("remote-session", "First prompt opens a Roam session · local tools");
		else {
			written = ctx.sessionManager.getBranch().length;
			startWatching(restored.connection, ctx);
		}
	});
	pi.on("input", async (event, ctx) => {
		if (failure !== undefined) {
			ctx.ui.notify("Further local turns are blocked. No local transcript was written.", "error");
			return { action: "handled" };
		}
		if (syncing || opening !== undefined || resuming || moving) {
			ctx.ui.notify("Wait for Roam to finish the current request.", "warning");
			return { action: "handled" };
		}
		if (event.images?.length) {
			ctx.ui.notify("Remote session pilot does not upload images.", "warning");
			return { action: "handled" };
		}
		if (remote !== undefined) {
			if (restored !== undefined) {
				syncing = true;
				try {
					await remote.check();
				} catch (error) {
					ctx.ui.notify(`Cannot continue in Roam: ${String(error)}`, "warning");
					return { action: "handled" };
				} finally {
					syncing = false;
				}
				if (failure !== undefined || watch.signal.aborted) return { action: "handled" };
			}
			return { action: "continue" };
		}

		if (options === undefined) return { action: "handled" };
		ctx.ui.setStatus("remote-session", "Opening Roam session…");
		const timestamp = new Date().toISOString().slice(0, 16).replace("T", " ");
		opening = connect(options, { kind: "new", project, name: name || `${basename(ctx.cwd) || ctx.cwd} · ${timestamp}` });
		try {
			remote = await opening;
			if (watch.signal.aborted) return { action: "handled" };
			startWatching(remote, ctx);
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
	pi.on("session_before_switch", (event) => {
		if (!replacing || event.reason !== "new") return { cancel: true };
		replacing = false;
	});
	pi.on("session_before_fork", () => ({ cancel: true }));
	pi.on("session_before_tree", () => ({ cancel: true }));
	pi.on("before_agent_start", async (_event, ctx) => {
		if (local !== undefined && remote !== undefined && failure === undefined) {
			localTurn = { context: await inspectLocalContext(ctx.cwd), promptSaved: false };
		}
		if (failure !== undefined) ctx.abort();
	});
	pi.on("tool_call", () => {
		if (failure !== undefined) return { block: true, reason: "Local turn stopped: it can no longer save to Roam." };
	});
	pi.on("turn_end", (_event, ctx) => save(ctx));
	pi.on("agent_settled", async (_event, ctx) => {
		await save(ctx);
		const turn = localTurn;
		localTurn = undefined;
		if (failure === undefined && turn?.promptSaved && remote !== undefined) await local?.write(remote.session, turn.context);
	});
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

	function startWatching(connection: Connection, ctx: ExtensionContext) {
		ctx.ui.setStatus("remote-session", "Roam session ready · local tools");
		ctx.ui.notify("Wait until you quit Pi before prompting in Roam.", "warning");
		if (ctx.hasUI) void showLink(ctx);
		void connection.waitForRoamRun(watch.signal).then(
			() => { if (!watch.signal.aborted) stopForConflict(ctx, "roam-running"); },
			(error: unknown) => {
				if (watch.signal.aborted || failure !== undefined) return;
				failure = "unconfirmed";
				ctx.abort();
				ctx.ui.setStatus("remote-session", "Roam watch lost");
				ctx.ui.notify(`Lost the Roam conversation watch: ${String(error)}`, "error");
			},
		);
	}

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
						if (localTurn !== undefined && batch.entries.some(({ entry }) => entry.kind === "user")) localTurn.promptSaved = true;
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
