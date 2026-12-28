# Agents Dock

Pinned sidebar dock showing active, done, failed, and idle agent sessions across all workspaces, inspired by Herdr.

## What it adds

- **Pinned Agents Dock** (`RailFootView` replacement): sits pinned at the bottom of the Coding sidebar above the standard footer controls.
  - **Working**: sessions currently running (live comet mark).
  - **Done**: sessions with an unread answer (blue dot).
  - **Ready to settle**: sessions whose GitHub PR is merged (via `gh`) or Linear issue is closed/completed, with a 1-click archive button and optional git worktree/local branch cleanup modal.
  - **Failed**: sessions that hit an error.
  - **Idle**: recent idle sessions, collapsed by default and expandable on click.
  - Shows parent workspace + session name + relative activity time; clicking any row jumps straight to that session.
- **Settings → Settle**: switch between **1-Click** and **Auto-archive** modes, configure PR-closed triggers, auto-archive git worktree/branch cleanup defaults, check interval, server-side Linear API key, on-demand scanner, and recently settled history.
- **In-session composer bar & sidebar menu**: shows a green **Settle & Archive** bar below the composer in settled sessions and adds **Settle & Archive…** to session row menus.
- **Compact sidebar badge**: when the desktop sidebar is collapsed, displays a compact active count badge if any agents are working or done.
- **Live Selection** (`brandon.agents-dock.all-agent-sessions`): queries all non-archived `SessionWorkspace` rows below Pi, ordered by most recently active.
