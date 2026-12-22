// Keep stock Pi's agent and tools local; use Roam for interactive session persistence.
import { basename } from "node:path";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { EntryId } from "@earendil-works/pi-roam/v1/worker";
import { connect } from "./chord.ts";
import { toLocalEntry } from "./transcript.ts";
import type { LocalEntry } from "../roam/contract.ts";

export default function remoteSession(pi: ExtensionAPI) {
	const { PI_REMOTE_URL: url, PI_REMOTE_HOST: host, PI_REMOTE_TOKEN: token, PI_REMOTE_PROJECT: project = "", PI_REMOTE_NAME: name = "" } = process.env;
	// Never pass a Roam sign-in to the agent's local tool subprocesses.
	delete process.env.PI_REMOTE_TOKEN;
	let remote: Awaited<ReturnType<typeof connect>> | undefined;
	let written = 0;
	let failed = false;
	let syncing = false;
	let flush: Promise<void> = Promise.resolve();
	const ids = new Map<string, EntryId>();

	pi.on("session_start", async (_event, ctx) => {
		try {
			if (url === undefined || host === undefined || token === undefined || ctx.sessionManager.getSessionFile() !== undefined) {
				throw new Error("Launch with pi-remote-session. Reload and local persistence are not supported in remote mode.");
			}
			remote = await connect({ url, host, token, project, name: name || `CLI · ${basename(ctx.cwd)} · ${new Date().toISOString().slice(0, 16)}` });
			ctx.ui.setStatus("remote-session", "Roam session ready · local tools");
			ctx.ui.notify(`Roam session ${remote.session}. Wait until you quit Pi before prompting there.`, "info");
		} catch (error) {
			failed = true;
			ctx.ui.notify(`Remote session unavailable: ${String(error)}`, "error");
			process.stderr.write(`pi-remote-session: ${String(error)}\n`);
			ctx.shutdown();
		}
	});
	pi.on("input", (event, ctx) => {
		if (remote === undefined || failed || syncing) {
			ctx.ui.notify(failed ? "Remote save not confirmed. No local transcript was written." : "Wait for Roam to finish saving.", "error");
			return { action: "handled" };
		}
		if (event.images?.length) {
			ctx.ui.notify("Remote session pilot does not upload images.", "warning");
			return { action: "handled" };
		}
		return { action: "continue" };
	});
	pi.on("session_before_switch", () => ({ cancel: true }));
	pi.on("session_before_fork", () => ({ cancel: true }));
	pi.on("session_before_tree", () => ({ cancel: true }));
	pi.on("turn_end", (_event, ctx) => save(ctx));
	pi.on("agent_settled", (_event, ctx) => save(ctx));
	pi.on("session_compact", (_event, ctx) => save(ctx));
	pi.on("session_shutdown", async (_event, ctx) => {
		await save(ctx);
		try {
			await remote?.finish();
		} catch (error) {
			process.stderr.write(`pi-remote-session: could not close the remote writer: ${String(error)}\n`);
		} finally {
			await remote?.close();
		}
		if (failed) process.stderr.write("pi-remote-session: some entries may be unsaved; no local transcript was written.\n");
	});

	function save(ctx: ExtensionContext): Promise<void> {
		const connection = remote;
		if (connection === undefined || failed) return flush;
		flush = flush.then(async () => {
			if (failed) return;
			const branch = ctx.sessionManager.getBranch();
			if (branch.length === written) return;
			syncing = true;
			try {
				while (written < branch.length) {
					const batch = nextBatch(branch, written, ids);
					if (batch.entries.length > 0) {
						const saved = await connection.append(batch.entries.map(({ entry }) => entry));
						batch.entries.forEach(({ id }, index) => ids.set(id, saved[index]!));
					}
					written = batch.end;
				}
				ctx.ui.setStatus("remote-session", "Saved on Roam · local tools");
			} catch (error) {
				failed = true;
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
