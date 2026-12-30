// Confirmation modal for settling a session: shows PR/Linear status and lets the user resolve git worktree/branch.

import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { ArchiveIcon, CloseIcon, DeleteIcon, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { SessionSettleStatus, SettleAction, SettleResult } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./settle.module.css";
import { useSettleConfig } from "./use-settle-config.ts";

export type SettleModalProps = {
	readonly session: string;
	readonly sessionName: string;
	readonly folder?: string;
	readonly initialStatus?: SessionSettleStatus;
	readonly onClose: () => void;
	readonly onSettled?: (result: SettleResult) => void;
};

export function SettleModal({ session, sessionName, folder, initialStatus, onClose, onSettled }: SettleModalProps) {
	const { t } = useMessages(messages);
	const configHold = useSettleConfig();
	const action = useAction();

	const [status, setStatus] = useState<SessionSettleStatus | null>(initialStatus ?? null);
	const [loading, setLoading] = useState(initialStatus === undefined);
	const [error, setError] = useState("");
	const [settling, setSettling] = useState(false);

	const initialShared = (initialStatus?.sharedWorktreeCount ?? 0) > 0;
	const [removeWorktree, setRemoveWorktree] = useState(
		Boolean(initialStatus?.git.isWorktree && initialStatus.git.dirtyCount === 0 && !initialShared),
	);
	const [deleteBranch, setDeleteBranch] = useState(
		Boolean(
			initialStatus?.git.isGitRepo &&
				!initialStatus.git.isDefaultBranch &&
				initialStatus.git.dirtyCount === 0 &&
				!initialShared,
		),
	);
	const [forceClean, setForceClean] = useState(false);
	const defaultAction: SettleAction =
		initialStatus &&
		initialStatus.reasons.length > 0 &&
		initialStatus.reasons.every((r) => r.startsWith("Inactive ")) &&
		configHold.kind === "ready" &&
		configHold.held.data.inactivityAction === "delete"
			? "delete"
			: "archive";
	const [sessionAction, setSessionAction] = useState<SettleAction>(defaultAction);

	const read = configHold.kind === "ready" ? configHold.held.can.read : undefined;
	const act = configHold.kind === "ready" ? configHold.held.can.act : undefined;

	useEffect(() => {
		if (!read || initialStatus !== undefined) return;
		let cancelled = false;
		setLoading(true);
		void read
			.inspectSession(
				{
					session,
					sessionName,
					...(folder ? { folder } : {}),
					forceRefresh: true,
				},
				BACKGROUND_CONTEXT,
			)
			.then((res) => {
				if (cancelled) return;
				setStatus(res);
				const shared = res.sharedWorktreeCount > 0;
				setRemoveWorktree(res.git.isWorktree && res.git.dirtyCount === 0 && !shared);
				setDeleteBranch(res.git.isGitRepo && !res.git.isDefaultBranch && res.git.dirtyCount === 0 && !shared);
				setLoading(false);
			})
			.catch((err) => {
				if (cancelled) return;
				setError(err instanceof Error ? err.message : String(err));
				setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [folder, initialStatus, read, session, sessionName]);

	const handleConfirm = async () => {
		if (!act) {
			setError("You do not have permission to settle this session.");
			return;
		}
		setSettling(true);
		setError("");
		try {
			const outcome = await action.run((ctx) =>
				act.settleSession(
					{
						session,
						sessionName: status?.sessionName || sessionName,
						...(status?.folder || folder ? { folder: status?.folder || folder } : {}),
						removeWorktree,
						deleteBranch,
						forceClean,
						action: sessionAction,
						reason: status?.reasons.join(" · ") || "Settled manually",
					},
					ctx,
				),
			);
			if (outcome.kind === "done") {
				onSettled?.(outcome.value);
				onClose();
			} else if (outcome.kind === "failed") {
				setError(outcome.error);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSettling(false);
		}
	};

	const git = status?.git;
	const pr = status?.pr;
	const linear = status?.linear;
	const sharedWorktreeCount = status?.sharedWorktreeCount ?? 0;
	const isSharedWorktree = sharedWorktreeCount > 0;

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape" && !settling) onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose, settling]);

	return (
		<div className={styles.backdrop}>
			<div aria-modal="true" className={styles.modal} role="dialog">
				<div className={styles.modalHeader}>
					<h3 className={styles.modalTitle}>{t("settleConfirm")}</h3>
					<button
						aria-label={t("close")}
						className={styles.btn}
						disabled={settling}
						onClick={onClose}
						type="button"
					>
						<CloseIcon size={14} />
					</button>
				</div>

				<div className={styles.modalMeta}>
					<div className={styles.metaLine}>
						<strong>{status?.sessionName || sessionName || session}</strong>
					</div>
					{loading ? (
						<span className={styles.emptyText}>Checking git, PR, and Linear status…</span>
					) : (
						<>
							{pr?.found ? (
								<div className={styles.metaLine}>
									<span className={pr.merged || pr.closed ? styles.badge : styles.badgeMuted}>
										PR #{pr.number} · {pr.state}
									</span>
									{pr.url ? (
										<a className={styles.metaLink} href={pr.url} rel="noreferrer" target="_blank">
											{pr.title || pr.url}
										</a>
									) : null}
								</div>
							) : null}
							{linear?.found ? (
								<div className={styles.metaLine}>
									<span className={linear.closed ? styles.badge : styles.badgeMuted}>
										{linear.identifier} · {linear.stateName || linear.stateType}
									</span>
									{linear.url ? (
										<a className={styles.metaLink} href={linear.url} rel="noreferrer" target="_blank">
											{linear.title || linear.url}
										</a>
									) : null}
								</div>
							) : null}
							{git?.isGitRepo ? (
								<div className={styles.metaLine}>
									<span className={styles.mono}>
										{git.branch || "HEAD"}
										{git.isWorktree ? " (worktree)" : ""}
									</span>
									<span className={styles.mono}>{git.repoRoot}</span>
								</div>
							) : null}
						</>
					)}
				</div>

				{isSharedWorktree ? (
					<div className={styles.warningBox}>{t("sharedWorktreeWarning", sharedWorktreeCount)}</div>
				) : null}

				{git && git.dirtyCount > 0 ? (
					<div className={styles.warningBox}>{t("dirtyWarning", git.dirtyCount)}</div>
				) : null}

				{git?.isGitRepo ? (
					<div className={styles.group}>
						{git.isWorktree ? (
							<label className={styles.checkRow}>
								<input
									checked={removeWorktree && !isSharedWorktree}
									disabled={settling || isSharedWorktree}
									onChange={(e) => setRemoveWorktree(e.target.checked)}
									type="checkbox"
								/>
								<span>{t("removeWorktreeLabel")}</span>
							</label>
						) : null}
						{!git.isDefaultBranch && git.branch !== "" ? (
							<label className={styles.checkRow}>
								<input
									checked={deleteBranch && !isSharedWorktree}
									disabled={settling || isSharedWorktree || (git.isWorktree && !removeWorktree)}
									onChange={(e) => setDeleteBranch(e.target.checked)}
									type="checkbox"
								/>
								<span>{t("deleteBranchLabel", git.branch)}</span>
							</label>
						) : null}
						{git.dirtyCount > 0 && !isSharedWorktree && (removeWorktree || deleteBranch) ? (
							<label className={styles.checkRow}>
								<input
									checked={forceClean}
									disabled={settling}
									onChange={(e) => setForceClean(e.target.checked)}
									type="checkbox"
								/>
								<span>{t("forceCleanLabel")}</span>
							</label>
						) : null}
					</div>
				) : null}

				<div className={styles.inlineRow}>
					<label className={styles.groupDesc} htmlFor="settle-modal-action">
						{t("settleActionLabel")}:
					</label>
					<select
						className={styles.select}
						disabled={settling}
						id="settle-modal-action"
						onChange={(e) => setSessionAction(e.target.value as SettleAction)}
						value={sessionAction}
					>
						<option value="archive">{t("inactivityActionArchive")}</option>
						<option value="delete">{t("inactivityActionDelete")}</option>
					</select>
				</div>

				{error ? <div className={styles.errorBox}>{error}</div> : null}

				<div className={styles.modalActions}>
					<button className={styles.btn} disabled={settling} onClick={onClose} type="button">
						{t("cancel")}
					</button>
					<button
						className={`${styles.btn} ${sessionAction === "delete" ? styles.btnDanger : styles.btnPrimary}`}
						disabled={settling || loading}
						onClick={() => void handleConfirm()}
						type="button"
					>
						{sessionAction === "delete" ? <DeleteIcon size={14} /> : <ArchiveIcon size={14} />}
						<span>
							{settling
								? t("settling")
								: sessionAction === "delete"
									? t("settleConfirmDelete")
									: t("settleConfirm")}
						</span>
					</button>
				</div>
			</div>
		</div>
	);
}
