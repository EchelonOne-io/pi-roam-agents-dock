// Shared contract for the Agents Dock plugin: the live Selection of all non-archived sessions below a workspace.

import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { agentsDockPlugin } from "./plugin.ts";

/**
 * Every live (non-archived) session anywhere below the queried workspace, most recently active first.
 * Served on the server (`server.ts`) and read on the page (`web.tsx`) to populate the pinned sidebar dock.
 */
export const AllAgentSessions = agentsDockPlugin.selection("all-agent-sessions", {
	kinds: [SessionWorkspace],
	depth: "below",
	sort: [{ by: "touchedAt", dir: "desc" }],
});
