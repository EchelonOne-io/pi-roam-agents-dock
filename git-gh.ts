// Server-side git, worktree, and GitHub CLI (`gh`) inspection + cleanup helpers.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { CheckOverall, GitRepoStatus, PrChecksSummary, PrStatus } from "./contract.ts";

const execFileAsync = promisify(execFile);

export const EMPTY_CHECKS: PrChecksSummary = {
	overall: "none",
	total: 0,
	passed: 0,
	failed: 0,
	pending: 0,
};

export const EMPTY_GIT: GitRepoStatus = {
	isGitRepo: false,
	repoRoot: "",
	mainRepoRoot: "",
	branch: "",
	defaultBranch: "",
	isWorktree: false,
	isDefaultBranch: false,
	dirtyCount: 0,
	remoteUrl: "",
	branchUrl: "",
	prsUrl: "",
};

export const EMPTY_PR: PrStatus = {
	found: false,
	number: 0,
	state: "",
	isDraft: false,
	title: "",
	url: "",
	checksUrl: "",
	merged: false,
	closed: false,
	mergedAt: "",
	closedAt: "",
	checks: { ...EMPTY_CHECKS },
};

/**
 * Grace window (5 min) after a PR merges or Linear issue closes so a final assistant reply
 * ("PR merged! Monitor the deploy...") doesn't make the session look "resumed after merge".
 */
const POST_TERMINAL_GRACE_MS = 5 * 60_000;

/**
 * Returns true if a terminal event (`mergedAt` / `closedAt`) should settle a session whose last activity
 * was `touchedAtMs`. If the user resumed the session well after the PR/issue closed (or started a brand-new
 * session on an already-merged branch), returns false.
 */
export function isTerminalAfterAnchor(terminalIso: string, touchedAtMs?: number): boolean {
	if (!touchedAtMs || touchedAtMs <= 0) return true;
	if (!terminalIso) return true;
	const terminalMs = Date.parse(terminalIso);
	if (Number.isNaN(terminalMs)) return true;
	return terminalMs + POST_TERMINAL_GRACE_MS >= touchedAtMs;
}

const DAY_MS = 24 * 60 * 60_000;

/** Returns the number of inactive days if `touchedAtMs` exceeds `inactivityDays`, else null. */
export function inactiveDaysPastThreshold(
	touchedAtMs: number | undefined,
	inactivityDays: number,
	nowMs: number,
): number | null {
	if (inactivityDays <= 0 || !touchedAtMs || touchedAtMs <= 0) return null;
	const elapsed = nowMs - touchedAtMs;
	if (elapsed < inactivityDays * DAY_MS) return null;
	return Math.floor(elapsed / DAY_MS);
}

/**
 * Counts how many other active sessions share the same linked worktree path (`repoRoot`),
 * matching T3 Code's `worktreeUsedByOtherThread` guard.
 */
export function countOtherSessionsInWorktree(
	session: string,
	repoRoot: string,
	isWorktree: boolean,
	activeRepoRoots: ReadonlyMap<string, string>,
): number {
	if (!isWorktree || repoRoot === "") return 0;
	let count = 0;
	for (const [otherSession, otherRoot] of activeRepoRoots) {
		if (otherSession !== session && otherRoot === repoRoot) {
			count++;
		}
	}
	return count;
}

const DEFAULT_BRANCH_NAMES = new Set(["main", "master", "develop", "dev", "trunk"]);
const PASS_CONCLUSIONS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const FAIL_CONCLUSIONS = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);

