// Load Roam's active model history into a new in-memory Pi session without running it.
import type { ExtensionCommandContext, SessionManager } from "@earendil-works/pi-coding-agent";
import { type SessionId, sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { EntryId } from "@earendil-works/pi-roam/v1/worker";
import { replaceControlCharacters } from "@earendil-works/pi-tui";
import { type connect, listSessions, type Options } from "./chord.ts";
import { formatLocalContext, inspectLocalContext, type LocalContextStore, shortDirectoryLabels } from "./local-context.ts";

export type Connection = Awaited<ReturnType<typeof connect>>;
type ResumeHandoff = { connection: Connection; ids: Map<string, EntryId> };

// Stock Pi reloads extension factories on session replacement. Transfer ownership once, in process, never through env.
const handoffKey = Symbol.for("tavon.pi-remote-session.resume");
const handoff: typeof globalThis & { [handoffKey]?: ResumeHandoff } = globalThis;

export function stageResume(value: ResumeHandoff) {
	handoff[handoffKey] = value;
}

export function takeResume() {
	const value = handoff[handoffKey];
	delete handoff[handoffKey];
	return value;
}

export async function pickSession(options: Options, signal: AbortSignal, ctx: ExtensionCommandContext, local?: LocalContextStore) {
	if (!ctx.hasUI) {
		ctx.ui.notify("Use /roam-resume <session-id-or-url> without an interactive UI.", "warning");
		return;
	}
	const rows = await listSessions(options, signal);
	if (rows.length === 0) {
		ctx.ui.notify("No Roam sessions found.", "info");
		return;
	}
	const sessions = await Promise.all([...rows]
		.sort((a, b) => (b.activity?.touchedAt ?? 0) - (a.activity?.touchedAt ?? 0) || a.name.localeCompare(b.name) || a.workspace.localeCompare(b.workspace))
		.map(async (row) => {
			const session = sessionOf(row.workspace);
			return { row, session, hint: await local?.read(session) };
		}));
	const directories = sessions.flatMap(({ hint }) => hint === undefined ? [] : [hint.directory]);
	const current = directories.length > 0 ? await inspectLocalContext(ctx.cwd) : undefined;
	const hasMismatch = current !== undefined && directories.some((directory) => directory !== current.directory);
	if (current !== undefined) directories.push(current.directory);
	const labels = shortDirectoryLabels(directories);
	const choices = new Map<string, SessionId>(sessions.map(({ row, session, hint }, index) => {
		const title = replaceControlCharacters(row.name).trim() || "Untitled session";
		const place = replaceControlCharacters(row.path.slice(0, -1).map(({ name }) => name).filter(Boolean).join(" / "));
		const lastUsed = hint === undefined ? "" : ` · last used locally: ${formatLocalContext(hint, labels.get(hint.directory))}`;
		const mismatch = hint !== undefined && hint.directory !== current?.directory;
		return [`${index + 1}. ${mismatch ? "⚠ " : ""}${title}${place ? ` — ${place}` : ""}${lastUsed}`, session] as const;
	}));
	const header = hasMismatch ? "Resume a Roam session\n⚠ Last used in a different directory" : "Resume a Roam session";
	const selected = await ctx.ui.select(header, [...choices.keys()], { signal });
	return selected === undefined ? undefined : choices.get(selected);
}

export async function confirmLocalDirectory(session: SessionId, signal: AbortSignal, ctx: ExtensionCommandContext, local?: LocalContextStore) {
	if (!ctx.hasUI) return true;
	const previous = await local?.read(session);
	if (previous === undefined) return true;
	const current = await inspectLocalContext(ctx.cwd);
	if (current.directory === previous.directory) return true;
	return ctx.ui.confirm("Resume in a different local directory?",
		`Last used locally: ${formatLocalContext(previous)}\nCurrent terminal: ${formatLocalContext(current)}\nTools will run from the current terminal's directory.`, { signal });
}

export function sessionTarget(raw: string) {
	const value = raw.trim();
	const url = URL.canParse(value) ? new URL(value) : undefined;
	const id = url && (url.protocol === "https:" || url.protocol === "http:")
		? /\/at\/w\/([^/]+)\/?$/.exec(url.pathname)?.[1]
		: value;
	if (id === undefined || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) {
		throw new Error("Use /roam-resume <session-id-or-url> with a Roam session link or workspace ID");
	}
	// Native session routes carry UUID workspace IDs. The writer checks it exists on the connected Roam server.
	return sessionOf(id as WorkspaceId);
}

export function restoreHistory(
	manager: SessionManager,
	messages: Awaited<ReturnType<Connection["history"]>>["messages"],
	ids: Map<string, EntryId>,
) {
	for (const { entry, message } of messages) {
		const id = manager.appendMessage(message);
		if (entry !== undefined) ids.set(id, entry);
	}
}
