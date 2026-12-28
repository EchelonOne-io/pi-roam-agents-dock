# Agents Dock

Pinned sidebar dock showing active, done, failed, and idle agent sessions across all workspaces, inspired by Herdr.

## What it adds

- **Pinned Agents Dock** (`RailFootView` replacement): sits pinned at the bottom of the Coding sidebar above the standard footer controls.
  - **Working**: sessions currently running (live comet mark).
  - **Done**: sessions with an unread answer (blue dot).
  - **Failed**: sessions that hit an error.
  - **Idle**: recent idle sessions, collapsed by default and expandable on click.
  - Shows parent workspace + session name + relative activity time; clicking any row jumps straight to that session.
- **Compact sidebar badge**: when the desktop sidebar is collapsed, displays a compact active count badge if any agents are working or done.
- **Live Selection** (`brandon.agents-dock.all-agent-sessions`): queries all non-archived `SessionWorkspace` rows below Pi, ordered by most recently active.
