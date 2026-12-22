// The test-only Chord method used to publish an external progress entry.
import { method, obj, plugin, Session, SessionId, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";

const probe = plugin("tavon.remote-session-probe");

export const Progress = probe.remote("progress", {
	version: 1,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { publish: method(obj({ text: str({ min: 1, max: 256 }) })) },
	ticks: { send: { gives: ["publish"] } },
});

export const LocalProgress = probe.entry<{ text: string }>("local-progress");
