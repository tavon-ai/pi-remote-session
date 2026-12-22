// The test-only Chord contract for publishing progress and driving a parked task.
import { bool, int, method, obj, oneOf, plugin, Session, SessionId, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { TaskId } from "@earendil-works/pi-roam/v1/worker";

const probe = plugin("tavon.remote-session-probe");

export const Progress = probe.remote("progress", {
	version: 1,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		publish: method(obj({ text: str({ min: 1, max: 256 }) })),
		writePrompt: method(obj({ text: str({ min: 1, max: 256 }) }), obj({ done: bool(), busy: bool() })),
		park: method(obj({}), int<TaskId>({ min: 1 })),
		finish: method(obj({ task: int<TaskId>({ min: 1 }) }), oneOf("delivered", "not_delivered")),
	},
	ticks: { send: { gives: ["publish", "writePrompt", "park", "finish"] } },
});

export const LocalProgress = probe.entry<{ text: string }>("local-progress");

export const LocalParked = probe.entry<null>("local-parked");
