// Pure session-grouping and provider-label helpers for Agents Dock.

import type { SelectionRow, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { markOf } from "@earendil-works/pi-roam/v1/web/sessions";

export type SessionListRow = SelectionRow<WorkspaceId>;

export type GroupedSessions = {
	readonly working: readonly SessionListRow[];
	readonly done: readonly SessionListRow[];
	readonly failed: readonly SessionListRow[];
	readonly idle: readonly SessionListRow[];
	readonly total: number;
};

/** Partition sessions into Working, Done (unread), Failed, and Idle. */
export function groupSessions(rows: readonly SessionListRow[]): GroupedSessions {
	const working: SessionListRow[] = [];
	const done: SessionListRow[] = [];
	const failed: SessionListRow[] = [];
	const idle: SessionListRow[] = [];
	for (const row of rows) {
		const status = markOf(row);
		if (status === "working") working.push(row);
		else if (status === "unread") done.push(row);
		else if (status === "failed") failed.push(row);
		else idle.push(row);
	}
	return { working, done, failed, idle, total: rows.length };
}

/**
 * Derive a short, scannable provider/family label (e.g. "Claude", "Gemini", "OpenAI") from a model id and optional
 * provider thing name. Handles vendor-prefixed ids like "anthropic/claude-sonnet-4" or "google/gemini-2.5-pro".
 */
export function formatProviderLabel(modelId: string | undefined, providerName?: string): string | undefined {
	if (modelId) {
		const lower = modelId.toLowerCase();
		const tail = lower.includes("/") ? (lower.split("/").pop() ?? lower) : lower;
		if (tail.startsWith("claude") || lower.startsWith("anthropic/")) return "Claude";
		if (tail.startsWith("gemini") || lower.startsWith("google/")) return "Gemini";
		if (tail.includes("codex")) return "Codex";
		if (/^(gpt|o1|o3|o4|chatgpt)/.test(tail) || lower.startsWith("openai/")) return "OpenAI";
		if (tail.startsWith("deepseek")) return "DeepSeek";
		if (tail.startsWith("grok") || lower.startsWith("x-ai/")) return "Grok";
		if (tail.startsWith("mistral") || tail.startsWith("devstral") || tail.startsWith("codestral")) return "Mistral";
		if (tail.startsWith("qwen")) return "Qwen";
		if (tail.startsWith("llama") || lower.startsWith("meta-llama/")) return "Llama";
		if (tail.startsWith("kimi") || tail.startsWith("moonshot")) return "Kimi";
		if (tail.startsWith("glm")) return "GLM";
	}
	return providerName?.trim() || undefined;
}
