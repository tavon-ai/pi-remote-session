// An offline model that asks the CLI to read a local file before answering.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

export default function localProvider(pi: ExtensionAPI) {
	const faux = fauxProvider({ provider: "local-probe", api: "local-probe-api" });
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("read", { path: "local-only.txt" }), { stopReason: "toolUse" }),
		fauxAssistantMessage("Local Pi answered"),
	]);
	if (process.env.PI_REMOTE_TEST_HOLD === "1") {
		pi.on("tool_result", async (event, ctx) => {
			if (event.toolName !== "read") return;
			const signal = ctx.signal;
			if (signal === undefined) throw new Error("The local tool must be part of an active run");
			const stopped = new Promise<void>((resolve) => {
				if (signal.aborted) resolve();
				else signal.addEventListener("abort", () => resolve(), { once: true });
			});
			process.stderr.write("local-probe: tool result waiting for abort\n");
			await stopped;
			process.stderr.write("local-probe: observed agent abort\n");
		});
	}
	pi.registerProvider(faux.provider.id, {
		api: faux.api,
		apiKey: "fixture",
		baseUrl: faux.getModel().baseUrl,
		models: faux.models,
		// The fixture only uses the common stream interface; Roam and stock Pi load different pi-ai versions.
		streamSimple: faux.provider.streamSimple as unknown as Parameters<ExtensionAPI["registerProvider"]>[1]["streamSimple"],
	});
}
