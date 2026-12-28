// Web facet for Agents Dock: replaces the coding app's RailFootView to pin a live Active Agents dock card at the
// bottom of the sidebar (above the standard Pi/Collapse/Inbox/Things/Settings footer bar).

import { IconButton, type IconButtonProps, Sidebar, Stack, Tooltip } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	bool,
	type Context,
	defineFacet,
	nullable,
	num,
	PI_WORKSPACE,
	type SessionId,
	sessionOf,
	type ThingId,
	Translations,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	ConversationChoice,
	ROOT_MAIN,
	type SessionSummary,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
	ArchiveIcon,
	CheckIcon,
	Components,
	ConfirmSheet,
	componentOf,
	DeleteIcon,
	DockToRightIcon,
	homePath,
	InboxIcon,
	PiMark,
	pageHold,
	preHoldLocate,
	SettingsIcon,
	useAction,
	useHeld,
	useLinkHref,
	useLinks,
	useMessages,
	usePageSlot,
	usePreHold,
	useSelection,
	useTargetNames,
	useWorkspace,
	plugin as webPlugin,
} from "@earendil-works/pi-roam/v1/web";
import {
	CodingRailActions,
	type RailAction,
	type RailFootModel,
	RailFootView,
} from "@earendil-works/pi-roam/v1/web/coding";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { ProviderMark } from "@earendil-works/pi-roam/v1/web/providers";
import { reasonOf, TimeAgo, useConversationLocation, useFailureWords } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type ComponentType,
	type CSSProperties,
	type KeyboardEvent,
	type MouseEvent,
	type PointerEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { AllAgentSessions, type SessionSettleStatus } from "./contract.ts";
import styles from "./dock.module.css";
import { formatProviderLabel, type GroupedSessions, groupSessions, type SessionListRow } from "./grouping.ts";
import { messages } from "./messages.ts";
import { agentsDockPlugin } from "./plugin.ts";
import settleStyles from "./settle.module.css";
import { SettleModal } from "./settle-modal.tsx";
import { SettleSection } from "./settle-section.tsx";
import { useSettleConfig } from "./use-settle-config.ts";

const agentsDockWeb = webPlugin(agentsDockPlugin.name);

/** Whether the Agents Dock is expanded on this device. */
const DockExpanded = agentsDockWeb.pageSlot("dock-expanded", {
	initial: true,
	stored: { version: 1, schema: bool() },
});

/** Whether the Idle group inside the dock is expanded on this device (collapsed by default). */
const IdleExpanded = agentsDockWeb.pageSlot("idle-expanded", {
	initial: false,
	stored: { version: 1, schema: bool() },
});

/** Whether the Failed group inside the dock is expanded on this device (compact red pill by default). */
const FailedExpanded = agentsDockWeb.pageSlot("failed-expanded", {
	initial: false,
	stored: { version: 1, schema: bool() },
});

/** Custom height (px) for the Agents Dock body on this device (`null`: default auto-sized height). */
const DockHeight = agentsDockWeb.pageSlot<number | null>("dock-height", {
	initial: null,
	stored: { version: 1, schema: nullable(num()) },
});

const MIN_DOCK_HEIGHT = 80;
const DOCK_KEY_STEP = 16;
const DOCK_KEY_STEP_LARGE = 48;

function clampDockHeight(height: number): number {
	const max =
		typeof window === "undefined"
			? Math.max(MIN_DOCK_HEIGHT, 640)
			: Math.max(MIN_DOCK_HEIGHT, Math.round(window.innerHeight * 0.75));
	return Math.max(MIN_DOCK_HEIGHT, Math.min(max, Math.round(height)));
}

/** Manages the Agents Dock body height via pointer drag, keyboard arrows, and double-click reset. */
function useDockHeight(body: { readonly current: HTMLElement | null }, expanded: boolean) {
	const [kept, keep] = usePageSlot(DockHeight);
	const [dragged, setDragged] = useState<number | undefined>(undefined);
	const [measured, setMeasured] = useState(0);

	useLayoutEffect(() => {
		const element = body.current;
		if (expanded && element !== null) {
			setMeasured(Math.round(element.getBoundingClientRect().height));
		}
	});

	const onPointerDown = useCallback(
		(event: PointerEvent<HTMLElement>) => {
			const element = body.current;
			if (event.button !== 0 || element === null) return;
			event.preventDefault();
			const handle = event.currentTarget;
			handle.setPointerCapture(event.pointerId);
			const fromY = event.clientY;
			const startHeight = element.getBoundingClientRect().height;
			let didMove = false;

			const move = (moved: globalThis.PointerEvent) => {
				if (!didMove && Math.abs(fromY - moved.clientY) < 2) return;
				didMove = true;
				setDragged(clampDockHeight(startHeight + (fromY - moved.clientY)));
			};
			const end = (ended: globalThis.PointerEvent) => {
				handle.removeEventListener("pointermove", move);
				handle.removeEventListener("pointerup", end);
				handle.removeEventListener("pointercancel", end);
				if (ended.type === "pointerup" && didMove) {
					keep(clampDockHeight(startHeight + (fromY - ended.clientY)));
				}
				setDragged(undefined);
			};
			handle.addEventListener("pointermove", move);
			handle.addEventListener("pointerup", end);
			handle.addEventListener("pointercancel", end);
		},
		[body, keep],
	);

	const onKeyDown = useCallback(
		(event: KeyboardEvent<HTMLElement>) => {
			if (event.key === "Home") {
				event.preventDefault();
				keep(null);
				return;
			}
			const stepSize = event.shiftKey ? DOCK_KEY_STEP_LARGE : DOCK_KEY_STEP;
			const delta = event.key === "ArrowUp" ? stepSize : event.key === "ArrowDown" ? -stepSize : undefined;
			const element = body.current;
			if (delta === undefined || element === null) return;
			event.preventDefault();
			keep(clampDockHeight(element.getBoundingClientRect().height + delta));
		},
		[body, keep],
	);

	const onDoubleClick = useCallback(() => {
		keep(null);
	}, [keep]);

	return {
		height: dragged ?? kept ?? undefined,
		measured,
		resizing: dragged !== undefined,
		onPointerDown,
		onKeyDown,
		onDoubleClick,
	};
}

