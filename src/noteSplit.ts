import { App, Notice, TFile, WorkspaceLeaf } from "obsidian";
import { t } from "./i18n";
import { tip } from "./tooltip";

/** Pure keyboard-navigation planner and lifecycle controller for the companion Note Split pane. */

export const NOTE_SPLIT_ROW_SEL =
  ".bt-task[data-path], .bt-calview-chip[data-path], .bt-calview-block[data-path], .bt-calview-panel-card[data-path]";

export type NoteSplitKeyAction =
  | { action: "select"; path: string }
  | { action: "edit"; path: string }
  | { action: "toggleDone"; path: string }
  | { action: "focusNote" }
  | { action: "close" };

export function planNoteSplitKey(
  key: string,
  paths: readonly string[],
  currentPath: string | null,
): NoteSplitKeyAction | null {
  if (key === "Escape") return { action: "close" };
  if (key === "ArrowRight" || key === "e") return { action: "focusNote" };
  if (key === "Enter") return currentPath ? { action: "edit", path: currentPath } : null;
  if (key === " ") return currentPath ? { action: "toggleDone", path: currentPath } : null;
  if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "j" && key !== "k") return null;
  if (!paths.length) return null;

  const forward = key === "ArrowDown" || key === "j";
  const idx = currentPath ? paths.indexOf(currentPath) : -1;
  const nextIdx = forward
    ? (idx === -1 ? 0 : Math.min(paths.length - 1, idx + 1))
    : (idx === -1 ? paths.length - 1 : Math.max(0, idx - 1));
  return { action: "select", path: paths[nextIdx] };
}

export interface NoteSplitViewHost {
  leaf: WorkspaceLeaf;
  contentEl: HTMLElement | null;
}

export interface NoteSplitHost {
  app: App;
  isMobile: () => boolean;
  mainViews: () => NoteSplitViewHost[];
  activeMain: () => NoteSplitViewHost | null;
  hasTask: (path: string) => boolean;
  hasNoteBody: (path: string) => boolean;
  openTaskPaths: () => string[];
  focusSourceLeaf: (leaf: WorkspaceLeaf) => void;
  renderAll: () => void;
}

export class NoteSplitController {
  private leaf: WorkspaceLeaf | null = null;
  private path: string | null = null;
  private alive = false;
  private busy = false;

  constructor(private readonly host: NoteSplitHost) {}

  private isLeafAlive(leaf: WorkspaceLeaf | null): leaf is WorkspaceLeaf {
    if (!leaf) return false;
    let found = false;
    this.host.app.workspace.iterateAllLeaves((l) => { if (l === leaf) found = true; });
    return found;
  }

  private leafPath(leaf: WorkspaceLeaf): string {
    const file = (leaf.getViewState().state as { file?: unknown } | undefined)?.file;
    return typeof file === "string" ? file : "";
  }

  private refreshAlive(): boolean {
    const alive = this.isLeafAlive(this.leaf);
    this.alive = alive;
    if (!alive) {
      this.leaf = null;
      this.path = null;
    }
    return alive;
  }

  isActive(): boolean {
    return this.alive;
  }

  currentPath(): string | null {
    return this.alive ? this.path : null;
  }

  private syncFromLeaf(): void {
    if (this.busy || !this.leaf) return;
    const p = this.leafPath(this.leaf);
    if (p && !this.host.hasTask(p)) {
      // User navigated this tab to a regular (non-task) note — release ownership so we
      // never overwrite their note on a subsequent task click.
      this.leaf = null;
      this.path = null;
      this.alive = false;
      this.host.renderAll();
      return;
    }
    const next = p && this.host.hasTask(p) ? p : null;
    if (next === this.path) return;
    this.path = next;
    this.syncHighlight();
  }

  onLayoutChange(): void {
    if (this.busy || !this.leaf) return;
    if (!this.refreshAlive()) return;
    this.syncFromLeaf();
  }

  onActiveLeafChange(leaf: WorkspaceLeaf | null): void {
    if (this.leaf && leaf === this.leaf) this.syncFromLeaf();
  }

