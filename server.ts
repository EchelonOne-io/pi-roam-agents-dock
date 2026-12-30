// Server facet for Agents Dock + Settle: serves the live Selection of non-archived sessions
// and the seeded SettleConfigKind singleton (git/PR/Linear inspection, cleanup, and archiving).

import {
	arr,
	bool,
	type Ctx,
	defineFacet,
	int,
	type ParamsOf,
	type PiRoamPrincipal,
	str,
	ThingsList,
	until,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { serveSelections, thingServer } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { KeptSessions } from "./contract.server.ts";
import {
	AllAgentSessions,
	type SessionSettleStatus,
	SettleAction,
	SettleConfigKind,
	SettledLogEntry,
	SettleMode,
	type SettleResult,
} from "./contract.ts";
import {
	cleanupGitForSession,
	countOtherSessionsInWorktree,
	EMPTY_GIT,
	EMPTY_PR,
	inactiveDaysPastThreshold,
	inspectGitFolder,
	inspectGitHubPr,
	isTerminalAfterAnchor,
} from "./git-gh.ts";
import { extractLinearIdentifier, fetchLinearIssueStatus } from "./linear.ts";
import { agentsDockPlugin } from "./plugin.ts";

/** Private Linear personal API key (never sent to the browser). */
const LinearApiKey = agentsDockPlugin.thingValue(SettleConfigKind, "linear-api-key", {
	version: 1,
	schema: str(),
	empty: "",
});

const LinearConfigured = agentsDockPlugin.thingValue(SettleConfigKind, "linear-configured", {
	version: 1,
	schema: bool(),
	empty: false,
});

const ModeValue = agentsDockPlugin.thingValue(SettleConfigKind, "mode", {
	version: 1,
	schema: SettleMode,
	empty: "one-click",
});

const ResolveWorktreeOnAuto = agentsDockPlugin.thingValue(SettleConfigKind, "resolve-worktree-on-auto", {
	version: 1,
	schema: bool(),
	empty: false,
});

const DeleteBranchOnAuto = agentsDockPlugin.thingValue(SettleConfigKind, "delete-branch-on-auto", {
	version: 1,
	schema: bool(),
	empty: false,
});

const SettleOnPrClosed = agentsDockPlugin.thingValue(SettleConfigKind, "settle-on-pr-closed", {
	version: 1,
	schema: bool(),
	empty: false,
});

const InactivityDays = agentsDockPlugin.thingValue(SettleConfigKind, "inactivity-days", {
	version: 1,
	schema: int(),
	empty: 0,
});

const InactivityAction = agentsDockPlugin.thingValue(SettleConfigKind, "inactivity-action", {
	version: 1,
	schema: SettleAction,
	empty: "archive",
});

const KeepOpenPrs = agentsDockPlugin.thingValue(SettleConfigKind, "keep-open-prs", {
	version: 1,
	schema: bool(),
	empty: true,
});

const PollIntervalSec = agentsDockPlugin.thingValue(SettleConfigKind, "poll-interval-sec", {
	version: 1,
	schema: int(),
	empty: 60,
});

const RecentSettled = agentsDockPlugin.thingValue(SettleConfigKind, "recent-settled", {
	version: 1,
	schema: arr(SettledLogEntry),
	empty: [],
});

const CACHE_TTL_MS = 25_000;
const MAX_HISTORY = 25;

type CacheEntry = {
	expiresAt: number;
	status: SessionSettleStatus;
};

/** Reads a session's current name and main conversation working folder from Pi Roam's server state. */
async function resolveSessionMeta(
	session: WorkspaceId,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<{ name: string; folder: string }> {
	const own = await ctx.get(Workspace, { workspace: session });
	try {
		const name = own.info.value.name ?? "";
		const listed = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
		try {
			const things = await until(listed.list, () => true, ctx);
			const agentRow = things.rows.find((row) => row.from === null);
			if (!agentRow) {
				return { name, folder: "" };
			}
			const agent = await ctx.get(AgentKind.contract, {
				workspace: session,
				thing: agentRow.thing,
			} as ParamsOf<typeof AgentKind.contract>);
			try {
				const main = agent.main.value;
				const ownLoc = agent.location.value;
				const settingsList = await until(agent.settings, () => true, ctx);
				const mainRow = main ? settingsList.rows.find((row) => row.conversation === main) : undefined;
				const chosen = mainRow?.location !== undefined ? mainRow.location : ownLoc;
				return { name, folder: chosen?.folder ?? "" };
			} finally {
				agent.release();
			}
		} finally {
			listed.release();
		}
	} finally {
		own.release();
	}
}

/** Archives or permanently deletes a session workspace via its parent workspace's Move tick. */
async function disposeSessionWorkspace(
	session: WorkspaceId,
	action: SettleAction,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const own = await ctx.get(Workspace, { workspace: session });
	try {
		const { parent } = own.info.value;
		if (parent === null) {
			throw new Error(
				`Session ${session} has no parent workspace and cannot be ${action === "delete" ? "deleted" : "archived"}.`,
			);
		}
		const above = await ctx.get(Workspace, { workspace: parent });
		try {
			const move = withTicks(above, "move");
			if (!move) throw new Error("Missing move permission on parent workspace.");
			if (action === "delete") {
				await move.removeWorkspace({ workspace: session }, ctx);
			} else {
				await move.archiveWorkspace({ workspace: session, archived: true }, ctx);
			}
		} finally {
			above.release();
		}
	} finally {
		own.release();
	}
}

export default defineFacet((host) => {
	serveSelections(host, [AllAgentSessions]);
	host.serve(KeptSessions, { compose: (table) => table.map(({ value }) => value) });

	const statusCache = new Map<string, CacheEntry>();
	// Tracks active sessionId -> linked worktree repoRoot so we never tear down a worktree another session uses.
	const activeRepoRoots = new Map<string, string>();

	thingServer(host, SettleConfigKind, {
		values: [
			LinearApiKey,
			LinearConfigured,
			ModeValue,
			ResolveWorktreeOnAuto,
			DeleteBranchOnAuto,
			SettleOnPrClosed,
			InactivityDays,
			InactivityAction,
			KeepOpenPrs,
			PollIntervalSec,
			RecentSettled,
		],
		implement: ({ thing, self }) => {
			const linearApiKey = LinearApiKey.at(self, thing);
			const linearConfigured = LinearConfigured.at(self, thing);
			const mode = ModeValue.at(self, thing);
			const resolveWorktreeOnAuto = ResolveWorktreeOnAuto.at(self, thing);
			const deleteBranchOnAuto = DeleteBranchOnAuto.at(self, thing);
			const settleOnPrClosed = SettleOnPrClosed.at(self, thing);
			const inactivityDays = InactivityDays.at(self, thing);
			const inactivityAction = InactivityAction.at(self, thing);
			const keepOpenPrs = KeepOpenPrs.at(self, thing);
			const pollIntervalSec = PollIntervalSec.at(self, thing);
			const recentSettled = RecentSettled.at(self, thing);
			const keptSessions = self.registry(KeptSessions);

			/** Whether a plugin keeps `session` from being settled by itself; one that can't say now keeps it too. */
			async function isKept(session: string, ctx: Ctx<PiRoamPrincipal>): Promise<boolean> {
				try {
					const says = await Promise.all((keptSessions.value ?? []).map((keeps) => keeps(session, ctx)));
					return says.includes(true);
				} catch {
					return true;
				}
			}

			async function inspectOne(
				args: {
					session: string;
					sessionName?: string;
					folder?: string;
					touchedAt?: number;
					forceRefresh?: boolean;
				},
				ctx: Ctx<PiRoamPrincipal>,
			): Promise<SessionSettleStatus> {
				let folder = (args.folder ?? "").trim();
				let sessionName = (args.sessionName ?? "").trim();

				if (folder === "" || sessionName === "") {
					try {
						const meta = await resolveSessionMeta(args.session as WorkspaceId, ctx);
						if (folder === "") folder = meta.folder;
						if (sessionName === "") sessionName = meta.name;
					} catch {
						// Session may already be archived or inaccessible; continue with what we have.
					}
				}

				const includePrClosed = settleOnPrClosed.value.value;
				const inactiveThreshold = inactivityDays.value.value;
				const preserveOpenPrs = keepOpenPrs.value.value;
				const touchedKey = args.touchedAt ? String(Math.floor(args.touchedAt / 60_000)) : "0";
				const kept = await isKept(args.session, ctx);
				const cacheKey = `${args.session}::${folder}::${sessionName}::${includePrClosed ? "1" : "0"}::${inactiveThreshold}::${preserveOpenPrs ? "1" : "0"}::${linearConfigured.value.value ? "1" : "0"}::${touchedKey}::${kept ? "kept" : ""}`;
				const now = Date.now();
				if (!args.forceRefresh) {
					const cached = statusCache.get(cacheKey);
					if (cached && cached.expiresAt > now) {
						return {
							...cached.status,
							sharedWorktreeCount: countOtherSessionsInWorktree(
								args.session,
								cached.status.git.repoRoot,
								cached.status.git.isWorktree,
								activeRepoRoots,
							),
						};
					}
				}

				try {
					const git = folder !== "" ? await inspectGitFolder(folder) : { ...EMPTY_GIT };
					if (git.isGitRepo && git.isWorktree && git.repoRoot !== "") {
						activeRepoRoots.set(args.session, git.repoRoot);
					} else {
						activeRepoRoots.delete(args.session);
					}

					const pr = git.isGitRepo
						? await inspectGitHubPr(git.repoRoot, git.branch, git.isDefaultBranch)
						: { ...EMPTY_PR };

					const linearId = extractLinearIdentifier(git.branch, sessionName);
					const apiKey = linearApiKey.value.value;
					const linear =
						linearId !== null && apiKey.trim() !== ""
							? await fetchLinearIssueStatus(apiKey, linearId)
							: {
									found: false,
									identifier: linearId ?? "",
									title: "",
									url: "",
									stateName: "",
									stateType: "",
									closed: false,
									closedAt: "",
								};

					const reasons: string[] = [];
					const hasOpenPr = pr.found && !pr.merged && !pr.closed;

					if (pr.found && pr.merged) {
						reasons.push(`PR #${pr.number} merged`);
					} else if (pr.found && pr.closed && includePrClosed) {
						reasons.push(`PR #${pr.number} closed`);
					}

					// Linear closed/canceled settles unless an open PR is still active.
					if (linear.found && linear.closed && !hasOpenPr) {
						reasons.push(`${linear.identifier} ${linear.stateName || linear.stateType}`);
					}

					// Inactivity settlement (optional), optionally keeping sessions that still have an open PR.
					if (reasons.length === 0 && !(preserveOpenPrs && hasOpenPr)) {
						const staleDays = inactiveDaysPastThreshold(args.touchedAt, inactiveThreshold, now);
						if (staleDays !== null) {
							reasons.push(`Inactive ${staleDays}d`);
						}
					}

					// Its worktree was noted above, so another session settling never takes it away.
					if (kept) reasons.length = 0;

					const sharedWorktreeCount = countOtherSessionsInWorktree(
						args.session,
						git.repoRoot,
						git.isWorktree,
						activeRepoRoots,
					);

					const status: SessionSettleStatus = {
						session: args.session,
						sessionName,
						folder,
						checkedAt: now,
						settled: reasons.length > 0,
						reasons,
						sharedWorktreeCount,
						git,
						pr,
						linear,
						error: "",
					};
					statusCache.set(cacheKey, { expiresAt: now + CACHE_TTL_MS, status });
					return status;
				} catch (err) {
					return {
						session: args.session,
						sessionName,
						folder,
						checkedAt: now,
						settled: false,
						reasons: [],
						sharedWorktreeCount: 0,
						git: { ...EMPTY_GIT },
						pr: { ...EMPTY_PR },
						linear: {
							found: false,
							identifier: "",
							title: "",
							url: "",
							stateName: "",
							stateType: "",
							closed: false,
							closedAt: "",
						},
						error: err instanceof Error ? err.message : String(err),
					};
				}
			}

			async function doSettle(
				args: {
					session: string;
					sessionName?: string;
					folder?: string;
					removeWorktree: boolean;
					deleteBranch: boolean;
					forceClean: boolean;
					action: SettleAction;
					reason: string;
					triggerMode: "one-click" | "auto-archive";
				},
				ctx: Ctx<PiRoamPrincipal>,
			): Promise<{ result: SettleResult; entry: SettledLogEntry }> {
				let folder = (args.folder ?? "").trim();
				let sessionName = (args.sessionName ?? "").trim();
				if (folder === "" || sessionName === "") {
					try {
						const meta = await resolveSessionMeta(args.session as WorkspaceId, ctx);
						if (folder === "") folder = meta.folder;
						if (sessionName === "") sessionName = meta.name;
					} catch {
						// ignore
					}
				}

				const git = folder !== "" ? await inspectGitFolder(folder) : { ...EMPTY_GIT };
				const pr = git.isGitRepo
					? await inspectGitHubPr(git.repoRoot, git.branch, git.isDefaultBranch)
					: { ...EMPTY_PR };

				// Shared worktree guard: never tear down a worktree while another live session uses it.
				let sharedCount = 0;
				if (git.isWorktree && git.repoRoot !== "") {
					for (const [otherId, otherRoot] of [...activeRepoRoots]) {
						if (otherId === args.session || otherRoot !== git.repoRoot) continue;
						try {
							const otherWs = await ctx.get(Workspace, { workspace: otherId as WorkspaceId });
							otherWs.release();
							sharedCount++;
						} catch {
							// Other session is archived or deleted; prune stale entry.
							activeRepoRoots.delete(otherId);
						}
					}
				}

				const cleanup =
					sharedCount > 0 && (args.removeWorktree || args.deleteBranch)
						? {
								worktreeRemoved: false,
								branchDeleted: false,
								warnings: [
									`Skipped worktree/branch cleanup: ${sharedCount} other active ${sharedCount === 1 ? "session is" : "sessions are"} still using this worktree.`,
								],
							}
						: args.removeWorktree || args.deleteBranch
							? await cleanupGitForSession({
									git,
									removeWorktree: args.removeWorktree,
									deleteBranch: args.deleteBranch,
									forceClean: args.forceClean,
									prMerged: pr.merged,
								})
							: { worktreeRemoved: false, branchDeleted: false, warnings: [] };

				await disposeSessionWorkspace(args.session as WorkspaceId, args.action, ctx);
				activeRepoRoots.delete(args.session);

				for (const key of statusCache.keys()) {
					if (key.startsWith(`${args.session}::`)) statusCache.delete(key);
				}

				const baseReason = args.reason || "Settled manually";
				const entry: SettledLogEntry = {
					session: args.session,
					sessionName: sessionName || args.session,
					reason: args.action === "delete" ? `${baseReason} (deleted)` : baseReason,
					worktreeRemoved: cleanup.worktreeRemoved,
					branchDeleted: cleanup.branchDeleted,
					mode: args.triggerMode,
					settledAt: Date.now(),
				};

				await recentSettled.update((prev) => [entry, ...prev].slice(0, MAX_HISTORY), ctx);

				const parts = [args.action === "delete" ? "Session deleted" : "Session archived"];
				if (cleanup.worktreeRemoved) parts.push("worktree removed");
				if (cleanup.branchDeleted) parts.push(`branch ${git.branch} deleted`);

				const result: SettleResult = {
					archived: true,
					worktreeRemoved: cleanup.worktreeRemoved,
					branchDeleted: cleanup.branchDeleted,
					warnings: cleanup.warnings,
					summary: `${parts.join(", ")}.`,
				};

				return { result, entry };
			}

			return {
				mode: () => mode.value,
				resolveWorktreeOnAuto: () => resolveWorktreeOnAuto.value,
				deleteBranchOnAuto: () => deleteBranchOnAuto.value,
				settleOnPrClosed: () => settleOnPrClosed.value,
				inactivityDays: () => inactivityDays.value,
				inactivityAction: () => inactivityAction.value,
				keepOpenPrs: () => keepOpenPrs.value,
				pollIntervalSec: () => pollIntervalSec.value,
				linearConfigured: () => linearConfigured.value,
				recentSettled: () => recentSettled.value,

				updateSettings: async (args, ctx) => {
					if (args.mode !== undefined) {
						await mode.update(() => args.mode!, ctx);
					}
					if (args.resolveWorktreeOnAuto !== undefined) {
						await resolveWorktreeOnAuto.update(() => args.resolveWorktreeOnAuto!, ctx);
					}
					if (args.deleteBranchOnAuto !== undefined) {
						await deleteBranchOnAuto.update(() => args.deleteBranchOnAuto!, ctx);
					}
					if (args.settleOnPrClosed !== undefined) {
						await settleOnPrClosed.update(() => args.settleOnPrClosed!, ctx);
					}
					if (args.inactivityDays !== undefined) {
						const clamped = Math.max(0, Math.min(365, Math.round(args.inactivityDays)));
						await inactivityDays.update(() => clamped, ctx);
					}
					if (args.inactivityAction !== undefined) {
						await inactivityAction.update(() => args.inactivityAction!, ctx);
					}
					if (args.keepOpenPrs !== undefined) {
						await keepOpenPrs.update(() => args.keepOpenPrs!, ctx);
					}
					if (args.pollIntervalSec !== undefined) {
						const clamped = Math.max(15, Math.min(3600, Math.round(args.pollIntervalSec)));
						await pollIntervalSec.update(() => clamped, ctx);
					}
					statusCache.clear();
					return null;
				},

				setLinearApiKey: async ({ apiKey }, ctx) => {
					const trimmed = apiKey.trim();
					if (trimmed === "") throw new Error("Linear API key cannot be empty.");
					await linearApiKey.update(() => trimmed, ctx);
					await linearConfigured.update(() => true, ctx);
					statusCache.clear();
					return null;
				},

				clearLinearApiKey: async (ctx) => {
					await linearApiKey.update(() => "", ctx);
					await linearConfigured.update(() => false, ctx);
					statusCache.clear();
					return null;
				},

				inspectSession: (args, ctx) => inspectOne(args, ctx),

				scanSessions: async ({ sessions, forceRefresh, allowAutoArchive }, ctx) => {
					const statuses: SessionSettleStatus[] = [];
					const autoSettled: SettledLogEntry[] = [];
					const isAuto = allowAutoArchive === true && mode.value.value === "auto-archive";

					// Prune sessions no longer in the live scan list from activeRepoRoots.
					const liveIds = new Set(sessions.map((s) => s.session));
					for (const trackedId of activeRepoRoots.keys()) {
						if (!liveIds.has(trackedId)) activeRepoRoots.delete(trackedId);
					}

					// Inspect sessions in parallel chunks so large session lists return quickly.
					const inspected: Array<{ item: (typeof sessions)[number]; status: SessionSettleStatus }> = [];
					const CONCURRENCY = 6;
					for (let i = 0; i < sessions.length; i += CONCURRENCY) {
						const batch = sessions.slice(i, i + CONCURRENCY);
						const results = await Promise.all(
							batch.map(async (item) => ({
								item,
								status: await inspectOne(
									{
										session: item.session,
										sessionName: item.sessionName,
										...(item.folder === undefined ? {} : { folder: item.folder }),
										...(item.touchedAt === undefined ? {} : { touchedAt: item.touchedAt }),
										...(forceRefresh === undefined ? {} : { forceRefresh }),
									},
									ctx,
								),
							})),
						);
						inspected.push(...results);
					}

					// Refresh sharedWorktreeCount now that all sessions in this scan have updated activeRepoRoots.
					for (const entry of inspected) {
						entry.status = {
							...entry.status,
							sharedWorktreeCount: countOtherSessionsInWorktree(
								entry.status.session,
								entry.status.git.repoRoot,
								entry.status.git.isWorktree,
								activeRepoRoots,
							),
						};
					}

					for (const { item, status } of inspected) {
						const terminalEligibleForAuto =
							(status.pr.found &&
								status.pr.merged &&
								isTerminalAfterAnchor(status.pr.mergedAt, item.touchedAt)) ||
							(status.pr.found &&
								status.pr.closed &&
								settleOnPrClosed.value.value &&
								isTerminalAfterAnchor(status.pr.closedAt, item.touchedAt)) ||
							(status.linear.found &&
								status.linear.closed &&
								isTerminalAfterAnchor(status.linear.closedAt, item.touchedAt)) ||
							status.reasons.some((r) => r.startsWith("Inactive "));

						if (isAuto && status.settled && terminalEligibleForAuto && item.working !== true) {
							const isInactivityOnly =
								status.reasons.length > 0 && status.reasons.every((r) => r.startsWith("Inactive "));
							const chosenAction: SettleAction = isInactivityOnly ? inactivityAction.value.value : "archive";
							try {
								const { entry } = await doSettle(
									{
										session: status.session,
										sessionName: status.sessionName,
										folder: status.folder,
										removeWorktree: resolveWorktreeOnAuto.value.value,
										deleteBranch: deleteBranchOnAuto.value.value,
										forceClean: false,
										action: chosenAction,
										reason: status.reasons.join(" · "),
										triggerMode: "auto-archive",
									},
									ctx,
								);
								autoSettled.push(entry);
								continue;
							} catch {
								// If archiving fails, still include status so the user can settle manually.
							}
						}

						statuses.push(status);
					}

					return { statuses, autoSettled };
				},

				settleSession: async (args, ctx) => {
					const { result } = await doSettle(
						{
							session: args.session,
							...(args.sessionName === undefined ? {} : { sessionName: args.sessionName }),
							...(args.folder === undefined ? {} : { folder: args.folder }),
							removeWorktree: args.removeWorktree === true,
							deleteBranch: args.deleteBranch === true,
							forceClean: args.forceClean === true,
							action: args.action ?? "archive",
							reason: args.reason ?? "",
							triggerMode: "one-click",
						},
						ctx,
					);
					return result;
				},

				clearHistory: async (ctx) => {
					await recentSettled.update(() => [], ctx);
					return null;
				},
			};
		},
	});
});
