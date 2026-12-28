// Server facet for Agents Dock: serves the live Selection of all non-archived sessions.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveSelections } from "@earendil-works/pi-roam/v1/server";
import { AllAgentSessions } from "./contract.ts";

export default defineFacet((host) => {
	serveSelections(host, [AllAgentSessions]);
});
