// Web facet for Agents Dock: replaces the coding app's RailFootView to pin a live Active Agents dock card at the
// bottom of the sidebar (above the standard Pi/Collapse/Inbox/Things/Settings footer bar).

import { IconButton, type IconButtonProps, Sidebar, Stack, Tooltip } from "@earendil-works/elanor-react";
import { bool, defineFacet, PI_WORKSPACE, sessionOf, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ConversationChoice, ROOT_MAIN, type SessionSummary } from "@earendil-works/pi-roam/v1/sessions";
import {
	Components,
	componentOf,
	DockToRightIcon,
	homePath,
	InboxIcon,
	PiMark,
	preHoldLocate,
	SettingsIcon,
	useHeld,
	useLinkHref,
	useLinks,
	useMessages,
	usePageSlot,
	usePreHold,
	useSelection,
	useTargetNames,
	plugin as webPlugin,
} from "@earendil-works/pi-roam/v1/web";
import { type RailFootModel, RailFootView } from "@earendil-works/pi-roam/v1/web/coding";
import { ProviderMark } from "@earendil-works/pi-roam/v1/web/providers";
import { reasonOf, TimeAgo, useFailureWords } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ComponentType, type MouseEvent, type ReactNode, useCallback, useMemo, useState } from "react";
import { AllAgentSessions } from "./contract.ts";
import styles from "./dock.module.css";
import { formatProviderLabel, type GroupedSessions, groupSessions, type SessionListRow } from "./grouping.ts";
import { messages } from "./messages.ts";
import { agentsDockPlugin } from "./plugin.ts";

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
	const [loadingMore, setLoadingMore] = useState(false);

	const activeCount = grouped.working.length + grouped.done.length;

	// Resolve parent workspace names in a single batched live hold for visible cards.
	const parentIds = useMemo(() => {
		const seen = new Set<WorkspaceId>();
		const out: WorkspaceId[] = [];
		const list = [
			...grouped.working,
			...grouped.done,
			...(failedOpen ? grouped.failed : EMPTY_ROWS),
			...(idleOpen ? grouped.idle : EMPTY_ROWS),
		];
		for (const row of list) {
			if (row.parent !== PI_WORKSPACE && !seen.has(row.parent)) {
				seen.add(row.parent);
				out.push(row.parent);
			}
		}
		return out;
	}, [grouped, failedOpen, idleOpen]);

	const targetNames = useTargetNames({ workspaces: parentIds });

	const handleMore = useCallback(() => {
		if (!more || loadingMore) return;
		setLoadingMore(true);
		const controller = new AbortController();
		void (more as (ctx: { signal: AbortSignal }) => Promise<null>)({ signal: controller.signal }).finally(() => {
			setLoadingMore(false);
		});
	}, [more, loadingMore]);

	const hasPills = grouped.failed.length > 0 || grouped.idle.length > 0;

	return (
		<section aria-label={t("dockHeading")} className={styles.dock} data-agents-dock="">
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
				<div className={styles.dockBody} data-agents-dock-body="">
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
										key={row.row}
										parentName={targetNames.workspaces.get(row.parent)?.name}
										row={row}
										status="unread"
									/>
								))}
							</ul>
						</div>
					) : null}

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
							{grouped.idle.length > 0 ? (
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
									<span className={styles.idlePillLabel}>{t("idleHeading", grouped.idle.length)}</span>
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
										key={row.row}
										parentName={targetNames.workspaces.get(row.parent)?.name}
										row={row}
										status="failed"
									/>
								))}
							</ul>
						</div>
					) : null}

					{idleOpen && grouped.idle.length > 0 ? (
						<div className={styles.group} data-agents-group="idle">
							<ul className={styles.list}>
								{grouped.idle.map((row) => (
									<AgentCard
										frame={frame}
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
		</section>
	);
}

const MODEL_READ = ["model"] as const;
const EMPTY_THINGS: readonly ThingId[] = [];

/** One two-line clickable session card in the Agents Dock. */
function AgentCard({
	row,
	parentName,
	status,
	frame,
}: {
	readonly row: SessionListRow;
	readonly parentName: string | undefined;
	readonly status: "working" | "unread" | "failed" | "idle";
	readonly frame: RailFootModel["frame"];
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const preHold = usePreHold();
	const target = useMemo(() => ({ kind: "workspace" as const, workspace: row.row }), [row.row]);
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

	return (
		<li>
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
		</li>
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

export default defineFacet((_host, self) => {
	self.contribute(Components, [componentOf(RailFootView, AgentsRailFoot, { replaces: true })]);
});
