// An offline model that asks the CLI to read a local file before answering.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

export default function localProvider(pi: ExtensionAPI) {
	const faux = fauxProvider({ provider: "local-probe", api: "local-probe-api" });
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("read", { path: "local-only.txt" }), { stopReason: "toolUse" }),
		fauxAssistantMessage("Local Pi answered"),
	]);
	pi.registerProvider(faux.provider.id, {
		api: faux.api,
		apiKey: "fixture",
		baseUrl: faux.getModel().baseUrl,
		models: faux.models,
		// The fixture only uses the common stream interface; Roam and stock Pi load different pi-ai versions.
		streamSimple: faux.provider.streamSimple as unknown as Parameters<ExtensionAPI["registerProvider"]>[1]["streamSimple"],
	});
}