const DOCK_SCREEN = { screen: "brandon.agents-dock" } as const;

/** Replacement `RailFootView`: renders the pinned Agents Dock above the built-in rail footer controls. */
export function AgentsRailFoot({ model }: { readonly model: RailFootModel }) {
	const compact = model.frame.kind === "sidebar" && model.frame.collapsed;
	const selection = useSelection(AllAgentSessions, { workspace: PI_WORKSPACE, ...DOCK_SCREEN });
	const rows = selection.kind === "ready" ? selection.rows : EMPTY_ROWS;
	const grouped = useMemo(() => groupSessions(rows), [rows]);

	return (
		<div className={styles.footWrap} data-agents-dock-foot="">
			{compact ? (
				<CompactAgentsBadge done={grouped.done.length} working={grouped.working.length} />
			) : (
				<AgentsDock
					frame={model.frame}
					grouped={grouped}
					more={selection.kind === "ready" && selection.moreAfter ? selection.more : undefined}
				/>
			)}
			<BuiltInFootBar model={model} />
		</div>
	);
}

const EMPTY_ROWS: readonly SessionListRow[] = [];

/** Tiny status indicator shown in the collapsed desktop rail when agents are working or done. */
function CompactAgentsBadge({ working, done }: { readonly working: number; readonly done: number }) {
	const { t } = useMessages(messages);
	const active = working + done;
	if (active === 0) return null;
	const tip = t("activeCountTip", working, done);
	return (
		<Tooltip.Root>
			<Tooltip.Trigger
				render={
					<output aria-label={tip} className={styles.compactBadge} data-agents-dock-compact-badge="">
						{working > 0 ? <OrbitSpinner /> : <span aria-hidden="true" className={styles.doneDot} />}
						<span>{active}</span>
					</output>
				}
			/>
			<Tooltip.Portal>
				<Tooltip.Positioner side="inline-end">
					<Tooltip.Popup data-coding-tip="">{tip}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

/** Pinned Agents Dock card (Working, Done, compact Failed & Idle pills). */
function AgentsDock({
	grouped,
	frame,
	more,
}: {
	readonly grouped: GroupedSessions;
	readonly frame: RailFootModel["frame"];
	readonly more: ((ctx: never) => Promise<null>) | undefined;
}) {
	const { t } = useMessages(messages);
	const [expanded, setExpanded] = usePageSlot(DockExpanded);
	const [idleOpen, setIdleOpen] = usePageSlot(IdleExpanded);
	const [failedOpen, setFailedOpen] = usePageSlot(FailedExpanded);
	const dockBodyRef = useRef<HTMLDivElement | null>(null);
	const dockHeight = useDockHeight(dockBodyRef, expanded);
	const [loadingMore, setLoadingMore] = useState(false);
	const [statusMap, setStatusMap] = useState<ReadonlyMap<string, SessionSettleStatus>>(() => new Map());
	const [scanningSettle, setScanningSettle] = useState(false);
	const [settleModalTarget, setSettleModalTarget] = useState<SessionSettleStatus | null>(null);

	const configHold = useSettleConfig();
	const settleMode = configHold.kind === "ready" ? configHold.held.data.mode : "one-click";
	const pollSec = configHold.kind === "ready" ? configHold.held.data.pollIntervalSec : 60;
	const linearConfigured = configHold.kind === "ready" ? configHold.held.data.linearConfigured : false;
	const settleOnPrClosed = configHold.kind === "ready" ? configHold.held.data.settleOnPrClosed : false;
	const inactivityDays = configHold.kind === "ready" ? configHold.held.data.inactivityDays : 0;
	const keepOpenPrs = configHold.kind === "ready" ? configHold.held.data.keepOpenPrs : true;
	const settleAct = configHold.kind === "ready" ? configHold.held.can.act : undefined;
	const settleReady = settleAct !== undefined;

	const settleActRef = useRef(settleAct);
	settleActRef.current = settleAct;
	const settleModeRef = useRef(settleMode);
	settleModeRef.current = settleMode;

	// Scan all live dock sessions for GitHub branch/PR/checks info; working sessions stay marked `working: true`
	// so auto-archive and "Ready to settle" never touch them.
	const allDockRows = useMemo(
		() => [...grouped.working, ...grouped.done, ...grouped.failed, ...grouped.idle],
		[grouped.working, grouped.done, grouped.failed, grouped.idle],
	);
	const workingIds = useMemo(() => new Set(grouped.working.map((row) => row.row)), [grouped.working]);
	const settleableRows = useMemo(
		() => [...grouped.done, ...grouped.failed, ...grouped.idle],
		[grouped.done, grouped.failed, grouped.idle],
	);
	const allDockRowsRef = useRef<readonly SessionListRow[]>(allDockRows);
	allDockRowsRef.current = allDockRows;
	const workingIdsRef = useRef<ReadonlySet<WorkspaceId>>(workingIds);
	workingIdsRef.current = workingIds;
	const inFlightRef = useRef(false);

	const triggerSettleScan = useCallback((forceRefresh = false) => {
		const act = settleActRef.current;
		if (!act || inFlightRef.current) return;
		const currentRows = allDockRowsRef.current;
		if (currentRows.length === 0) {
			setStatusMap(new Map());
			return;
		}
		inFlightRef.current = true;
		setScanningSettle(true);
		const workingSet = workingIdsRef.current;
		const inputs = currentRows.slice(0, 35).map((row) => {
			const summary = row.summary as SessionSummary | undefined;
			return {
				session: row.row,
				sessionName: row.name,
				working: workingSet.has(row.row) || summary?.run === "busy",
				touchedAt: row.touchedAt,
			};
		});
		void act
			.scanSessions(
				{
					sessions: inputs,
					forceRefresh,
					allowAutoArchive: settleModeRef.current === "auto-archive",
				},
				BACKGROUND_CONTEXT,
			)
			.then((res) => {
				const next = new Map<string, SessionSettleStatus>();
				for (const item of res.statuses) {
					next.set(item.session, item);
				}
				setStatusMap(next);
			})
			.catch(() => {})
			.finally(() => {
				inFlightRef.current = false;
				setScanningSettle(false);
			});
	}, []);

	// Run immediately when Settle config + sessions become ready, and whenever config settings change.
	const rowCount = allDockRows.length;
	useEffect(() => {
		void linearConfigured;
		void settleMode;
		void settleOnPrClosed;
		void inactivityDays;
		void keepOpenPrs;
		if (!settleReady || rowCount === 0) return;
		triggerSettleScan(false);
		const timer = setInterval(() => triggerSettleScan(false), Math.max(15, pollSec) * 1000);
		return () => {
			clearInterval(timer);
		};
	}, [
		inactivityDays,
		keepOpenPrs,
		linearConfigured,
		pollSec,
		rowCount,
		settleMode,
		settleOnPrClosed,
		settleReady,
		triggerSettleScan,
	]);

	const readyToSettle = useMemo(
		() =>
			settleableRows
				.map((row) => ({ row, status: statusMap.get(row.row) }))
				.filter(
					(entry): entry is { row: SessionListRow; status: SessionSettleStatus } => entry.status?.settled === true,
				),
		[settleableRows, statusMap],
	);

	const idleUnsettled = useMemo(
		() => grouped.idle.filter((row) => !statusMap.get(row.row)?.settled),
		[grouped.idle, statusMap],
	);

	const activeCount = grouped.working.length + grouped.done.length;

	// Resolve parent workspace names in a single batched live hold for visible cards.
	const parentIds = useMemo(() => {
		const seen = new Set<WorkspaceId>();
		const out: WorkspaceId[] = [];
		const list = [
			...grouped.working,
			...grouped.done,
			...readyToSettle.map((item) => item.row),
			...(failedOpen ? grouped.failed : EMPTY_ROWS),
			...(idleOpen ? idleUnsettled : EMPTY_ROWS),
		];
		for (const row of list) {
			if (row.parent !== PI_WORKSPACE && !seen.has(row.parent)) {
				seen.add(row.parent);
				out.push(row.parent);
			}
		}
		return out;
	}, [grouped, readyToSettle, failedOpen, idleOpen, idleUnsettled]);

	const targetNames = useTargetNames({ workspaces: parentIds });

	const handleMore = useCallback(() => {
		if (!more || loadingMore) return;
		setLoadingMore(true);
		const controller = new AbortController();
		void (more as (ctx: { signal: AbortSignal }) => Promise<null>)({ signal: controller.signal }).finally(() => {
			setLoadingMore(false);
		});
	}, [more, loadingMore]);

	const hasPills = grouped.failed.length > 0 || idleUnsettled.length > 0;

	return (
		<section
			aria-label={t("dockHeading")}
			className={styles.dock}
			data-agents-dock=""
			data-resizing={dockHeight.resizing ? "true" : undefined}
		>
			{expanded ? (
				// biome-ignore lint/a11y/useSemanticElements: a focusable separator is the ARIA pattern for a splitter; <hr> takes no focus.
				<div
					aria-label={t("resizeDock")}
					aria-orientation="horizontal"
					aria-valuemin={MIN_DOCK_HEIGHT}
					aria-valuenow={dockHeight.measured}
					className={styles.resizeHandle}
					data-agents-dock-resizer=""
					data-resizing={dockHeight.resizing ? "true" : undefined}
					onDoubleClick={dockHeight.onDoubleClick}
					onKeyDown={dockHeight.onKeyDown}
					onPointerDown={dockHeight.onPointerDown}
					role="separator"
					tabIndex={0}
					title={t("resizeDock")}
				/>
			) : null}
			<button
				aria-expanded={expanded}
				aria-label={t(expanded ? "collapseDock" : "expandDock")}
				className={styles.dockHeader}
				data-agents-dock-toggle=""
				onClick={() => setExpanded(!expanded)}
				type="button"
			>
				<span className={styles.dockTitleText}>{t("dockHeading")}</span>
				<span
					className={activeCount > 0 ? styles.activePill : `${styles.activePill} ${styles.activePillMuted}`}
					data-agents-dock-count=""
				>
					{t("activePill", activeCount)}
				</span>
			</button>

			{expanded ? (
				<div
					className={
						dockHeight.height === undefined ? styles.dockBody : `${styles.dockBody} ${styles.dockBodyResized}`
					}
					data-agents-dock-body=""
					ref={dockBodyRef}
					style={
						dockHeight.height === undefined
							? undefined
							: ({ "--dock-body-height": `${dockHeight.height}px` } as CSSProperties)
					}
				>
					{grouped.total === 0 ? <div className={styles.emptyNote}>{t("noAgents")}</div> : null}

					{grouped.working.length > 0 ? (
						<div className={styles.group} data-agents-group="working">
							<div className={`${styles.groupHeading} ${styles.headingWorking}`}>
								{t("workingHeading", grouped.working.length)}
							</div>
							<ul className={styles.list}>
								{grouped.working.map((row) => (
									<AgentCard
										frame={frame}
										gitStatus={statusMap.get(row.row)}
										key={row.row}
										parentName={targetNames.workspaces.get(row.parent)?.name}
										row={row}
										status="working"
									/>
								))}
							</ul>
						</div>
					) : null}

					{grouped.done.length > 0 ? (
						<div className={styles.group} data-agents-group="done">
							<div className={`${styles.groupHeading} ${styles.headingDone}`}>
								{t("doneHeading", grouped.done.length)}
							</div>
							<ul className={styles.list}>
								{grouped.done.map((row) => (
									<AgentCard
										frame={frame}
										gitStatus={statusMap.get(row.row)}
										key={row.row}
										parentName={targetNames.workspaces.get(row.parent)?.name}
										row={row}
										status="unread"
									/>
								))}
							</ul>
						</div>
					) : null}

					<div className={styles.group} data-agents-group="settled">
						<div className={styles.settledHeaderRow}>
							<div className={`${styles.groupHeading} ${styles.headingSettled}`}>
								{t("readyToSettleHeading", readyToSettle.length)}
							</div>
							{settleReady ? (
								<button
									className={styles.dockRefreshBtn}
									disabled={scanningSettle}
									onClick={() => triggerSettleScan(true)}
									title={scanningSettle ? t("scanning") : t("scanNow")}
									type="button"
								>
									{scanningSettle ? "…" : "↻"}
								</button>
							) : null}
						</div>
						{readyToSettle.length > 0 ? (
							<ul className={styles.list}>
								{readyToSettle.map(({ row, status }) => (
									<AgentCard
										frame={frame}
										gitStatus={status}
										key={row.row}
										parentName={status.reasons[0] ?? targetNames.workspaces.get(row.parent)?.name}
										row={row}
										settleAction={
											<button
												className={styles.dockSettleBtn}
												data-agents-dock-settle=""
												onClick={() => setSettleModalTarget(status)}
												title={`${status.reasons.join(" · ")} — ${t("settleConfirm")}`}
												type="button"
											>
												<ArchiveIcon size={13} />
											</button>
										}
										status="settled"
									/>
								))}
							</ul>
						) : null}
					</div>

					{hasPills ? (
						<div className={styles.pillsRow}>
							{grouped.failed.length > 0 ? (
								<button
									aria-expanded={failedOpen}
									aria-label={t(failedOpen ? "hideFailed" : "showFailed")}
									className={styles.failedPill}
									data-agents-failed-toggle=""
									onClick={() => setFailedOpen(!failedOpen)}
									type="button"
								>
									<span aria-hidden="true" className={styles.failedDot} />
									<span>{t("failedHeading", grouped.failed.length)}</span>
								</button>
							) : null}
							{idleUnsettled.length > 0 ? (
								<button
									aria-expanded={idleOpen}
									aria-label={t(idleOpen ? "hideIdle" : "showIdle")}
									className={styles.idlePill}
									data-agents-idle-toggle=""
									onClick={() => setIdleOpen(!idleOpen)}
									type="button"
								>
									<span
										aria-hidden="true"
										className={styles.pillCaret}
										data-open={idleOpen ? "true" : "false"}
									>
										<CaretIcon />
									</span>
									<span className={styles.idlePillLabel}>{t("idleHeading", idleUnsettled.length)}</span>
									{!idleOpen ? <span className={styles.idlePillHint}>· {t("collapsedHint")}</span> : null}
								</button>
							) : null}
						</div>
					) : null}

					{failedOpen && grouped.failed.length > 0 ? (
						<div className={styles.group} data-agents-group="failed">
							<ul className={styles.list}>
								{grouped.failed.map((row) => (
									<AgentCard
										frame={frame}
										gitStatus={statusMap.get(row.row)}
										key={row.row}
										parentName={targetNames.workspaces.get(row.parent)?.name}
										row={row}
										status="failed"
									/>
								))}
							</ul>
						</div>
					) : null}

					{idleOpen && idleUnsettled.length > 0 ? (
						<div className={styles.group} data-agents-group="idle">
							<ul className={styles.list}>
								{idleUnsettled.map((row) => (
									<AgentCard
										frame={frame}
										gitStatus={statusMap.get(row.row)}
										key={row.row}
										parentName={targetNames.workspaces.get(row.parent)?.name}
										row={row}
										status="idle"
									/>
								))}
							</ul>
						</div>
					) : null}

					{more && (idleOpen || failedOpen) ? (
						<button className={styles.moreButton} disabled={loadingMore} onClick={handleMore} type="button">
							{t("more")}
						</button>
					) : null}
				</div>
			) : null}
			{settleModalTarget ? (
				<SettleModal
					folder={settleModalTarget.folder}
					initialStatus={settleModalTarget}
					onClose={() => setSettleModalTarget(null)}
					onSettled={() => {
						setStatusMap((prev) => {
							const next = new Map(prev);
							next.delete(settleModalTarget.session);
							return next;
						});
					}}
					session={settleModalTarget.session}
					sessionName={settleModalTarget.sessionName}
				/>
			) : null}
		</section>
	);
}

const MODEL_READ = ["model"] as const;
const NO_READ = [] as const;
const EMPTY_THINGS: readonly ThingId[] = [];

/** One two-line clickable session card in the Agents Dock, with optional compact GitHub branch/PR/checks links. */
function AgentCard({
	row,
	parentName,
	status,
	frame,
	settleAction,
	gitStatus,
}: {
	readonly row: SessionListRow;
	readonly parentName: string | undefined;
	readonly status: "working" | "unread" | "failed" | "idle" | "settled";
	readonly frame: RailFootModel["frame"];
	readonly settleAction?: ReactNode;
	readonly gitStatus?: SessionSettleStatus | undefined;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const preHold = usePreHold();
	const action = useAction();
	const [cardActive, setCardActive] = useState(false);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const target = useMemo(() => ({ kind: "workspace" as const, workspace: row.row }), [row.row]);
	const parentHold = useWorkspace(cardActive || confirmDelete ? row.parent : undefined, NO_READ);
	const move = parentHold.kind === "ready" ? parentHold.held.can.move : undefined;
	const reason = status === "failed" ? reasonOf(row) : undefined;
	const failureWords = useFailureWords(reason === undefined ? undefined : { reason }) ?? reason;

	// Read the main conversation's active model choice (provider thing + model id) live.
	const mainConversation = (row.summary as SessionSummary | null)?.main ?? ROOT_MAIN;
	const choiceParams = useMemo(
		() => ({ session: sessionOf(row.row), conversation: mainConversation }),
		[row.row, mainConversation],
	);
	const choice = useHeld(ConversationChoice, choiceParams, MODEL_READ);
	const model = choice.kind === "ready" ? choice.held.data.model : null;
	const providerThingId = model?.provider as ThingId | undefined;
	const providerIds = useMemo(
		() => (providerThingId ? ([providerThingId] as const) : EMPTY_THINGS),
		[providerThingId],
	);
	const providerNames = useTargetNames({ things: providerIds, at: row.row });
	const providerThing = providerThingId ? providerNames.things.get(providerThingId) : undefined;
	const providerLabel = formatProviderLabel(model?.model, providerThing?.name);

	const open = useCallback(
		(event: MouseEvent<HTMLButtonElement>) => {
			event.preventDefault();
			if (frame.kind === "drawer") frame.close();
			links.open(target);
		},
		[frame, links, target],
	);

	const onPointerDown = useCallback(() => {
		preHoldLocate(preHold, target);
	}, [preHold, target]);

	const subtitleParts = [parentName, providerLabel].filter(Boolean);
	const subtitle = subtitleParts.join(" · ");

	const title = parentName ? `${row.name} (${parentName})` : row.name;
	const modelTip = model?.model ? (providerLabel ? `${providerLabel} (${model.model})` : model.model) : providerLabel;
	const statusTip =
		status === "working"
			? t("markWorking")
			: status === "unread"
				? t("markDone")
				: status === "failed"
					? failureWords
						? t("markFailedWhy", failureWords)
						: t("markFailed")
					: undefined;
	const tooltipParts = [title, modelTip, statusTip].filter(Boolean).join(" — ");

	const isCurrent = typeof window !== "undefined" && window.location.pathname.includes(row.row);
	const git = gitStatus?.git;
	const pr = gitStatus?.pr;
	const hasGitHub = Boolean(git?.isGitRepo && git.remoteUrl && git.branch);

	const leaveIfCurrent = useCallback(() => {
		if (!isCurrent) return;
		if (frame.kind === "drawer") frame.close();
		links.replace({ kind: "workspace", workspace: row.parent });
	}, [frame, isCurrent, links, row.parent]);

	const handleArchive = useCallback(
		(event: MouseEvent<HTMLButtonElement>) => {
			event.stopPropagation();
			if (!move || action.pending) return;
			leaveIfCurrent();
			void action.run((ctx) => move.archiveWorkspace({ workspace: row.row, archived: true }, ctx));
		},
		[action, leaveIfCurrent, move, row.row],
	);

	const handleDelete = useCallback(
		async (ctx: Context) => {
			if (!move) return;
			leaveIfCurrent();
			await move.removeWorkspace({ workspace: row.row }, ctx);
		},
		[leaveIfCurrent, move, row.row],
	);

	return (
		<li className={settleAction ? styles.settledCardWrap : undefined}>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: hover/focus activates a lazy parent workspace hold for archive/delete controls. */}
			<div
				className={styles.agentCardShell}
				data-agent-status={status}
				data-current={isCurrent ? "true" : undefined}
				data-has-actions={move ? "true" : undefined}
				onBlur={(event) => {
					if (!event.currentTarget.contains(event.relatedTarget as Node | null) && !confirmDelete) {
						setCardActive(false);
					}
				}}
				onFocus={() => setCardActive(true)}
				onMouseEnter={() => setCardActive(true)}
				onMouseLeave={() => {
					if (!confirmDelete) setCardActive(false);
				}}
			>
				{move ? (
					<div className={styles.cardActions} data-agents-dock-actions="">
						<button
							aria-label={t("archiveSession")}
							className={styles.cardActionBtn}
							data-agents-dock-archive=""
							disabled={action.pending}
							onClick={handleArchive}
							title={t("archiveSession")}
							type="button"
						>
							<ArchiveIcon aria-hidden="true" />
						</button>
						<button
							aria-label={t("deleteSession")}
							className={`${styles.cardActionBtn} ${styles.cardActionBtnDanger}`}
							data-agents-dock-delete=""
							disabled={action.pending}
							onClick={(event) => {
								event.stopPropagation();
								setConfirmDelete(true);
							}}
							title={t("deleteSession")}
							type="button"
						>
							<DeleteIcon aria-hidden="true" />
						</button>
					</div>
				) : null}
				<button
					className={styles.agentCard}
					data-agent-provider={providerLabel}
					data-agent-row={row.row}
					data-agent-status={status}
					data-current={isCurrent ? "true" : undefined}
					onClick={open}
					onPointerDown={onPointerDown}
					title={tooltipParts}
					type="button"
				>
					<span aria-hidden="true" className={styles.statusIcon}>
						{status === "working" ? (
							<OrbitSpinner />
						) : status === "unread" ? (
							<span className={styles.doneDot} />
						) : status === "settled" ? (
							<span className={styles.settledDot} />
						) : status === "failed" ? (
							<span className={styles.failedDot} />
						) : (
							<span className={styles.idleDot} />
						)}
					</span>

					<span className={styles.cardContent}>
						<span className={styles.cardTopRow}>
							<span className={styles.sessionTitle}>{row.name}</span>
							<TimeAgo at={row.touchedAt} className={styles.timeAgo} />
						</span>
						{subtitle || providerThing ? (
							<span className={styles.cardSubRow}>
								{providerThing ? (
									<span aria-hidden="true" className={styles.providerMarkWrap}>
										<ProviderMark kind={providerThing.kind} name={providerThing.name} size="12px" />
									</span>
								) : null}
								{subtitle ? <span className={styles.subText}>{subtitle}</span> : null}
							</span>
						) : null}
					</span>
				</button>

				{hasGitHub && git ? (
					<div className={styles.cardGitBar} data-agents-dock-github="">
						{git.branchUrl ? (
							<a
								className={`${styles.gitChip} ${styles.gitChipBranch}`}
								href={git.branchUrl}
								rel="noopener noreferrer"
								target="_blank"
								title={`Open branch ${git.branch} on GitHub`}
							>
								<BranchGlyph />
								<span className={styles.gitBranchLabel}>{git.branch}</span>
							</a>
						) : null}

						{pr?.found && pr.url ? (
							<a
								className={`${styles.gitChip} ${
									pr.merged
										? styles.gitChipPrMerged
										: pr.closed
											? styles.gitChipPrClosed
											: pr.isDraft
												? styles.gitChipPrDraft
												: styles.gitChipPrOpen
								}`}
								href={pr.url}
								rel="noopener noreferrer"
								target="_blank"
								title={`PR #${pr.number} (${pr.merged ? "Merged" : pr.closed ? "Closed" : pr.isDraft ? "Draft" : "Open"})${pr.title ? `: ${pr.title}` : ""}`}
							>
								<span>#{pr.number}</span>
							</a>
						) : git.prsUrl ? (
							<a
								className={styles.gitChip}
								href={git.prsUrl}
								rel="noopener noreferrer"
								target="_blank"
								title={`View pull requests for ${git.branch} on GitHub`}
							>
								<span>PRs</span>
							</a>
						) : null}

						{pr?.found && pr.checks.total > 0 ? (
							<a
								className={`${styles.gitChip} ${
									pr.checks.overall === "fail"
										? styles.gitChipChecksFail
										: pr.checks.overall === "pending"
											? styles.gitChipChecksPending
											: styles.gitChipChecksPass
								}`}
								href={pr.checksUrl || pr.url}
								rel="noopener noreferrer"
								target="_blank"
								title={
									pr.checks.overall === "fail"
										? `${pr.checks.failed}/${pr.checks.total} checks failed`
										: pr.checks.overall === "pending"
											? `${pr.checks.pending}/${pr.checks.total} checks pending`
											: `${pr.checks.passed}/${pr.checks.total} checks passed`
								}
							>
								<span>
									{pr.checks.overall === "fail"
										? `✕ ${pr.checks.failed}/${pr.checks.total}`
										: pr.checks.overall === "pending"
											? `● ${pr.checks.passed}/${pr.checks.total}`
											: `✓ ${pr.checks.passed}/${pr.checks.total}`}
								</span>
							</a>
						) : null}
					</div>
				) : null}
			</div>
			{settleAction}
			{confirmDelete ? (
				<ConfirmSheet
					act={t("deleteConfirm")}
					data={{ "data-agents-dock-confirm": "" }}
					onClose={() => {
						setConfirmDelete(false);
						setCardActive(false);
					}}
					onConfirm={handleDelete}
					text={status === "working" ? t("deleteSessionWorkingText") : t("deleteSessionText")}
					title={t("deleteSessionTitle", row.name)}
				/>
			) : null}
		</li>
	);
}

function BranchGlyph() {
	return (
		<svg aria-hidden="true" fill="none" height={10} viewBox="0 0 16 16" width={10}>
			<circle cx="4.5" cy="3.5" r="1.75" stroke="currentColor" strokeWidth="1.5" />
			<circle cx="4.5" cy="12.5" r="1.75" stroke="currentColor" strokeWidth="1.5" />
			<circle cx="11.5" cy="5.5" r="1.75" stroke="currentColor" strokeWidth="1.5" />
			<path
				d="M4.5 5.25v5.5M11.5 7.25c0 2-1.5 3-3.5 3H6.25"
				stroke="currentColor"
				strokeLinecap="round"
				strokeWidth="1.5"
			/>
		</svg>
	);
}

/** Green orbital ring + center dot spinner matching the Agents Dock working state. */
function OrbitSpinner() {
	return (
		<svg aria-hidden="true" className={styles.orbitSpinner} fill="none" viewBox="0 0 20 20">
			<circle cx="10" cy="10" fill="currentColor" r="3.4" />
			<g className={styles.orbitRing}>
				<path d="M10 3.2A6.8 6.8 0 0 0 3.2 10" stroke="currentColor" strokeLinecap="round" strokeWidth="1.7" />
				<path d="M16.8 10A6.8 6.8 0 0 1 10 16.8" stroke="currentColor" strokeLinecap="round" strokeWidth="1.7" />
			</g>
		</svg>
	);
}

/** Reproduces the built-in coding rail footer controls (Pi mark, Collapse, Inbox, Things switch, Settings). */
function BuiltInFootBar({ model }: { readonly model: RailFootModel }) {
	const { t } = useMessages(messages);
	const href = useLinkHref();
	const { frame, settings, inbox, things } = model;
	const compact = frame.kind === "sidebar" && frame.collapsed;
	const side = compact ? "inline-end" : "top";

	const inboxButton =
		inbox === undefined ? null : (
			<FootIconButton
				aria-current={inbox.pressed ? "page" : undefined}
				aria-pressed={inbox.pressed}
				data-coding-inbox-entry=""
				label={inbox.label}
				onClick={inbox.toggle}
				side={side}
				tip={inbox.tip}
			>
				<span className={styles.inboxGlyph}>
					<InboxIcon />
					{inbox.waiting ? (
						<span aria-hidden="true" className={styles.inboxDot} data-coding-inbox-badge="" />
					) : null}
				</span>
			</FootIconButton>
		);

	const gear =
		settings === undefined ? null : (
			<FootIconButton
				aria-pressed={settings.pressed}
				data-coding-pi-settings={settings.pressed ? "on" : "off"}
				label={t("settings")}
				onClick={settings.toggle}
				side={side}
			>
				<SettingsIcon />
			</FootIconButton>
		);

	const mark = (
		<Tooltip.Root>
			<Tooltip.Trigger
				render={
					// biome-ignore lint/a11y/useAnchorContent: the trigger renders the mark inside it; aria-label names it.
					<a
						aria-label={t("home")}
						className={compact ? `${styles.footMark} ${styles.footMarkCompact}` : styles.footMark}
						data-coding-pi-mark=""
						href={href(homePath([]))}
					/>
				}
			>
				<PiMark size={20} />
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner side={side}>
					<Tooltip.Popup data-coding-tip="">{t("home")}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);

	const ThingsIcon = THINGS_ICONS[things.shown];

	return (
		<Stack
			align="center"
			className={compact ? styles.railFootCompact : styles.railFoot}
			data-coding-rail-foot=""
			direction={compact ? "column" : "row"}
			gap="small"
		>
			{compact ? null : mark}
			{compact ? inboxButton : null}
			{compact ? gear : null}
			{frame.kind === "sidebar" ? <Collapse collapsed={compact} /> : null}
			{compact ? mark : null}
			{compact ? null : inboxButton}
			{compact ? null : (
				<FootIconButton
					data-coding-things-switch={things.shown}
					label={t(TURN[things.shown].label)}
					onClick={() => things.show(TURN[things.shown].next)}
					side="top"
				>
					<ThingsIcon />
				</FootIconButton>
			)}
			{compact ? null : gear}
		</Stack>
	);
}

const TURN = {
	none: { next: "content", label: "showContent" },
	content: { next: "all", label: "showAllThings" },
	all: { next: "none", label: "hideThings" },
} as const;

function Collapse({ collapsed }: { readonly collapsed: boolean }) {
	const { t } = useMessages(messages);
	return (
		<Sidebar.Trigger
			aria-expanded={!collapsed}
			aria-label={t(collapsed ? "expandRail" : "collapseRail")}
			// biome-ignore lint/a11y/useValidAriaValues: omit Elanor's default toggle state; this disclosure uses aria-expanded.
			aria-pressed={undefined}
			className={collapsed ? styles.collapse : `${styles.collapse} ${styles.collapseExpanded}`}
			data-coding-rail-collapse=""
		>
			<DockToRightIcon aria-hidden="true" />
		</Sidebar.Trigger>
	);
}

function FootIconButton({
	label,
	tip = label,
	side,
	children,
	...props
}: Omit<IconButtonProps, "children" | "density"> & {
	readonly label: string;
	readonly tip?: string;
	readonly side: "top" | "bottom" | "inline-end";
	readonly children: ReactNode;
}) {
	return (
		<Tooltip.Root>
			<Tooltip.Trigger render={<IconButton aria-label={label} density="compact" {...props} />}>
				{children}
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner side={side}>
					<Tooltip.Popup data-coding-tip="">{tip}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

const THINGS_ICONS: Readonly<Record<"none" | "content" | "all", ComponentType>> = {
	none: layers("M480 -216L144 -480L480 -744L816 -480ZM480 -308L698.9 -480L480 -652L261.1 -480Z"),
	content: layers(
		"M480 -312L144 -576L480 -840L816 -576ZM480 -404L698.9 -576L480 -748L261.1 -576ZM480 -120L144 -384L202 -430L480 -211.6L758 -430L816 -384Z",
	),
	all: layers(
		"M480 -394L180 -630L480 -866L780 -630ZM480 -486L663.1 -630L480 -774L296.9 -630ZM480 -244L180 -480L238 -526L480 -335.6L722 -526L780 -480ZM480 -94L180 -330L238 -376L480 -185.6L722 -376L780 -330Z",
	),
};

function layers(path: string): ComponentType {
	return function LayersIcon() {
		return (
			<svg aria-hidden="true" fill="currentColor" focusable="false" height={20} viewBox="0 -960 960 960" width={20}>
				<path d={path} />
			</svg>
		);
	};
}

function CaretIcon() {
	return (
		<svg aria-hidden="true" fill="currentColor" height={10} viewBox="0 0 10 10" width={10}>
			<path d="M3 2l4.5 3L3 8V2z" />
		</svg>
	);
}

type PendingSettleModal = {
	readonly session: string;
	readonly sessionName: string;
};

let openRailSettleModal: ((target: PendingSettleModal) => void) | null = null;

const SETTLE_RAIL_ACTION: RailAction = {
	id: agentsDockPlugin.id("rail-settle"),
	title: messages.message("railActionTitle"),
	order: 85,
	appliesTo: (row) => row.kind === "workspace" && row.workspaceKind === SessionWorkspace.name,
	run: async (row) => {
		if (row.kind !== "workspace") return;
		openRailSettleModal?.({ session: row.workspace, sessionName: row.name });
	},
};

const WS_INFO_READ = ["info"] as const;

function ComposerSettleBanner({ where }: ComposerButtonProps) {
	if (!where.session) return null;
	return <ComposerSettleBannerInner session={where.session} />;
}

function ComposerSettleBannerInner({ session }: { readonly session: SessionId }) {
	const { t } = useMessages(messages);
	const configHold = useSettleConfig();
	const wsHold = useWorkspace(session, WS_INFO_READ);
	const locHold = useConversationLocation(session, undefined);
	const [status, setStatus] = useState<SessionSettleStatus | null>(null);
	const [modalOpen, setModalOpen] = useState(false);

	const read = configHold.kind === "ready" ? configHold.held.can.read : undefined;
	const pollSec = configHold.kind === "ready" ? configHold.held.data.pollIntervalSec : 60;
	const sessionName = wsHold.kind === "ready" ? wsHold.held.data.info.name : "";
	const folder = locHold.kind === "ready" ? (locHold.chosen?.folder ?? "") : "";

	useEffect(() => {
		if (!read) {
			setStatus(null);
			return;
		}
		let cancelled = false;
		const check = () => {
			void read
				.inspectSession(
					{
						session,
						...(sessionName ? { sessionName } : {}),
						...(folder ? { folder } : {}),
					},
					BACKGROUND_CONTEXT,
				)
				.then((res) => {
					if (!cancelled) setStatus(res);
				})
				.catch(() => {});
		};
		check();
		const timer = setInterval(check, Math.max(15, pollSec) * 1000);
		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, [folder, pollSec, read, session, sessionName]);

	if (!status || !status.settled) return null;

	return (
		<>
			<div className={settleStyles.composerBar} data-settle-composer-bar="">
				<span className={settleStyles.composerBarInfo}>
					<CheckIcon size={13} />
					<span>{status.reasons.join(" · ")}</span>
				</span>
				<button
					className={`${settleStyles.btn} ${settleStyles.btnPrimary}`}
					onClick={() => setModalOpen(true)}
					type="button"
				>
					<ArchiveIcon size={13} />
					<span>{t("settleConfirm")}</span>
				</button>
			</div>
			{modalOpen ? (
				<SettleModal
					folder={folder || status.folder}
					initialStatus={status}
					onClose={() => setModalOpen(false)}
					session={session}
					sessionName={sessionName || status.sessionName}
				/>
			) : null}
		</>
	);
}

function SettleRailModalHost() {
	const [target, setTarget] = useState<PendingSettleModal | null>(null);
	useEffect(() => {
		openRailSettleModal = (next) => setTarget(next);
		return () => {
			if (openRailSettleModal !== null) openRailSettleModal = null;
		};
	}, []);
	if (!target) return null;
	return <SettleModal onClose={() => setTarget(null)} session={target.session} sessionName={target.sessionName} />;
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(Components, [componentOf(RailFootView, AgentsRailFoot, { replaces: true })]);
	preferenceSection(self, {
		name: "settle",
		title: messages.message("settleSection"),
		icon: ArchiveIcon,
		component: SettleSection,
	});
	composerPart(self, {
		slot: "below",
		part: agentsDockPlugin.id("composer-settle-banner"),
		component: ComposerSettleBanner,
	});
	self.contribute(CodingRailActions, [SETTLE_RAIL_ACTION]);
	pageHold(self, SettleRailModalHost);
});
