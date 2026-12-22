// Exercise a Radius-shaped URL with a path, without connecting to a relay.
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { PublicAddresses } from "@earendil-works/pi-roam/v1/server";

export default defineFacet((host) => {
	contribute(host, "tavon.test-public-base.host", (self) => {
		self.contribute(PublicAddresses, { kind: "host", origin: "https://pi.example.test" });
	});
	contribute(host, "tavon.test-public-base.relay", (self) => {
		self.contribute(PublicAddresses, { kind: "relay", base: "https://relay.example.test/pi/device", joinUrl: "https://relay.example.test/j/device" });
	});
});
