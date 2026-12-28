// User-facing strings for the Agents Dock plugin.

import { agentsDockPlugin } from "./plugin.ts";

export const messages = agentsDockPlugin.messages({
	en: {
		agents: "Agents",
		dockHeading: "Agents Dock",
		activePill: (count: number) => `${count} active`,
		workingHeading: (count: number) => `Working (${count})`,
		doneHeading: (count: number) => `Done (${count})`,
		failedHeading: (count: number) => `Failed (${count})`,
		idleHeading: (count: number) => `Idle (${count})`,
		collapsedHint: "collapsed",
		collapseDock: "Collapse agents dock",
		expandDock: "Expand agents dock",
		showIdle: "Show idle agents",
		hideIdle: "Hide idle agents",
		showFailed: "Show failed agents",
		hideFailed: "Hide failed agents",
		noAgents: "No active agents",
		more: "Load more",
		home: "Home",
		settings: "Settings",
		collapseRail: "Collapse sidebar",
		expandRail: "Expand sidebar",
		showContent: "Show content things",
		showAllThings: "Show all things",
		hideThings: "Hide things",
		markWorking: "Working",
		markDone: "Done (unread)",
		markFailed: "Failed",
		markFailedWhy: (why: string) => `Failed: ${why}`,
		activeCountTip: (working: number, done: number) =>
			[working > 0 ? `${working} working` : "", done > 0 ? `${done} done` : ""].filter(Boolean).join(", "),
	},
});
