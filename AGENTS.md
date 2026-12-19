# BeautyTasks Fork — Agent Guide

Working fork of BeautyTasks (`petergus/BeautyTasks-Peter`, branch `phase1/folder-projects`, branched off upstream `1.46.3`, currently `1.46.7`).

## What This Fork Adds (Capabilities & Features)

1. **Folder-based task storage & cascading moves (`taskStorageMode`)**
   - Modes: `"global"` (`itemsFolder`), `"project"` (same folder as resolved project/area note), `"subfolder"` (relative subfolder like `Tasks` under the project/area folder). Unassigned tasks always go to `itemsFolder`.
   - Reassigning a task's project validates the destination before mutating frontmatter, moves the task note on disk, and cascades the `project:` update and folder move to all `descendants()`.
   - Duplicating a task after changing its project snapshots the original subtask subtree first so subtasks are preserved.
2. **Configurable project & area display names (`projectNameMode`, `projectNameProperty`)**
   - Modes: `"filename"` (upstream default), `"property"` (frontmatter key, default `title`, keeping `PROJECT.md` intact), and `"folder"` (parent folder name, creating `<projectsFolder>/<slug>/PROJECT.md`).
   - Creating and renaming projects respects the active mode (e.g., updates frontmatter in `"property"` mode instead of renaming `PROJECT.md`; safely renames the folder in `"folder"` mode).
   - All project identity and links use unambiguous vault paths, never display names.
3. **Custom task properties in UI, defaults, and search**
   - `taskDefaultProperties`: optional scalar YAML defaults applied non-destructively on task creation and in `Turn current note into a task` (`cmd_make_task`).
   - `visibleProperties` (Setting: *Displayed task properties*, default `[]`): opts specific frontmatter keys into clickable inline row badges, right-click context menu submenus, and quick editors in `TaskModal`.
   - `TaskSearchModal` indexes `description`, `noteSnippet`, and `key:value` custom properties.
   - Untouched custom frontmatter keys are always preserved on edits.
4. **Structured custom-property filter builder**
   - Filter modal and page filter panel provide structured rows (`property` · `is` / `is not` / `is empty` / `is set` · `value` with vault value autocomplete).
   - Backwards-compatible YAML serialization: `properties:` for equality and `null` (empty), plus `properties_not:` for negation (`is not`) and non-empty (`null` under `properties_not`).
5. **Active-note / active-folder project context**
   - Invoking **Quick add** or **New task** while focused on a Markdown note resolves the active note's project (project note itself, task note's project, or unique non-archived ancestor-folder project note) instead of defaulting to Inbox.
6. **Companion Note Split (`NoteSplitController`)**
   - Opens the selected task's Markdown note in Obsidian's **right sidebar** (`getRightLeaf(false)`) alongside List, Board, and Calendar views (never splitting the main workspace); releases ownership automatically if the user navigates that tab to a non-task note.
   - Single-click previews without stealing list focus; double-click opens `TaskModal` without bouncing; keyboard triage supports `ArrowUp`/`ArrowDown`/`j`/`k`, `Space` (toggle done), `Enter` (`TaskModal`), `ArrowRight`/`e` (focus note editor), `Escape` (close).
   - `TaskModal` exposes a directly visible **Open in note split** chip button for every existing task, including empty notes.
7. **Dry-run "Audit / sync task locations" command (`audit-task-locations`)**
   - Scans non-template tasks against `taskStorageMode` using frontmatter `project:` as authoritative; opens a dry-run preview modal listing proposed moves, collision renames, and unresolved/blocked links before moving anything.
8. **Bulk task selection & actions (`BulkActions` / `BulkSelection`)**
   - Header select toggle (`list-checks`) or `Shift+click` on any task row/card enters multi-select mode with range selection (`Shift+click`), individual toggle, and `Esc` to cancel.
   - Bulk action bar supports rescheduling and setting priority across all selected tasks, automatically pruning stale/deleted paths before applying.
9. **Performance & i18n**
   - `TaskIndex` caches body metadata (`commentCounts`, `noteBodies`, `noteSnippets`) by `${mtime}:${size}` across rebuilds and bounds cold-start reads in batches of 32; `noteBodySnippet` skips fenced code blocks and strips inline Markdown.
   - All fork and Phase 1 strings are translated across all 10 locales (`en`, `de`, `es`, `pt`, `fr`, `tr`, `zh`, `ru`, `ja`, `it`) and enforced by `tests/i18nCoverage.test.ts`.

## Key Module Map

| File | Responsibility |
| --- | --- |
| `src/taskService.ts` | Project naming/create/rename, `resolveTaskDestination`, `moveTaskNoteToProject`, `projectForFilePath`, task CRUD |
| `src/taskProperties.ts` | Custom property parsing, validation, vault value collection, structured filter UI & matching |
| `src/noteSplit.ts` | `NoteSplitController` lifecycle & `planNoteSplitKey` pure keyboard planner |
| `src/bulkActions.ts` / `src/bulkSelection.ts` | Multi-select mode (`Shift+click` ranges), bulk action bar (reschedule/priority), stale-path pruning |
| `src/locationAudit.ts` / `src/locationAuditModal.ts` | Pure dry-run planner (`planTaskLocationAudit`) & confirmation modal |
| `src/taskIndex.ts` | Task index, `mtime`/`size`-cached bounded `readBodyMeta`, race guards |
| `src/detailLog.ts` | Body/log splitting, fence-aware `extractNoteBody` & `noteBodySnippet` |
| `src/filterEngine.ts` / `src/pageOptions.ts` | Filtering (`properties` / `properties_not`), sorting, YAML criteria serialization |
| `src/rowPlan.ts` / `src/rowSignature.ts` | Task row layout plan & incremental repaint signatures (includes `visibleProperties`) |
| `src/settingsDelta.ts` / `src/types.ts` | Sparse `data.json` persistence & `DEFAULT_SETTINGS` |
| `src/i18n.ts` | 10-locale string tables (`en` canonical) |
| `tests/stubs/obsidian.ts` | Minimal Obsidian stub for Vitest (note: `parseYaml` is not stubbed) |

## Invariants & Guardrails

- **Generic properties only:** Never hardcode `human`/`agent` workflow logic into the plugin.
- **Frontmatter is authoritative:** Never silently change a task's `project:` based on its physical folder.
- **Preserve user metadata:** Never drop unknown frontmatter keys or touch user body prose outside the log block.
- **Keep upstream diffs clean:** Prefer isolated modules (`noteSplit.ts`, `taskProperties.ts`, `locationAudit.ts`) over growing `main.ts`.
- **ESLint rules:** `eslint-plugin-obsidianmd` forbids `eslint-disable` comments (`no-restricted-disable`) and enforces `window.setTimeout` / `createEl` / strict type-checked promises.
- **Obsidian vault hygiene:** Never place plugin backup directories inside `<vault>/.obsidian/plugins/` (Obsidian scans every subfolder for `manifest.json`). Keep backups in `../backups/`. Never modify a user's personal vault notes/templates without explicit approval.

## Verification & Workflow

Run before every commit:
```bash
npm test && npm run lint && npx tsc -noEmit -skipLibCheck
```

Build production bundle (`main.js`) only for packaging/release commits (update `manifest.json`, `package.json`, `package-lock.json`, `versions.json`, and `main.js` together):
```bash
npm run build
```

## Git Commits

- In any project initialized with Git (`.git`), commit your changes after completing each build phase or feature (`feat`).
- Keep commits atomic; reserve `main.js` rebuilds for explicit release commits.
- Do not push to remote, publish releases, or open PRs without explicit user approval.
