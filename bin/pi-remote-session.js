#!/usr/bin/env node
// Open a private SSH tunnel, sign in through Roam, and run stock Pi with no session file.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const options = parseArgs({ options: {
	help: { type: "boolean", short: "h" },
	ssh: { type: "string" },
	project: { type: "string", default: "" },
	name: { type: "string" },
	"local-port": { type: "string", default: "18799" },
} }).values;

if (options.help) {
	console.log("pi-remote-session [--ssh [user@]host] [--project workspace-id] [--name title] [--local-port 18799]\nSet the SSH destination with --ssh or PI_REMOTE_SSH. The flag takes precedence.");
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
	const port = Number(options["local-port"]);
	if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid local port");
	const base = `http://127.0.0.1:${port}`;
	const host = "127.0.0.1:8799";
	const temp = mkdtempSync(join(tmpdir(), "pi-remote-session-"));
	const control = join(temp, "ssh");
	let token;
	let tunnel = false;
	try {
		ssh(["-M", "-S", control, "-fNT", "-o", "ExitOnForwardFailure=yes", "-L", `127.0.0.1:${port}:${host}`, destination]);
		tunnel = true;
		const output = ssh(["-S", control, destination, "~/.local/bin/pi-roam"]);
		const link = output.match(/http:\/\/127\.0\.0\.1:8799\/_pi-roam\/sign-in\/owner\/#([^\s]+)/)?.[1];
		if (link === undefined) throw new Error("Could not obtain a Roam owner link");
		const signedIn = await post(`${base}/_pi-roam/sign-in/owner/`, { host, "user-agent": "pi-remote-session" }, JSON.stringify({ token: link }));
		if (typeof signedIn.token !== "string") throw new Error("Roam did not return a sign-in token");
		token = signedIn.token;
		const extension = fileURLToPath(new URL("../cli/extension.ts", import.meta.url));
		const child = spawn("pi", ["--no-session", "-e", extension], {
			stdio: "inherit",
			env: { ...process.env, PI_REMOTE_URL: base, PI_REMOTE_HOST: host, PI_REMOTE_TOKEN: token, PI_REMOTE_PROJECT: options.project, PI_REMOTE_NAME: options.name ?? "" },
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
			await post(`${base}/_pi-roam/sign-out`, { host, authorization: `Bearer ${token}` }, "").catch(() => undefined);
		}
		if (tunnel) spawnSync("ssh", ["-S", control, "-O", "exit", destination], { stdio: "ignore", timeout: 5000 });
		rmSync(temp, { recursive: true, force: true });
	}
}

// Use a normal Node HTTP client so Host names the SSH tunnel's remote listener, not its local port.
async function post(url, headers, body) {
	const response = await new Promise((resolve, reject) => {
		const pending = request(url, {
			method: "POST", signal: AbortSignal.timeout(10_000),
			headers: { ...headers, "content-type": "application/json", "content-length": Buffer.byteLength(body) },
		}, resolve);
		pending.once("error", reject);
		pending.end(body);
	});
	let text = "";
	for await (const chunk of response.setEncoding("utf8")) text += chunk;
	if (response.statusCode !== 200) throw new Error(`Roam refused ${new URL(url).pathname} (${response.statusCode})`);
	return JSON.parse(text);
}

function ssh(args) {
	const result = spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", ...args], { encoding: "utf8", timeout: 20_000 });
	if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr.trim() ?? "SSH failed");
	return result.stdout;
}