/** Normalizes a GitHub SSH or HTTPS git remote URL to `https://<host>/<owner>/<repo>`. */
export function parseGitHubRepoUrl(rawRemote: string): string {
	const trimmed = rawRemote.trim();
	if (trimmed === "") return "";

	const scpMatch = /^[^@\s]+@([^:\s/]+):([^/\s]+)\/([^\s]+)$/.exec(trimmed);
	if (scpMatch) {
		const host = scpMatch[1]!.toLowerCase();
		const owner = scpMatch[2]!;
		const repo = scpMatch[3]!.replace(/\.git$/i, "").replace(/\/+$/, "");
		if (!host.includes("github") || repo === "") return "";
		return `https://${host}/${owner}/${repo}`;
	}

	try {
		const parsed = new URL(trimmed);
		const host = parsed.hostname.toLowerCase();
		if (!host.includes("github")) return "";
		const segments = parsed.pathname
			.replace(/^\/+/, "")
			.replace(/\/+$/, "")
			.split("/")
			.filter((s) => s !== "");
		if (segments.length < 2) return "";
		const owner = segments[0]!;
		const repo = segments[1]!.replace(/\.git$/i, "");
		if (repo === "") return "";
		return `https://${host}/${owner}/${repo}`;
	} catch {
		return "";
	}
}

export function buildBranchUrl(repoUrl: string, branch: string): string {
	if (repoUrl === "" || branch === "") return "";
	const encoded = branch
		.split("/")
		.map((part) => encodeURIComponent(part))
		.join("/");
	return `${repoUrl}/tree/${encoded}`;
}

export function buildBranchPrsUrl(repoUrl: string, branch: string, isDefaultBranch: boolean): string {
	if (repoUrl === "") return "";
	if (branch === "" || isDefaultBranch) return `${repoUrl}/pulls`;
	return `${repoUrl}/pulls?q=${encodeURIComponent(`head:${branch}`)}`;
}

export type RawStatusCheckItem = {
	__typename?: string;
	name?: string;
	status?: string;
	conclusion?: string | null;
	context?: string;
	state?: string;
};

export function summarizeStatusChecks(rollup: readonly RawStatusCheckItem[] | null | undefined): PrChecksSummary {
	if (!Array.isArray(rollup) || rollup.length === 0) {
		return { ...EMPTY_CHECKS };
	}

	let passed = 0;
	let failed = 0;
	let pending = 0;

	for (const entry of rollup) {
		if (!entry || typeof entry !== "object") continue;
		const isStatusContext =
			entry.__typename === "StatusContext" || (entry.context !== undefined && entry.status === undefined);

		if (isStatusContext) {
			const s = (entry.state ?? "").toUpperCase();
			if (s === "SUCCESS") passed += 1;
			else if (s === "FAILURE" || s === "ERROR") failed += 1;
			else pending += 1;
		} else {
			const status = (entry.status ?? "").toUpperCase();
			const conclusion = (entry.conclusion ?? "").toUpperCase();
			if (status === "COMPLETED") {
				if (PASS_CONCLUSIONS.has(conclusion)) passed += 1;
				else if (FAIL_CONCLUSIONS.has(conclusion)) failed += 1;
				else pending += 1;
			} else {
				pending += 1;
			}
		}
	}

	const total = passed + failed + pending;
	let overall: CheckOverall = "none";
	if (total > 0) {
		if (failed > 0) overall = "fail";
		else if (pending > 0) overall = "pending";
		else overall = "pass";
	}
	return { overall, total, passed, failed, pending };
}

async function detectGitHubRemoteUrl(repoRoot: string): Promise<string> {
	try {
		const originUrl = await runCmd("git", ["remote", "get-url", "origin"], repoRoot);
		const parsed = parseGitHubRepoUrl(originUrl);
		if (parsed !== "") return parsed;
	} catch {
		// try any other remote
	}
	try {
		const remotes = await runCmd("git", ["remote"], repoRoot);
		for (const name of remotes.split("\n").map((r) => r.trim())) {
			if (name === "" || name === "origin") continue;
			try {
				const url = await runCmd("git", ["remote", "get-url", name], repoRoot);
				const parsed = parseGitHubRepoUrl(url);
				if (parsed !== "") return parsed;
			} catch {
				// continue
			}
		}
	} catch {
		// ignore
	}
	return "";
}

async function runCmd(cmd: string, args: string[], cwd: string, timeout = 15_000): Promise<string> {
	const { stdout } = await execFileAsync(cmd, args, {
		cwd,
		timeout,
		maxBuffer: 1024 * 1024,
	});
	return stdout.trim();
}

