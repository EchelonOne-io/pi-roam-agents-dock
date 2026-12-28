// Server-side git, worktree, and GitHub CLI (`gh`) inspection + cleanup helpers.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { GitRepoStatus, PrStatus } from "./contract.ts";

const execFileAsync = promisify(execFile);

export const EMPTY_GIT: GitRepoStatus = {
	isGitRepo: false,
	repoRoot: "",
	mainRepoRoot: "",
	branch: "",
	defaultBranch: "",
	isWorktree: false,
	isDefaultBranch: false,
	dirtyCount: 0,
};

export const EMPTY_PR: PrStatus = {
	found: false,
	number: 0,
	state: "",
	title: "",
	url: "",
	merged: false,
	closed: false,
};

const DEFAULT_BRANCH_NAMES = new Set(["main", "master", "develop", "dev", "trunk"]);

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

	const defaultBranch = await detectDefaultBranch(mainRepoRoot);
	const isDefaultBranch = branch === "" || branch === defaultBranch || DEFAULT_BRANCH_NAMES.has(branch);

	return {
		isGitRepo: true,
		repoRoot,
		mainRepoRoot,
		branch,
		defaultBranch,
		isWorktree,
		isDefaultBranch,
		dirtyCount,
	};
}

type GhPrRow = {
	number?: number;
	state?: string;
	title?: string;
	url?: string;
	mergedAt?: string | null;
	closedAt?: string | null;
};

/** Checks GitHub PR status for `branch` inside `repoRoot` using `gh`. */
export async function inspectGitHubPr(repoRoot: string, branch: string, isDefaultBranch: boolean): Promise<PrStatus> {
	if (repoRoot === "" || branch === "" || isDefaultBranch) {
		return { ...EMPTY_PR };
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
				"number,state,title,url,mergedAt,closedAt",
				"--limit",
				"5",
			],
			repoRoot,
			12_000,
		);
		const parsed = JSON.parse(raw) as GhPrRow[];
		if (!Array.isArray(parsed) || parsed.length === 0) {
			return { ...EMPTY_PR };
		}
		// Prefer an OPEN PR first (don't report merged if a newer PR is open), then MERGED, then CLOSED.
		const chosen =
			parsed.find((item) => item.state === "OPEN") ??
			parsed.find((item) => item.state === "MERGED" || Boolean(item.mergedAt)) ??
			parsed[0];
		if (!chosen || typeof chosen.number !== "number") {
			return { ...EMPTY_PR };
		}
		const state = (chosen.state ?? "").toUpperCase();
		const merged = state === "MERGED" || Boolean(chosen.mergedAt);
		const closed = state === "CLOSED" && !merged;
		return {
			found: true,
			number: chosen.number,
			state,
			title: chosen.title ?? "",
			url: chosen.url ?? "",
			merged,
			closed,
		};
	} catch {
		return { ...EMPTY_PR };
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