  onFileOpen(): void {
    if (this.alive) this.syncFromLeaf();
  }

  onFileDeleted(path: string): void {
    if (this.path === path) {
      this.path = null;
      this.syncHighlight();
    }
  }

  onFileRenamed(oldPath: string, newPath: string): void {
    if (this.path === oldPath) {
      this.path = newPath;
      this.syncHighlight();
    }
  }

  syncHighlight(): void {
    const active = this.isActive();
    const cur = active ? this.path : null;
    for (const view of this.host.mainViews()) {
      const root = view.contentEl;
      if (!root) continue;
      root.querySelectorAll<HTMLElement>(NOTE_SPLIT_ROW_SEL).forEach((el) => {
        el.toggleClass("is-note-selected", !!cur && el.dataset.path === cur);
      });
      root.querySelectorAll<HTMLElement>(".bt-note-split-btn").forEach((btn) => {
        btn.toggleClass("is-active", active);
        btn.setAttr("aria-pressed", String(active));
        tip(btn, active ? t("note_split_close") : t("note_split_open"));
      });
    }
  }

  focus(): void {
    if (!this.refreshAlive() || !this.leaf) return;
    void this.host.app.workspace.revealLeaf(this.leaf);
    this.host.app.workspace.setActiveLeaf(this.leaf, { focus: true });
  }

  async open(path: string, opts: { focus?: boolean; sourceLeaf?: WorkspaceLeaf } = {}): Promise<void> {
    const file = this.host.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    const srcLeaf = opts.sourceLeaf ?? this.host.activeMain()?.leaf ?? null;
    const wasActive = this.refreshAlive();
    const mobile = this.host.isMobile();

    this.busy = true;
    try {
      const canReuse = wasActive && this.leaf
        && !this.leaf.getViewState().pinned
        && (mobile || this.leaf.getRoot() === this.host.app.workspace.rightSplit);
      let targetLeaf: WorkspaceLeaf;
      if (canReuse && this.leaf) {
        targetLeaf = this.leaf;
      } else if (mobile) {
        targetLeaf = this.host.app.workspace.getLeaf("tab");
        this.leaf = targetLeaf;
      } else {
        targetLeaf = this.host.app.workspace.getRightLeaf(false) ?? this.host.app.workspace.getLeaf("split");
        this.leaf = targetLeaf;
      }
      await targetLeaf.openFile(file, { active: opts.focus === true });
      this.alive = true;
      this.path = file.path;
      await this.host.app.workspace.revealLeaf(targetLeaf);
      if (opts.focus) {
        this.host.app.workspace.setActiveLeaf(targetLeaf, { focus: true });
      } else if (!mobile && srcLeaf) {
        this.host.focusSourceLeaf(srcLeaf);
      }
    } finally {
      this.busy = false;
    }

    if (!wasActive) this.host.renderAll();
    else this.syncHighlight();
  }

  async toggle(sourceView?: NoteSplitViewHost): Promise<void> {
    if (this.refreshAlive()) {
      const leaf = this.leaf;
      this.busy = true;
      try {
        this.leaf = null;
        this.path = null;
        this.alive = false;
        if (leaf && !leaf.getViewState().pinned) leaf.detach();
      } finally {
        this.busy = false;
      }
      this.host.renderAll();
      return;
    }

    const view = sourceView ?? this.host.activeMain() ?? undefined;
    let initialPath: string | undefined;
    if (view?.contentEl) {
      const rows = Array.from(view.contentEl.querySelectorAll<HTMLElement>(NOTE_SPLIT_ROW_SEL));
      const paths = rows.map((r) => r.dataset.path).filter((p): p is string => !!p);
      initialPath = paths.find((p) => this.host.hasNoteBody(p)) ?? paths[0];
    }
    const openPaths = this.host.openTaskPaths();
    initialPath ??= openPaths.find((p) => this.host.hasNoteBody(p)) ?? openPaths[0];
    if (!initialPath) {
      new Notice(t("msg_note_split_empty"));
      return;
    }
    await this.open(initialPath, { focus: false, sourceLeaf: view?.leaf });
  }
}
