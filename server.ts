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
import {
	AllAgentSessions,
	type SessionSettleStatus,
	SettleConfigKind,
	SettledLogEntry,
	SettleMode,
	type SettleResult,
} from "./contract.ts";
import { cleanupGitForSession, EMPTY_GIT, EMPTY_PR, inspectGitFolder, inspectGitHubPr } from "./git-gh.ts";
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

/** Archives a session workspace via its parent workspace's Move tick. */
async function archiveSessionWorkspace(session: WorkspaceId, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
	const own = await ctx.get(Workspace, { workspace: session });
	try {
		const { parent } = own.info.value;
		if (parent === null) {
			throw new Error(`Session ${session} has no parent workspace and cannot be archived.`);
		}
		const above = await ctx.get(Workspace, { workspace: parent });
		try {
			const move = withTicks(above, "move");
			if (!move) throw new Error("Missing move permission on parent workspace.");
			await move.archiveWorkspace({ workspace: session, archived: true }, ctx);
		} finally {
			above.release();
		}
	} finally {
		own.release();
	}
}

export default defineFacet((host) => {
	serveSelections(host, [AllAgentSessions]);

	const statusCache = new Map<string, CacheEntry>();

	thingServer(host, SettleConfigKind, {
		values: [
			LinearApiKey,
			LinearConfigured,
			ModeValue,
			ResolveWorktreeOnAuto,
			DeleteBranchOnAuto,
			SettleOnPrClosed,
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
			const pollIntervalSec = PollIntervalSec.at(self, thing);
			const recentSettled = RecentSettled.at(self, thing);

			async function inspectOne(
				args: {
					session: string;
					sessionName?: string;
					folder?: string;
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
				const cacheKey = `${args.session}::${folder}::${sessionName}::${includePrClosed ? "1" : "0"}::${linearConfigured.value.value ? "1" : "0"}`;
				const now = Date.now();
				if (!args.forceRefresh) {
					const cached = statusCache.get(cacheKey);
					if (cached && cached.expiresAt > now) {
						return cached.status;
					}
				}

				try {
					const git = folder !== "" ? await inspectGitFolder(folder) : { ...EMPTY_GIT };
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
								};

					const reasons: string[] = [];
					if (pr.found && pr.merged) {
						reasons.push(`PR #${pr.number} merged`);
					} else if (pr.found && pr.closed && includePrClosed) {
						reasons.push(`PR #${pr.number} closed`);
					}
					if (linear.found && linear.closed) {
						reasons.push(`${linear.identifier} ${linear.stateName || linear.stateType}`);
					}

					const status: SessionSettleStatus = {
						session: args.session,
						sessionName,
						folder,
						checkedAt: now,
						settled: reasons.length > 0,
						reasons,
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

				const cleanup =
					args.removeWorktree || args.deleteBranch
						? await cleanupGitForSession({
								git,
								removeWorktree: args.removeWorktree,
								deleteBranch: args.deleteBranch,
								forceClean: args.forceClean,
								prMerged: pr.merged,
							})
						: { worktreeRemoved: false, branchDeleted: false, warnings: [] };

				await archiveSessionWorkspace(args.session as WorkspaceId, ctx);

				for (const key of statusCache.keys()) {
					if (key.startsWith(`${args.session}::`)) statusCache.delete(key);
				}

				const entry: SettledLogEntry = {
					session: args.session,
					sessionName: sessionName || args.session,
					reason: args.reason || "Settled manually",
					worktreeRemoved: cleanup.worktreeRemoved,
					branchDeleted: cleanup.branchDeleted,
					mode: args.triggerMode,
					settledAt: Date.now(),
				};

				await recentSettled.update((prev) => [entry, ...prev].slice(0, MAX_HISTORY), ctx);

				const parts = ["Session archived"];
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
										...(forceRefresh === undefined ? {} : { forceRefresh }),
									},
									ctx,
								),
							})),
						);
						inspected.push(...results);
					}

					for (const { item, status } of inspected) {
						if (isAuto && status.settled && item.working !== true) {
							try {
								const { entry } = await doSettle(
									{
										session: status.session,
										sessionName: status.sessionName,
										folder: status.folder,
										removeWorktree: resolveWorktreeOnAuto.value.value,
										deleteBranch: deleteBranchOnAuto.value.value,
										forceClean: false,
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
