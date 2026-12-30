// Shared contract for Agents Dock + Settle: live Selection of non-archived sessions and Settle config singleton.

import {
	arr,
	bool,
	editor,
	int,
	lit,
	method,
	nul,
	obj,
	opt,
	participant,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { messages } from "./messages.ts";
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

/** How settled sessions are handled: 1-click prompt or automatic archiving. */
export const SettleMode = union([lit("one-click"), lit("auto-archive")]);
export type SettleMode = Static<typeof SettleMode>;

/** Whether settling a session archives it (reversible) or deletes it permanently. */
export const SettleAction = union([lit("archive"), lit("delete")]);
export type SettleAction = Static<typeof SettleAction>;

/** Git repository and worktree state for a session's folder. */
export const GitRepoStatus = obj({
	isGitRepo: bool(),
	repoRoot: str(),
	mainRepoRoot: str(),
	branch: str(),
	defaultBranch: str(),
	isWorktree: bool(),
	isDefaultBranch: bool(),
	dirtyCount: int(),
	remoteUrl: str(),
	branchUrl: str(),
	prsUrl: str(),
});
export type GitRepoStatus = Static<typeof GitRepoStatus>;

/** Aggregate rollup status for PR checks. */
export const CheckOverall = union([lit("pass"), lit("fail"), lit("pending"), lit("none")]);
export type CheckOverall = Static<typeof CheckOverall>;

/** Summary of CI checks on a PR. */
export const PrChecksSummary = obj({
	overall: CheckOverall,
	total: int(),
	passed: int(),
	failed: int(),
	pending: int(),
});
export type PrChecksSummary = Static<typeof PrChecksSummary>;

/** GitHub pull request state for a branch (via `gh`). */
export const PrStatus = obj({
	found: bool(),
	number: int(),
	state: str(),
	isDraft: bool(),
	title: str(),
	url: str(),
	checksUrl: str(),
	merged: bool(),
	closed: bool(),
	mergedAt: str(),
	closedAt: str(),
	checks: PrChecksSummary,
});
export type PrStatus = Static<typeof PrStatus>;

/** Linear issue state for an issue identifier found in branch or session name. */
export const LinearIssueStatus = obj({
	found: bool(),
	identifier: str(),
	title: str(),
	url: str(),
	stateName: str(),
	stateType: str(),
	closed: bool(),
	closedAt: str(),
});
export type LinearIssueStatus = Static<typeof LinearIssueStatus>;

/** Full settle inspection result for a session. */
export const SessionSettleStatus = obj({
	session: str(),
	sessionName: str(),
	folder: str(),
	checkedAt: int(),
	settled: bool(),
	reasons: arr(str()),
	sharedWorktreeCount: int(),
	git: GitRepoStatus,
	pr: PrStatus,
	linear: LinearIssueStatus,
	error: str(),
});
export type SessionSettleStatus = Static<typeof SessionSettleStatus>;

/** Result of settling (archiving + optional git cleanup) a session. */
export const SettleResult = obj({
	archived: bool(),
	worktreeRemoved: bool(),
	branchDeleted: bool(),
	warnings: arr(str()),
	summary: str(),
});
export type SettleResult = Static<typeof SettleResult>;

/** Audit entry recorded when a session is settled. */
export const SettledLogEntry = obj({
	session: str(),
	sessionName: str(),
	reason: str(),
	worktreeRemoved: bool(),
	branchDeleted: bool(),
	mode: SettleMode,
	settledAt: int(),
});
export type SettledLogEntry = Static<typeof SettledLogEntry>;

/** Input descriptor for a session to scan. */
export const SessionScanInput = obj({
	session: str({ min: 1, max: 200 }),
	sessionName: str({ max: 300 }),
	folder: opt(str({ max: 2000 })),
	working: opt(bool()),
	touchedAt: opt(int()),
});
export type SessionScanInput = Static<typeof SessionScanInput>;

/** Response from scanning live sessions (optionally auto-archiving eligible ones). */
export const ScanResult = obj({
	statuses: arr(SessionSettleStatus),
	autoSettled: arr(SettledLogEntry),
});
export type ScanResult = Static<typeof ScanResult>;

/** Seeded singleton in Pi holding Settle configuration, private Linear key, and settle actions. */
export const SettleConfigKind = agentsDockPlugin.thing("settle-config", {
	version: 1,
	state: {
		mode: SettleMode,
		resolveWorktreeOnAuto: bool(),
		deleteBranchOnAuto: bool(),
		settleOnPrClosed: bool(),
		inactivityDays: int(),
		inactivityAction: SettleAction,
		keepOpenPrs: bool(),
		pollIntervalSec: int(),
		linearConfigured: bool(),
		recentSettled: arr(SettledLogEntry),
	},
	methods: {
		/** Updates Settle preferences. */
		updateSettings: method(
			obj({
				mode: opt(SettleMode),
				resolveWorktreeOnAuto: opt(bool()),
				deleteBranchOnAuto: opt(bool()),
				settleOnPrClosed: opt(bool()),
				inactivityDays: opt(int()),
				inactivityAction: opt(SettleAction),
				keepOpenPrs: opt(bool()),
				pollIntervalSec: opt(int()),
			}),
			nul(),
		),
		/** Saves a Linear personal API key on the server (never exposed to the browser). */
		setLinearApiKey: method(obj({ apiKey: str({ min: 1, max: 500 }) }), nul()),
		/** Clears the stored Linear personal API key. */
		clearLinearApiKey: method(undefined, nul()),
		/** Inspects a single session's git, PR, and Linear issue status. */
		inspectSession: method(
			obj({
				session: str({ min: 1, max: 200 }),
				sessionName: opt(str({ max: 300 })),
				folder: opt(str({ max: 2000 })),
				touchedAt: opt(int()),
				forceRefresh: opt(bool()),
			}),
			SessionSettleStatus,
		),
		/** Scans a batch of live sessions and optionally auto-archives settled idle sessions when in auto-archive mode. */
		scanSessions: method(
			obj({
				sessions: arr(SessionScanInput),
				forceRefresh: opt(bool()),
				allowAutoArchive: opt(bool()),
			}),
			ScanResult,
		),
		/** Settles a session: optionally removes its git worktree/branch and archives the session workspace. */
		settleSession: method(
			obj({
				session: str({ min: 1, max: 200 }),
				sessionName: opt(str({ max: 300 })),
				folder: opt(str({ max: 2000 })),
				removeWorktree: opt(bool()),
				deleteBranch: opt(bool()),
				forceClean: opt(bool()),
				action: opt(SettleAction),
				reason: opt(str({ max: 500 })),
			}),
			SettleResult,
		),
		/** Clears the recently settled history log. */
		clearHistory: method(undefined, nul()),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: [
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
				"inspectSession",
			],
			atLeast: viewer,
		},
		act: {
			label: messages.message("tickAct"),
			gives: ["read", "scanSessions", "settleSession"],
			atLeast: participant,
		},
		configure: {
			label: messages.message("tickConfigure"),
			gives: ["act", "updateSettings", "setLinearApiKey", "clearLinearApiKey", "clearHistory"],
			atLeast: editor,
		},
	},
	seed: { name: "Settle", input: {} },
});
