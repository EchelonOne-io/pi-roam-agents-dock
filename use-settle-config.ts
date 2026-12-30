// Hook for locating and holding the seeded SettleConfigKind singleton in PI_WORKSPACE.

import { idOf, PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import { useThing, useThings } from "@earendil-works/pi-roam/v1/web";
import { SettleConfigKind } from "./contract.ts";

const CONFIG_FIELDS = [
	"mode",
	"resolveWorktreeOnAuto",
	"deleteBranchOnAuto",
	"settleOnPrClosed",
	"inactivityDays",
	"inactivityAction",
	"keepOpenPrs",
	"pollIntervalSec",
	"linearConfigured",
	"recentSettled",
] as const;

const CONFIG_FILTER = { kind: SettleConfigKind } as const;

export function useSettleConfig() {
	const listed = useThings(PI_WORKSPACE, CONFIG_FILTER);
	const row = listed.kind === "ready" ? listed.rows[0] : undefined;
	const thingId = row ? idOf(SettleConfigKind, row) : undefined;
	return useThing(SettleConfigKind, PI_WORKSPACE, thingId, CONFIG_FIELDS);
}
