// Convert the stock CLI's session branch to text-only native Roam entries.
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { EntryId } from "@earendil-works/pi-roam/v1/worker";
import type { LocalEntry } from "../roam/contract.ts";

type TextParts = string | readonly ({ type: "text"; text: string } | { type: "image" })[];

export function toLocalEntry(entry: SessionEntry, firstKept?: EntryId): LocalEntry | undefined {
	if (entry.type === "compaction") {
		if (firstKept === undefined) throw new Error("Cannot store compaction before its retained entries are saved");
		return { kind: "compaction", at: Date.parse(entry.timestamp), firstKept, summary: entry.summary };
	}
	if (entry.type === "custom_message") {
		return { kind: "user", at: Date.parse(entry.timestamp), text: textOf(entry.content) };
	}
	if (entry.type !== "message") return undefined;
	const message = entry.message;
	switch (message.role) {
		case "user":
		case "custom":
			return { kind: "user", at: message.timestamp, text: textOf(message.content) };
		case "bashExecution":
			return message.excludeFromContext ? undefined : { kind: "user", at: message.timestamp, text: `Local shell command: ${message.command}\n${message.output}` };
		case "toolResult":
			return { kind: "toolResult", at: message.timestamp, id: message.toolCallId, name: message.toolName, isError: message.isError, text: textOf(message.content) };
		case "assistant":
			return {
				kind: "assistant", at: message.timestamp, api: message.api, provider: message.provider, model: message.model,
				stopReason: message.stopReason === "pending" || message.stopReason === "deferred" ? "aborted" : message.stopReason,
				...(message.errorMessage === undefined ? {} : { errorMessage: message.errorMessage }),
				content: message.content.map((part) => {
					switch (part.type) {
						case "text": return { type: "text", text: part.text };
						case "thinking": return { type: "thinking", thinking: part.thinking };
						case "toolCall": return { type: "toolCall", id: part.id, name: part.name, args: JSON.stringify(part.arguments) };
					}
				}),
			};
		default:
			// Roam supplies its own system prompt and tool declarations when it continues.
			return undefined;
	}
}

function textOf(content: TextParts): string {
	return typeof content === "string" ? content : content.map((part) => part.type === "text" ? part.text : "[image not uploaded]").join("\n");
}
