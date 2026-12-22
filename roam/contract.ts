// The Chord wire contract for appending a local turn to a native Roam session.
import { arr, bool, int, lit, method, obj, oneOf, opt, Session, SessionId, str, type Static, union } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { EntryId } from "@earendil-works/pi-roam/v1/worker";

import { remoteSessionPlugin } from "./plugin.ts";
const entryId = int<EntryId>({ min: 1 });
const text = str({ max: 2_000_000 });
const assistantPart = union([
	obj({ type: lit("text"), text }),
	obj({ type: lit("thinking"), thinking: text }),
	obj({ type: lit("toolCall"), id: str(), name: str(), args: text }),
]);
const entry = union([
	obj({ kind: lit("user"), at: int({ min: 0 }), text }),
	obj({ kind: lit("assistant"), at: int({ min: 0 }), content: arr(assistantPart), api: str(), provider: str(), model: str(), stopReason: oneOf("stop", "length", "toolUse", "error", "aborted"), errorMessage: opt(text) }),
	obj({ kind: lit("toolResult"), at: int({ min: 0 }), id: str(), name: str(), text, isError: bool() }),
	obj({ kind: lit("compaction"), at: int({ min: 0 }), firstKept: entryId, summary: text }),
]);

export type LocalEntry = Static<typeof entry>;

export const RemoteSession = remoteSessionPlugin.remote("writer", {
	version: 1,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		begin: method(),
		append: method(obj({ entries: arr(entry, { min: 1, max: 256 }) }), arr(entryId)),
		finish: method(),
	},
	ticks: { configure: { gives: ["begin", "append", "finish"] } },
});
