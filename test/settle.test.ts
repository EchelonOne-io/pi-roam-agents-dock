import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { cleanupGitForSession, inspectGitFolder } from "../git-gh.ts";
import { extractLinearIdentifier, fetchLinearIssueStatus } from "../linear.ts";

const execFileAsync = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
	const { stdout } = await execFileAsync("git", args, { cwd });
	return stdout.trim();
}

describe("extractLinearIdentifier", () => {
	it("extracts identifiers from branch names and session titles", () => {
		assert.equal(extractLinearIdentifier("eng-42-fix-login"), "ENG-42");
		assert.equal(extractLinearIdentifier("feat/PLAT-109-oauth-flow"), "PLAT-109");
		assert.equal(extractLinearIdentifier("main", "Work on CORE-7: cache invalidation"), "CORE-7");
		assert.equal(extractLinearIdentifier("main", "Refactor header"), null);
	});
});

describe("fetchLinearIssueStatus", () => {
	it("marks completed and canceled issues as closed", async () => {
		const mockFetch = (async () =>
			new Response(
				JSON.stringify({
					data: {
						issue: {
							id: "issue-1",
							identifier: "ENG-42",
							title: "Fix login timeout",
							url: "https://linear.app/acme/issue/ENG-42",
							state: { name: "Done", type: "completed" },
						},
					},
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			)) as unknown as typeof fetch;

		const res = await fetchLinearIssueStatus("lin_api_test", "eng-42", mockFetch);
		assert.equal(res.found, true);
		assert.equal(res.identifier, "ENG-42");
		assert.equal(res.closed, true);
		assert.equal(res.stateType, "completed");
	});

	it("marks in-progress issues as not closed", async () => {
		const mockFetch = (async () =>
			new Response(
				JSON.stringify({
					data: {
						issue: {
							id: "issue-2",
							identifier: "ENG-43",
							title: "Build settle plugin",
							url: "https://linear.app/acme/issue/ENG-43",
							state: { name: "In Progress", type: "started" },
						},
					},
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			)) as unknown as typeof fetch;

		const res = await fetchLinearIssueStatus("lin_api_test", "ENG-43", mockFetch);
		assert.equal(res.found, true);
		assert.equal(res.closed, false);
	});
});

describe("inspectGitFolder & cleanupGitForSession", () => {
	it("inspects a linked worktree and cleans up worktree + feature branch", async () => {
		const base = realpathSync(mkdtempSync(path.join(tmpdir(), "pi-roam-settle-test-")));
		const mainRepo = path.join(base, "repo");
		const wtDir = path.join(base, "repo-wt");

		try {
			await execFileAsync("git", ["init", "-b", "main", mainRepo]);
			await git(["config", "user.email", "test@example.com"], mainRepo);
			await git(["config", "user.name", "Test User"], mainRepo);
			writeFileSync(path.join(mainRepo, "README.md"), "# test\n");
			await git(["add", "README.md"], mainRepo);
			await git(["commit", "-m", "init"], mainRepo);

			// Create linked worktree on a feature branch
			await git(["worktree", "add", "-b", "eng-99-feature", wtDir], mainRepo);

			const wtInfo = await inspectGitFolder(wtDir);
			assert.equal(wtInfo.isGitRepo, true);
			assert.equal(wtInfo.isWorktree, true);
			assert.equal(wtInfo.branch, "eng-99-feature");
			assert.equal(wtInfo.isDefaultBranch, false);
			assert.equal(wtInfo.mainRepoRoot, mainRepo);
			assert.equal(wtInfo.dirtyCount, 0);

			// Dirty the worktree and verify non-forced cleanup refuses to delete
			writeFileSync(path.join(wtDir, "uncommitted.txt"), "dirty\n");
			const dirtyInfo = await inspectGitFolder(wtDir);
			assert.equal(dirtyInfo.dirtyCount, 1);

			const skipped = await cleanupGitForSession({
				git: dirtyInfo,
				removeWorktree: true,
				deleteBranch: true,
				forceClean: false,
				prMerged: true,
			});
			assert.equal(skipped.worktreeRemoved, false);
			assert.equal(skipped.branchDeleted, false);
			assert.ok(skipped.warnings.length > 0);
			assert.equal(existsSync(wtDir), true);

			// Now force clean and verify worktree + branch are both removed
			const cleaned = await cleanupGitForSession({
				git: dirtyInfo,
				removeWorktree: true,
				deleteBranch: true,
				forceClean: true,
				prMerged: true,
			});
			assert.equal(cleaned.worktreeRemoved, true);
			assert.equal(cleaned.branchDeleted, true);
			assert.equal(existsSync(wtDir), false);

			const branches = await git(["branch", "--list", "eng-99-feature"], mainRepo);
			assert.equal(branches, "");
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});
});
