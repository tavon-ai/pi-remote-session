#!/usr/bin/env node
// Open a private SSH tunnel, sign in through Roam, and run stock Pi with no session file.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const options = parseArgs({ options: {
	help: { type: "boolean", short: "h" },
	ssh: { type: "string" },
	project: { type: "string", default: "" },
	name: { type: "string" },
	"local-port": { type: "string" },
} }).values;

if (options.help) {
	console.log("pi-remote-session [--ssh [user@]host] [--project workspace-id] [--name title] [--local-port port]\nSet the SSH destination with --ssh or PI_REMOTE_SSH. The flag takes precedence.\nEach launch uses a private socket unless --local-port is set.");
} else {
	try {
		process.exitCode = await launch();
	} catch (error) {
		console.error(`pi-remote-session: ${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 1;
	}
}

async function launch() {
	const destination = options.ssh ?? process.env.PI_REMOTE_SSH;
	if (destination === undefined || destination === "") throw new Error("Set an SSH destination with --ssh or PI_REMOTE_SSH");
	if (!/^[\w][\w.@-]*$/.test(destination)) throw new Error("Invalid SSH destination");
	const port = options["local-port"] === undefined ? undefined : Number(options["local-port"]);
	if (port !== undefined && (!Number.isInteger(port) || port < 1024 || port > 65535)) throw new Error("Invalid local port");
	const host = "127.0.0.1:8799";
	const temp = mkdtempSync(join(tmpdir(), "pi-remote-session-"));
	const control = join(temp, "ssh");
	const socketPath = port === undefined ? join(temp, "roam") : undefined;
	const endpoint = { base: port === undefined ? `http://${host}` : `http://127.0.0.1:${port}`, host, socketPath };
	let token;
	let tunnel = false;
	try {
		ssh(["-M", "-S", control, "-fNT", "-o", "ExitOnForwardFailure=yes", "-L", `${socketPath ?? `127.0.0.1:${port}`}:${host}`, destination]);
		tunnel = true;
		token = await signIn(control, destination, endpoint);
		const extension = fileURLToPath(new URL("../cli/extension.ts", import.meta.url));
		const child = spawn("pi", ["--no-session", "-e", extension], {
			stdio: "inherit",
			env: { ...process.env, PI_REMOTE_URL: endpoint.base, PI_REMOTE_SOCKET: socketPath ?? "", PI_REMOTE_HOST: host, PI_REMOTE_TOKEN: token, PI_REMOTE_DESTINATION: destination, PI_REMOTE_PROJECT: options.project, PI_REMOTE_NAME: options.name ?? "" },
		});
		// The child shares the terminal and receives Ctrl+C itself. Forward only an external SIGTERM.
		const interrupt = () => {};
		const terminate = () => child.kill("SIGTERM");
		process.on("SIGINT", interrupt);
		process.on("SIGTERM", terminate);
		try {
			return await new Promise((resolve, reject) => {
				child.once("error", reject);
				child.once("close", (code) => resolve(code ?? 1));
			});
		} finally {
			process.off("SIGINT", interrupt);
			process.off("SIGTERM", terminate);
		}
	} finally {
		if (token !== undefined) {
			await post(endpoint, "/_pi-roam/sign-out", { authorization: `Bearer ${token}` }, "").catch(() => undefined);
		}
		if (tunnel) spawnSync("ssh", ["-S", control, "-O", "exit", destination], { stdio: "ignore", timeout: 5000 });
		rmSync(temp, { recursive: true, force: true });
	}
}

async function signIn(control, destination, endpoint) {
	const path = "/_pi-roam/sign-in/owner/";
	for (let attempt = 0; ; attempt++) {
		const output = ssh(["-S", control, destination, "~/.local/bin/pi-roam"]);
		const link = output.match(/http:\/\/127\.0\.0\.1:8799\/_pi-roam\/sign-in\/owner\/#([^\s]+)/)?.[1];
		if (link === undefined) throw new Error("Could not obtain a Roam owner link");
		const response = await post(endpoint, path, { "user-agent": "pi-remote-session" }, JSON.stringify({ token: link }));
		// Issuing another owner link invalidates the previous one. Retry only an explicit refusal, not a lost response.
		if (response.status === 403 && attempt < 5) {
			await delay(Math.random() * (100 * 2 ** attempt));
			continue;
		}
		if (response.status !== 200) throw new Error(`Roam refused ${path} (${response.status})`);
		const signedIn = JSON.parse(response.text);
		if (typeof signedIn.token !== "string") throw new Error("Roam did not return a sign-in token");
		return signedIn.token;
	}
}

// Host names the SSH tunnel's remote listener, regardless of the local endpoint.
async function post(endpoint, path, headers, body) {
	const response = await new Promise((resolve, reject) => {
		const pending = request(new URL(path, endpoint.base), {
			method: "POST", socketPath: endpoint.socketPath, signal: AbortSignal.timeout(10_000),
			headers: { ...headers, host: endpoint.host, "content-type": "application/json", "content-length": Buffer.byteLength(body) },
		}, resolve);
		pending.once("error", reject);
		pending.end(body);
	});
	let text = "";
	for await (const chunk of response.setEncoding("utf8")) text += chunk;
	return { status: response.statusCode, text };
}

function ssh(args) {
	const result = spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", ...args], { encoding: "utf8", timeout: 20_000 });
	if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr.trim() ?? "SSH failed");
	return result.stdout;
}
