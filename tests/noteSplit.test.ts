import { describe, expect, it } from "vitest";
import { App, TFile, WorkspaceLeaf } from "obsidian";
import { NoteSplitController, planNoteSplitKey } from "../src/noteSplit";

describe("planNoteSplitKey", () => {
  const paths = ["a.md", "b.md", "c.md"];

  it("navigates forward and backward with Arrow keys and j/k, clamping at ends", () => {
    expect(planNoteSplitKey("ArrowDown", paths, null)).toEqual({ action: "select", path: "a.md" });
    expect(planNoteSplitKey("j", paths, "a.md")).toEqual({ action: "select", path: "b.md" });
    expect(planNoteSplitKey("ArrowDown", paths, "c.md")).toEqual({ action: "select", path: "c.md" });

    expect(planNoteSplitKey("ArrowUp", paths, null)).toEqual({ action: "select", path: "c.md" });
    expect(planNoteSplitKey("k", paths, "b.md")).toEqual({ action: "select", path: "a.md" });
    expect(planNoteSplitKey("ArrowUp", paths, "a.md")).toEqual({ action: "select", path: "a.md" });
  });

  it("handles edit (Enter), toggle done (Space), focus note (ArrowRight/e), and close (Escape)", () => {
    expect(planNoteSplitKey("Enter", paths, "b.md")).toEqual({ action: "edit", path: "b.md" });
    expect(planNoteSplitKey("Enter", paths, null)).toBeNull();
    expect(planNoteSplitKey(" ", paths, "b.md")).toEqual({ action: "toggleDone", path: "b.md" });
    expect(planNoteSplitKey(" ", paths, null)).toBeNull();
    expect(planNoteSplitKey("ArrowRight", paths, "b.md")).toEqual({ action: "focusNote" });
    expect(planNoteSplitKey("e", paths, null)).toEqual({ action: "focusNote" });
    expect(planNoteSplitKey("Escape", paths, "b.md")).toEqual({ action: "close" });
  });

  it("returns null for unrelated keys or empty path lists on movement", () => {
    expect(planNoteSplitKey("x", paths, "a.md")).toBeNull();
    expect(planNoteSplitKey("ArrowDown", [], null)).toBeNull();
    expect(planNoteSplitKey("j", [], "a.md")).toBeNull();
  });
});

interface FakeLeaf {
  parent: object;
  pinned: boolean;
  file: string | null;
  detached: boolean;
  opened: string[];
  getViewState: () => { pinned: boolean; state: { file: string | null } };
  openFile: (file: TFile) => Promise<void>;
  detach: () => void;
}

function makeHarness(taskPaths: string[], bodyPaths: string[] = []) {
  const files = new Map<string, TFile>();
  for (const p of taskPaths) {
    const f = new TFile();
    (f as unknown as { path: string }).path = p;
    files.set(p, f);
  }
  const srcGroup = {};
  const srcLeaf = { parent: srcGroup } as unknown as WorkspaceLeaf;
  const leaves: FakeLeaf[] = [];
  let activeLeaf: unknown = srcLeaf;
  let renderCount = 0;
  let focusSourceCount = 0;

  const makeLeaf = (): FakeLeaf => {
    const leaf: FakeLeaf = {
      parent: {},
      pinned: false,
      file: null,
      detached: false,
      opened: [],
      getViewState: () => ({ pinned: leaf.pinned, state: { file: leaf.file } }),
      openFile: (f: TFile) => {
        leaf.file = f.path;
        leaf.opened.push(f.path);
        return Promise.resolve();
      },
      detach: () => {
        leaf.detached = true;
        const idx = leaves.indexOf(leaf);
        if (idx >= 0) leaves.splice(idx, 1);
      },
    };
    leaves.push(leaf);
    return leaf;
  };

  const app = {
    vault: {
      getAbstractFileByPath: (p: string) => files.get(p) ?? null,
    },
    workspace: {
      iterateAllLeaves: (cb: (l: WorkspaceLeaf) => void) => {
        for (const l of leaves) cb(l as unknown as WorkspaceLeaf);
      },
      setActiveLeaf: (l: WorkspaceLeaf) => { activeLeaf = l; },
      getLeaf: () => makeLeaf() as unknown as WorkspaceLeaf,
      revealLeaf: () => Promise.resolve(),
    },
  } as unknown as App;

  const controller = new NoteSplitController({
    app,
    isMobile: () => false,
    mainViews: () => [],
    activeMain: () => ({ leaf: srcLeaf, contentEl: null }),
    hasTask: (p) => files.has(p),
    hasNoteBody: (p) => bodyPaths.includes(p),
    openTaskPaths: () => taskPaths,
    focusSourceLeaf: (l) => { activeLeaf = l; focusSourceCount++; },
    renderAll: () => { renderCount++; },
  });

  return {
    controller,
    leaves,
    getActiveLeaf: () => activeLeaf,
    getRenderCount: () => renderCount,
    getFocusSourceCount: () => focusSourceCount,
    srcLeaf,
  };
}

describe("NoteSplitController", () => {
  it("opens, reuses an unpinned split leaf, and opens a fresh leaf if pinned", async () => {
    const h = makeHarness(["a.md", "b.md", "c.md"]);
    expect(h.controller.isActive()).toBe(false);
    expect(h.controller.currentPath()).toBeNull();

    await h.controller.open("a.md");
    expect(h.controller.isActive()).toBe(true);
    expect(h.controller.currentPath()).toBe("a.md");
    expect(h.leaves).toHaveLength(1);
    expect(h.getRenderCount()).toBe(1);
    expect(h.getFocusSourceCount()).toBe(1);

    await h.controller.open("b.md");
    expect(h.controller.currentPath()).toBe("b.md");
    expect(h.leaves).toHaveLength(1);
    expect(h.leaves[0].opened).toEqual(["a.md", "b.md"]);

    h.leaves[0].pinned = true;
    await h.controller.open("c.md");
    expect(h.leaves).toHaveLength(2);
    expect(h.controller.currentPath()).toBe("c.md");
  });

  it("tracks rename, delete, external close, and toggle lifecycle", async () => {
    const h = makeHarness(["a.md", "b.md"], ["b.md"]);

    await h.controller.toggle();
    expect(h.controller.isActive()).toBe(true);
    expect(h.controller.currentPath()).toBe("b.md");

    h.controller.onFileRenamed("b.md", "b-renamed.md");
    expect(h.controller.currentPath()).toBe("b-renamed.md");

    h.controller.onFileDeleted("b-renamed.md");
    expect(h.controller.currentPath()).toBeNull();
    expect(h.controller.isActive()).toBe(true);

    // Toggle closes and detaches unpinned leaf
    await h.controller.toggle();
    expect(h.controller.isActive()).toBe(false);
    expect(h.leaves).toHaveLength(0);

    // External close clears state on layout change
    await h.controller.open("a.md");
    h.leaves.length = 0;
    h.controller.onLayoutChange();
    expect(h.controller.isActive()).toBe(false);
    expect(h.controller.currentPath()).toBeNull();
  });
});
