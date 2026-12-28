// Unit tests for session grouping in Agents Dock.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { EpochMs, SelectionRow, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ReadAt, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { formatProviderLabel, groupSessions } from "../grouping.ts";

type SessionRow = SelectionRow<WorkspaceId>;

function makeRow(
	id: string,
	overrides: Partial<Pick<SessionRow, "attention" | "summary" | "marks" | "name" | "touchedAt">> = {},
): SessionRow {
	return {
		row: id as WorkspaceId,
		parent: "parent-1" as WorkspaceId,
		kind: SessionWorkspace.name,
		name: overrides.name ?? id,
		touchedAt: (overrides.touchedAt ?? 1000) as EpochMs,
		attention: overrides.attention ?? "none",
		summary: overrides.summary ?? null,
		marks: overrides.marks ?? {},
	} as SessionRow;
}

it("groups working, done (unread), failed, and idle sessions", () => {
	const rows: SessionRow[] = [
		makeRow("s-working", { attention: "working" }),
		makeRow("s-done", {
			attention: "none",
			summary: { answeredAt: 2000 },
			marks: { [ReadAt.name]: 1000 },
		}),
		makeRow("s-failed", { attention: "failed", summary: { reason: "timeout" } }),
		makeRow("s-idle-read", {
			attention: "none",
			summary: { answeredAt: 1000 },
			marks: { [ReadAt.name]: 2000 },
		}),
		makeRow("s-idle-fresh", { attention: "none" }),
	];

	const grouped = groupSessions(rows);
	assert.equal(grouped.total, 5);
	assert.deepEqual(
		grouped.working.map((r) => r.row),
		["s-working"],
	);
	assert.deepEqual(
		grouped.done.map((r) => r.row),
		["s-done"],
	);
	assert.deepEqual(
		grouped.failed.map((r) => r.row),
		["s-failed"],
	);
	assert.deepEqual(
		grouped.idle.map((r) => r.row),
		["s-idle-read", "s-idle-fresh"],
	);
});

it("handles empty list cleanly", () => {
	const grouped = groupSessions([]);
	assert.equal(grouped.total, 0);
	assert.equal(grouped.working.length, 0);
	assert.equal(grouped.done.length, 0);
	assert.equal(grouped.failed.length, 0);
	assert.equal(grouped.idle.length, 0);
});

it("formats provider labels from model ids and fallback names", () => {
	assert.equal(formatProviderLabel("claude-sonnet-4-5"), "Claude");
	assert.equal(formatProviderLabel("anthropic/claude-opus-4-6"), "Claude");
	assert.equal(formatProviderLabel("gemini-2.5-pro"), "Gemini");
	assert.equal(formatProviderLabel("google/gemini-3.1-pro-preview"), "Gemini");
	assert.equal(formatProviderLabel("gpt-5"), "OpenAI");
	assert.equal(formatProviderLabel("gpt-5.3-codex"), "Codex");
	assert.equal(formatProviderLabel("o3-mini"), "OpenAI");
	assert.equal(formatProviderLabel("deepseek-r1"), "DeepSeek");
	assert.equal(formatProviderLabel("custom-model", "Radius"), "Radius");
	assert.equal(formatProviderLabel(undefined, "Anthropic"), "Anthropic");
	assert.equal(formatProviderLabel(undefined, undefined), undefined);
});