async function detectDefaultBranch(repoRoot: string): Promise<string> {
	try {
		const ref = await runCmd("git", ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], repoRoot);
		if (ref.startsWith("refs/remotes/origin/")) {
			return ref.slice("refs/remotes/origin/".length);
		}
	} catch {
		// Fallback to checking common local branch names.
	}
	for (const candidate of ["main", "master"]) {
		try {
			await runCmd("git", ["show-ref", "--verify", "--quiet", `refs/heads/${candidate}`], repoRoot);
			return candidate;
		} catch {
			// continue
		}
	}
	return "main";
}

/** Inspects a folder's git repo, branch, worktree status, and dirty file count. */
export async function inspectGitFolder(folder: string): Promise<GitRepoStatus> {
	const trimmed = folder.trim();
	if (trimmed === "" || !existsSync(trimmed)) return { ...EMPTY_GIT };

	let repoRoot: string;
	try {
		repoRoot = await runCmd("git", ["rev-parse", "--show-toplevel"], trimmed);
	} catch {
		return { ...EMPTY_GIT };
	}

	let branch = "";
	try {
		branch = await runCmd("git", ["rev-parse", "--abbrev-ref", "HEAD"], repoRoot);
		if (branch === "HEAD") branch = "";
	} catch {
		branch = "";
	}

	let gitDir = "";
	let commonDir = "";
	try {
		const rawGitDir = await runCmd("git", ["rev-parse", "--git-dir"], repoRoot);
		const rawCommonDir = await runCmd("git", ["rev-parse", "--git-common-dir"], repoRoot);
		gitDir = path.resolve(repoRoot, rawGitDir);
		commonDir = path.resolve(repoRoot, rawCommonDir);
	} catch {
		// keep empty
	}

	const isWorktree = gitDir !== "" && commonDir !== "" && gitDir !== commonDir;
	// For a linked worktree, commonDir is `<mainRepo>/.git` so its parent is the main repo root.
	const mainRepoRoot = isWorktree && path.basename(commonDir) === ".git" ? path.dirname(commonDir) : repoRoot;

	let dirtyCount = 0;
	try {
		const status = await runCmd("git", ["status", "--porcelain"], repoRoot);
		dirtyCount = status === "" ? 0 : status.split("\n").filter((line) => line.trim() !== "").length;
	} catch {
		dirtyCount = 0;
	}

	const [defaultBranch, remoteUrl] = await Promise.all([
		detectDefaultBranch(mainRepoRoot),
		detectGitHubRemoteUrl(mainRepoRoot),
	]);
	const isDefaultBranch = branch === "" || branch === defaultBranch || DEFAULT_BRANCH_NAMES.has(branch);
	const branchUrl = buildBranchUrl(remoteUrl, branch);
	const prsUrl = buildBranchPrsUrl(remoteUrl, branch, isDefaultBranch);

	return {
		isGitRepo: true,
		repoRoot,
		mainRepoRoot,
		branch,
		defaultBranch,
		isWorktree,
		isDefaultBranch,
		dirtyCount,
		remoteUrl,
		branchUrl,
		prsUrl,
	};
}

type GhPrRow = {
	number?: number;
	state?: string;
	isDraft?: boolean;
	title?: string;
	url?: string;
	mergedAt?: string | null;
	closedAt?: string | null;
	statusCheckRollup?: RawStatusCheckItem[];
};

