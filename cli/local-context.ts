// Best-effort picker hints. Neither the directory nor the branch is sent to Roam.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { replaceControlCharacters } from "@earendil-works/pi-tui";

export type LocalContext = { directory: string; branch?: string; detached?: true };
const exec = promisify(execFile);

export async function inspectLocalContext(cwd: string): Promise<LocalContext> {
	const git = async (...args: string[]) => {
		try {
			const { stdout } = await exec("git", args, { cwd, encoding: "utf8", timeout: 1500 });
			return stdout.replace(/\r?\n$/, "");
		} catch {
			return undefined;
		}
	};
	const root = await git("rev-parse", "--show-toplevel");
	const inGit = root !== undefined && isAbsolute(root);
	const directory = inGit ? root : cwd;
	const canonical = await realpath(directory).catch(() => directory);
	if (!inGit) return { directory: canonical };
	const branch = await git("branch", "--show-current");
	return branch === "" ? { directory: canonical, detached: true } : { directory: canonical, branch };
}

export function formatLocalContext(info: LocalContext, label?: string) {
	const fromHome = relative(homedir(), info.directory);
	const insideHome = !isAbsolute(fromHome) && fromHome !== ".." && !fromHome.startsWith(`..${sep}`);
	const directory = label ?? (insideHome ? `~${fromHome ? `${sep}${fromHome}` : ""}` : info.directory);
	const branch = info.detached ? "detached HEAD" : info.branch;
	return replaceControlCharacters(`${directory}${branch ? ` [${branch}]` : ""}`);
}

// Count suffixes of distinct paths, so multiple sessions from one checkout don't lengthen its label.
export function shortDirectoryLabels(directories: readonly string[]) {
	const counts = new Map<string, number>();
	const suffixes = new Map<string, string[]>();
	for (const directory of new Set(directories)) {
		const candidates: string[] = [];
		let suffix = "";
		for (let path = directory; basename(path); path = dirname(path)) {
			suffix = suffix ? `${basename(path)}${sep}${suffix}` : basename(path);
			candidates.push(suffix);
			counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
		}
		suffixes.set(directory, candidates);
	}
	return new Map([...suffixes].map(([directory, candidates]) => {
		const unique = candidates.find((candidate) => counts.get(candidate) === 1);
		return [directory, unique === undefined ? directory : unique.includes(sep) ? `…${sep}${unique}` : unique];
	}));
}

export type LocalContextStore = ReturnType<typeof localContextStore>;

export function localContextStore(destination: string, stateHome = process.env.XDG_STATE_HOME) {
	const directory = join(stateHome && isAbsolute(stateHome) ? stateHome : join(homedir(), ".local", "state"), "pi-remote-session", "sessions");
	const file = (session: string) => join(directory, `${createHash("sha256").update(JSON.stringify([destination, session])).digest("hex")}.json`);
	return {
		async read(session: string): Promise<LocalContext | undefined> {
			try {
				const value = JSON.parse(await readFile(file(session), "utf8"));
				if (typeof value?.directory !== "string" || !isAbsolute(value.directory)) return;
				if (value.detached === true) return { directory: value.directory, detached: true };
				return { directory: value.directory, branch: typeof value.branch === "string" ? value.branch : undefined };
			} catch {
				return undefined;
			}
		},
		async write(session: string, info: LocalContext) {
			const target = file(session);
			const temp = `${target}.${randomUUID()}.tmp`;
			try {
				await mkdir(directory, { recursive: true, mode: 0o700 });
				await writeFile(temp, JSON.stringify(info), { mode: 0o600, flag: "wx" });
				await rename(temp, target);
			} catch {
				await rm(temp, { force: true }).catch(() => undefined);
			}
		},
	};
}
