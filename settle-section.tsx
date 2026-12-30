// Dedicated "Settle" section in Your settings: 1-click vs auto-archive mode, git cleanup rules,
// Linear API key configuration, live session scanner, and recently settled history.

import { BACKGROUND_CONTEXT, PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import type { SessionSummary } from "@earendil-works/pi-roam/v1/sessions";
import { ArchiveIcon, CheckIcon, useAction, useMessages, useSelection } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { AllAgentSessions, type SessionSettleStatus, type SettleAction, type SettleMode } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./settle.module.css";
import { SettleModal } from "./settle-modal.tsx";
import { useSettleConfig } from "./use-settle-config.ts";

const SCAN_SCREEN = { screen: "brandon.agents-dock.settle-settings" } as const;

const POLL_OPTIONS = [
	{ value: 30, label: "30 seconds" },
	{ value: 60, label: "1 minute" },
	{ value: 120, label: "2 minutes" },
	{ value: 300, label: "5 minutes" },
] as const;

const INACTIVITY_OPTIONS = [
	{ value: 0, label: "Off" },
	{ value: 1, label: "1 day" },
	{ value: 3, label: "3 days" },
	{ value: 7, label: "7 days" },
	{ value: 14, label: "14 days" },
	{ value: 30, label: "30 days" },
	{ value: 60, label: "60 days" },
	{ value: 90, label: "90 days" },
] as const;

export function SettleSection() {
	const { t } = useMessages(messages);
	const configHold = useSettleConfig();
	const sessionsSel = useSelection(AllAgentSessions, { workspace: PI_WORKSPACE, ...SCAN_SCREEN });
	const action = useAction();

	const [keyDraft, setKeyDraft] = useState("");
	const [keyError, setKeyError] = useState("");
	const [scanning, setScanning] = useState(false);
	const [scanned, setScanned] = useState<SessionSettleStatus[] | null>(null);
	const [scanError, setScanError] = useState("");
	const [modalTarget, setModalTarget] = useState<SessionSettleStatus | null>(null);

	if (configHold.kind !== "ready") {
		return <p className={styles.emptyText}>Loading Settle settings…</p>;
	}

	const { data, can } = configHold.held;
	const configure = can.configure;
	const act = can.act;

	const updateConfig = (patch: {
		mode?: SettleMode;
		resolveWorktreeOnAuto?: boolean;
		deleteBranchOnAuto?: boolean;
		settleOnPrClosed?: boolean;
		inactivityDays?: number;
		inactivityAction?: SettleAction;
		keepOpenPrs?: boolean;
		pollIntervalSec?: number;
	}) => {
		if (!configure) return;
		void action.run((ctx) => configure.updateSettings(patch, ctx));
	};

	const saveLinearKey = async () => {
		if (!configure) return;
		const trimmed = keyDraft.trim();
		if (trimmed === "") return;
		setKeyError("");
		const outcome = await action.run((ctx) => configure.setLinearApiKey({ apiKey: trimmed }, ctx));
		if (outcome.kind === "done") {
			setKeyDraft("");
		} else if (outcome.kind === "failed") {
			setKeyError(outcome.error);
		}
	};

	const clearLinearKey = () => {
		if (!configure) return;
		setKeyError("");
		void action.run((ctx) => configure.clearLinearApiKey(ctx));
	};

	const runScan = async () => {
		if (!act || sessionsSel.kind !== "ready") return;
		setScanning(true);
		setScanError("");
		try {
			const inputs = sessionsSel.rows.slice(0, 40).map((row) => {
				const summary = row.summary as SessionSummary | undefined;
				return {
					session: row.row,
					sessionName: row.name,
					working: summary?.run === "busy",
					touchedAt: row.touchedAt,
				};
			});
			const res = await act.scanSessions(
				{ sessions: inputs, forceRefresh: true, allowAutoArchive: false },
				BACKGROUND_CONTEXT,
			);
			setScanned(res.statuses.filter((item) => item.settled));
		} catch (err) {
			setScanError(err instanceof Error ? err.message : String(err));
		} finally {
			setScanning(false);
		}
	};

	return (
		<div className={styles.section} data-settle-settings="">
			<p className={styles.intro}>{t("settleSectionDesc")}</p>

			<div className={styles.group}>
				<h3 className={styles.groupTitle}>{t("modeHeading")}</h3>
				<div className={styles.modeGrid}>
					<button
						className={`${styles.modeCard} ${data.mode === "one-click" ? styles.modeCardActive : ""}`}
						disabled={!configure}
						onClick={() => updateConfig({ mode: "one-click" })}
						type="button"
					>
						<span className={styles.modeCardTitle}>
							{data.mode === "one-click" ? <CheckIcon size={14} /> : null}
							{t("modeOneClick")}
						</span>
						<span className={styles.modeCardDesc}>{t("modeOneClickDesc")}</span>
					</button>

					<button
						className={`${styles.modeCard} ${data.mode === "auto-archive" ? styles.modeCardActive : ""}`}
						disabled={!configure}
						onClick={() => updateConfig({ mode: "auto-archive" })}
						type="button"
					>
						<span className={styles.modeCardTitle}>
							{data.mode === "auto-archive" ? <CheckIcon size={14} /> : null}
							{t("modeAutoArchive")}
						</span>
						<span className={styles.modeCardDesc}>{t("modeAutoArchiveDesc")}</span>
					</button>
				</div>
			</div>

			<div className={styles.group}>
				<h3 className={styles.groupTitle}>{t("triggersHeading")}</h3>
				<div className={styles.card}>
					<div className={styles.staticRow}>
						<CheckIcon size={14} />
						<span>{t("triggerPrMerged")}</span>
					</div>
					<label className={styles.checkRow}>
						<input
							checked={data.settleOnPrClosed}
							disabled={!configure}
							onChange={(e) => updateConfig({ settleOnPrClosed: e.target.checked })}
							type="checkbox"
						/>
						<span>{t("triggerPrClosed")}</span>
					</label>
					<div className={styles.inlineRow}>
						<label className={styles.groupDesc} htmlFor="settle-inactivity-days">
							{t("inactivityLabel")}:
						</label>
						<select
							className={styles.select}
							disabled={!configure}
							id="settle-inactivity-days"
							onChange={(e) => updateConfig({ inactivityDays: Number(e.target.value) })}
							value={data.inactivityDays}
						>
							{INACTIVITY_OPTIONS.map((opt) => (
								<option key={opt.value} value={opt.value}>
									{opt.label}
								</option>
							))}
						</select>
					</div>
					{data.inactivityDays > 0 ? (
						<>
							<div className={styles.inlineRow}>
								<label className={styles.groupDesc} htmlFor="settle-inactivity-action">
									{t("inactivityActionLabel")}:
								</label>
								<select
									className={styles.select}
									disabled={!configure}
									id="settle-inactivity-action"
									onChange={(e) => updateConfig({ inactivityAction: e.target.value as SettleAction })}
									value={data.inactivityAction}
								>
									<option value="archive">{t("inactivityActionArchive")}</option>
									<option value="delete">{t("inactivityActionDelete")}</option>
								</select>
							</div>
							{data.inactivityAction === "delete" ? (
								<div className={styles.warningBox}>{t("inactivityDeleteWarning")}</div>
							) : null}
							<label className={styles.checkRow}>
								<input
									checked={data.keepOpenPrs}
									disabled={!configure}
									onChange={(e) => updateConfig({ keepOpenPrs: e.target.checked })}
									type="checkbox"
								/>
								<span>{t("keepOpenPrsLabel")}</span>
							</label>
						</>
					) : null}
					<div className={styles.inlineRow}>
						<label className={styles.groupDesc} htmlFor="settle-poll-interval">
							{t("pollIntervalLabel")}:
						</label>
						<select
							className={styles.select}
							disabled={!configure}
							id="settle-poll-interval"
							onChange={(e) => updateConfig({ pollIntervalSec: Number(e.target.value) })}
							value={data.pollIntervalSec}
						>
							{POLL_OPTIONS.map((opt) => (
								<option key={opt.value} value={opt.value}>
									{opt.label}
								</option>
							))}
						</select>
					</div>
				</div>
			</div>

			<div className={styles.group}>
				<h3 className={styles.groupTitle}>{t("gitCleanupHeading")}</h3>
				<p className={styles.groupDesc}>{t("gitCleanupDesc")}</p>
				<div className={styles.card}>
					<label className={styles.checkRow}>
						<input
							checked={data.resolveWorktreeOnAuto}
							disabled={!configure}
							onChange={(e) => updateConfig({ resolveWorktreeOnAuto: e.target.checked })}
							type="checkbox"
						/>
						<span>{t("autoRemoveWorktree")}</span>
					</label>
					<label className={styles.checkRow}>
						<input
							checked={data.deleteBranchOnAuto}
							disabled={!configure}
							onChange={(e) => updateConfig({ deleteBranchOnAuto: e.target.checked })}
							type="checkbox"
						/>
						<span>{t("autoDeleteBranch")}</span>
					</label>
				</div>
			</div>

			<div className={styles.group}>
				<h3 className={styles.groupTitle}>{t("linearHeading")}</h3>
				<div className={styles.card}>
					{data.linearConfigured ? (
						<div className={styles.inlineRow}>
							<span className={styles.badge}>
								<CheckIcon size={12} />
								{t("linearConnected")}
							</span>
							<button
								className={`${styles.btn} ${styles.btnDanger}`}
								disabled={!configure}
								onClick={clearLinearKey}
								type="button"
							>
								{t("clearKey")}
							</button>
						</div>
					) : (
						<>
							<p className={styles.groupDesc}>{t("linearNotConnected")}</p>
							<div className={styles.inlineRow}>
								<input
									className={styles.input}
									disabled={!configure}
									onChange={(e) => setKeyDraft(e.target.value)}
									placeholder={t("linearPlaceholder")}
									type="password"
									value={keyDraft}
								/>
								<button
									className={`${styles.btn} ${styles.btnPrimary}`}
									disabled={!configure || keyDraft.trim() === ""}
									onClick={() => void saveLinearKey()}
									type="button"
								>
									{t("saveKey")}
								</button>
							</div>
						</>
					)}
					{keyError ? <div className={styles.errorBox}>{keyError}</div> : null}
				</div>
			</div>

			<div className={styles.group}>
				<div className={styles.groupHeader}>
					<h3 className={styles.groupTitle}>{t("scanHeading")}</h3>
					<button
						className={styles.btn}
						disabled={!act || scanning || sessionsSel.kind !== "ready"}
						onClick={() => void runScan()}
						type="button"
					>
						{scanning ? t("scanning") : t("scanNow")}
					</button>
				</div>
				{scanError ? <div className={styles.errorBox}>{scanError}</div> : null}
				<div className={styles.card}>
					{scanned === null ? (
						<p className={styles.emptyText}>
							Click “{t("scanNow")}” to check active sessions for merged PRs or closed Linear issues.
						</p>
					) : scanned.length === 0 ? (
						<p className={styles.emptyText}>{t("noSettledSessions")}</p>
					) : (
						<div className={styles.list}>
							{scanned.map((item) => (
								<div className={styles.listItem} key={item.session}>
									<div className={styles.listItemMain}>
										<span className={styles.listItemTitle}>{item.sessionName || item.session}</span>
										<div className={styles.listItemMeta}>
											{item.reasons.map((r) => (
												<span className={styles.badge} key={r}>
													{r}
												</span>
											))}
											{item.git.branch ? <span className={styles.mono}>{item.git.branch}</span> : null}
										</div>
									</div>
									<button
										className={`${styles.btn} ${styles.btnPrimary}`}
										onClick={() => setModalTarget(item)}
										type="button"
									>
										<ArchiveIcon size={13} />
										<span>{t("settleButton")}</span>
									</button>
								</div>
							))}
						</div>
					)}
				</div>
			</div>

			<div className={styles.group}>
				<div className={styles.groupHeader}>
					<h3 className={styles.groupTitle}>{t("historyHeading")}</h3>
					{data.recentSettled.length > 0 && configure ? (
						<button
							className={styles.btn}
							onClick={() => void action.run((ctx) => configure.clearHistory(ctx))}
							type="button"
						>
							{t("clearHistory")}
						</button>
					) : null}
				</div>
				<div className={styles.card}>
					{data.recentSettled.length === 0 ? (
						<p className={styles.emptyText}>{t("noHistory")}</p>
					) : (
						<div className={styles.list}>
							{data.recentSettled.map((entry) => (
								<div className={styles.listItem} key={`${entry.session}-${entry.settledAt}`}>
									<div className={styles.listItemMain}>
										<span className={styles.listItemTitle}>{entry.sessionName}</span>
										<div className={styles.listItemMeta}>
											<span className={styles.badgeMuted}>{entry.reason}</span>
											{entry.worktreeRemoved ? (
												<span className={styles.badgeMuted}>worktree removed</span>
											) : null}
											{entry.branchDeleted ? (
												<span className={styles.badgeMuted}>branch deleted</span>
											) : null}
											<span>{entry.mode === "auto-archive" ? "auto" : "1-click"}</span>
										</div>
									</div>
								</div>
							))}
						</div>
					)}
				</div>
			</div>

			{modalTarget ? (
				<SettleModal
					folder={modalTarget.folder}
					initialStatus={modalTarget}
					onClose={() => setModalTarget(null)}
					onSettled={() => {
						setScanned((prev) => (prev ? prev.filter((s) => s.session !== modalTarget.session) : prev));
					}}
					session={modalTarget.session}
					sessionName={modalTarget.sessionName}
				/>
			) : null}
		</div>
	);
}
