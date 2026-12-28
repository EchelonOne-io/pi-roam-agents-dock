// Linear GraphQL helper for checking whether an issue referenced by a branch or session is closed.

import type { LinearIssueStatus } from "./contract.ts";

const LINEAR_API_URL = "https://api.linear.app/graphql";

const EMPTY_LINEAR: LinearIssueStatus = {
	found: false,
	identifier: "",
	title: "",
	url: "",
	stateName: "",
	stateType: "",
	closed: false,
	closedAt: "",
};

/**
 * Extracts a Linear issue identifier (e.g. `ENG-123`) from a git branch name or session title.
 * Matches standard Linear team keys (2–10 alphanumeric characters starting with a letter) followed by `-<digits>`.
 */
export function extractLinearIdentifier(...sources: ReadonlyArray<string | undefined>): string | null {
	for (const src of sources) {
		if (!src) continue;
		const match = src.match(/(?:^|[^A-Za-z0-9])([A-Za-z][A-Za-z0-9]{1,9}-\d+)(?:$|[^A-Za-z0-9])/);
		if (match?.[1]) {
			return match[1].toUpperCase();
		}
	}
	return null;
}

const ISSUE_BY_ID_QUERY = `
query SettleLinearIssue($id: String!) {
  issue(id: $id) {
    id
    identifier
    title
    url
    completedAt
    canceledAt
    state {
      name
      type
    }
  }
}
`;

type RawIssueResponse = {
	data?: {
		issue?: {
			id?: string | null;
			identifier?: string | null;
			title?: string | null;
			url?: string | null;
			completedAt?: string | null;
			canceledAt?: string | null;
			state?: { name?: string | null; type?: string | null } | null;
		} | null;
	};
	errors?: Array<{ message?: string }>;
};

/** Fetches a single Linear issue by identifier (e.g. `ENG-123`) and determines whether it is completed/canceled. */
export async function fetchLinearIssueStatus(
	apiKey: string,
	identifier: string,
	fetchImpl: typeof fetch = fetch,
): Promise<LinearIssueStatus> {
	const trimmedKey = apiKey.trim();
	const trimmedId = identifier.trim().toUpperCase();
	if (trimmedKey === "" || trimmedId === "") {
		return { ...EMPTY_LINEAR, identifier: trimmedId };
	}

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 10_000);
	try {
		const res = await fetchImpl(LINEAR_API_URL, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: trimmedKey,
			},
			body: JSON.stringify({
				query: ISSUE_BY_ID_QUERY,
				variables: { id: trimmedId },
			}),
			signal: controller.signal,
		});
		if (!res.ok) {
			return { ...EMPTY_LINEAR, identifier: trimmedId };
		}
		const payload = (await res.json()) as RawIssueResponse;
		const issue = payload.data?.issue;
		if (!issue || !issue.identifier) {
			return { ...EMPTY_LINEAR, identifier: trimmedId };
		}
		const stateType = (issue.state?.type ?? "").toLowerCase();
		const stateName = issue.state?.name ?? "";
		const closed = stateType === "completed" || stateType === "canceled";
		return {
			found: true,
			identifier: issue.identifier,
			title: issue.title ?? "",
			url: issue.url ?? "",
			stateName,
			stateType,
			closed,
			closedAt: issue.completedAt ?? issue.canceledAt ?? "",
		};
	} catch {
		return { ...EMPTY_LINEAR, identifier: trimmedId };
	} finally {
		clearTimeout(timer);
	}
}