/** Checks GitHub PR status for `branch` inside `repoRoot` using `gh`. */
export async function inspectGitHubPr(repoRoot: string, branch: string, isDefaultBranch: boolean): Promise<PrStatus> {
	if (repoRoot === "" || branch === "" || isDefaultBranch) {
		return { ...EMPTY_PR, checks: { ...EMPTY_CHECKS } };
	}

	try {
		const raw = await runCmd(
			"gh",
			[
				"pr",
				"list",
				"--head",
				branch,
				"--state",
				"all",
				"--json",
				"number,state,isDraft,title,url,mergedAt,closedAt,statusCheckRollup",
				"--limit",
				"5",
			],
			repoRoot,
			12_000,
		);
		const parsed = JSON.parse(raw) as GhPrRow[];
		if (!Array.isArray(parsed) || parsed.length === 0) {
			return { ...EMPTY_PR, checks: { ...EMPTY_CHECKS } };
		}
		// Prefer an OPEN PR first (don't report merged if a newer PR is open), then MERGED, then CLOSED.
		const chosen =
			parsed.find((item) => item.state === "OPEN") ??
			parsed.find((item) => item.state === "MERGED" || Boolean(item.mergedAt)) ??
			parsed[0];
		if (!chosen || typeof chosen.number !== "number") {
			return { ...EMPTY_PR, checks: { ...EMPTY_CHECKS } };
		}
		const state = (chosen.state ?? "").toUpperCase();
		const merged = state === "MERGED" || Boolean(chosen.mergedAt);
		const closed = state === "CLOSED" && !merged;
		const url = chosen.url ?? "";
		return {
			found: true,
			number: chosen.number,
			state,
			isDraft: Boolean(chosen.isDraft),
			title: chosen.title ?? "",
			url,
			checksUrl: url ? `${url}/checks` : "",
			merged,
			closed,
			mergedAt: chosen.mergedAt ?? "",
			closedAt: chosen.closedAt ?? "",
			checks: summarizeStatusChecks(chosen.statusCheckRollup),
		};
	} catch {
		return { ...EMPTY_PR, checks: { ...EMPTY_CHECKS } };
	}
}

export type CleanupOutcome = {
	worktreeRemoved: boolean;
	branchDeleted: boolean;
	warnings: string[];
};

/**
 * Resolves (removes) a git worktree and/or deletes a local feature branch safely.
 * Never removes the main repo checkout and never deletes default branches (`main`/`master`).
 */
export async function cleanupGitForSession(opts: {
	git: GitRepoStatus;
	removeWorktree: boolean;
	deleteBranch: boolean;
	forceClean: boolean;
	prMerged: boolean;
}): Promise<CleanupOutcome> {
	const { git, removeWorktree, deleteBranch, forceClean, prMerged } = opts;
	const warnings: string[] = [];
	let worktreeRemoved = false;
	let branchDeleted = false;

	if (!git.isGitRepo) {
		return { worktreeRemoved, branchDeleted, warnings };
	}

	if (removeWorktree) {
		if (!git.isWorktree) {
			warnings.push("Folder is the main repository checkout, not a linked worktree; skipped worktree removal.");
		} else if (git.dirtyCount > 0 && !forceClean) {
			warnings.push(`Skipped worktree removal: ${git.dirtyCount} uncommitted changes present.`);
		} else {
			try {
				const args = ["worktree", "remove"];
				if (forceClean) args.push("--force");
				args.push(git.repoRoot);
				await runCmd("git", args, git.mainRepoRoot, 20_000);
				await runCmd("git", ["worktree", "prune"], git.mainRepoRoot, 10_000).catch(() => {});
				worktreeRemoved = true;
			} catch (err) {
				warnings.push(`Could not remove worktree: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
	}

	if (deleteBranch) {
		if (git.isDefaultBranch || git.branch === "") {
			warnings.push(`Skipped deleting default branch (${git.branch || "HEAD"}).`);
		} else if (git.isWorktree && !worktreeRemoved) {
			warnings.push(`Skipped deleting branch ${git.branch} because its worktree is still checked out.`);
		} else {
			try {
				// If we are in the main repo (not a worktree) on this branch, switch to the default branch first.
				if (!git.isWorktree) {
					if (git.dirtyCount > 0 && !forceClean) {
						warnings.push(
							`Skipped deleting branch ${git.branch}: ${git.dirtyCount} uncommitted changes present.`,
						);
						return { worktreeRemoved, branchDeleted, warnings };
					}
					await runCmd("git", ["checkout", git.defaultBranch], git.mainRepoRoot, 15_000);
				}
				// Use -D when PR was squash-merged on GitHub or forceClean is requested; otherwise -d.
				const flag = forceClean || prMerged ? "-D" : "-d";
				await runCmd("git", ["branch", flag, git.branch], git.mainRepoRoot, 15_000);
				branchDeleted = true;
			} catch (err) {
				warnings.push(`Could not delete branch ${git.branch}: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
	}

	return { worktreeRemoved, branchDeleted, warnings };
}
