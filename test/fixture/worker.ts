// The test fixture publishes to Durable and returns only after the commit.
import { defineFacet, invalid, until } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { LocalProgress, Progress } from "./contract.ts";

export default defineFacet((host) => {
	host.serve(Progress, ({ conversation }, _principal, _admitted, self) => {
		const open = self.registry(SessionHarness);
		return {
			publish: async ({ text }, ctx) => {
				const harness = await until(open, (value) => value !== undefined, ctx);
				const target = await harness?.durable.conversation(conversationId(conversation), ctx);
				if (target === undefined) throw invalid("args", "No such conversation");
				await target.commit((tx) => tx.appendEntry(LocalProgress, target.id, { data: { text } }), ctx);
				return null;
			},
		};
	}, { admit: admitBySessionAccess(Progress) });
});
