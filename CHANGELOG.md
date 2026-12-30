## [0.4.0]

### Added

- Choose what the idle timeout does: archive a session, or delete it permanently.
- `kept-sessions`, a registry other plugins add to: a session one of them keeps is never offered as settled or settled
  automatically. Crew keeps its leads this way.

## [0.3.1]

### Fixed

- Enlarged Archive & Delete hover buttons on Agents Dock cards (28×28px hit target with bordered backdrop) so they are easier to click.
- Run `removeWorkspace` before navigating away when deleting the active session so the confirmation sheet never aborts mid-delete.

## [0.3.0]

### Added

- Hover/focus **Archive** (1-click) and **Delete** (with confirmation sheet) controls directly on every Agents Dock session card.

### Fixed

- Limit the 5-minute post-merge timestamp anchor guard to auto-archive mode so 1-click **Ready to settle** always surfaces merged PRs and closed Linear issues.

## [0.2.0]

### Added

- Resizable Agents Dock height via top drag handle, keyboard arrows, and double-click reset (saved per device).
- GitHub branch, pull request, and PR check status badges on Agents Dock cards.
- Settle workflow with PR/Linear detection, Ready to settle section, auto-archive, git worktree/branch cleanup, and shared worktree / inactivity settlement guards.
- Card-based dock layout with orbital working spinner and compact Failed/Idle pills.

## [0.1.0]

### Added

- Initial release: pinned sidebar Agents Dock with live status and provider marks.
