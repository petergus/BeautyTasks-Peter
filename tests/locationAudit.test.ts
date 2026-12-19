import { describe, expect, it } from "vitest";
import { App, TFile, TFolder } from "obsidian";
import { executeTaskLocationAudit, planTaskLocationAudit } from "../src/locationAudit";
import { EFFECTIVE_DEFAULTS } from "../src/settingsDelta";
import type { BeautyTasksSettings, Task } from "../src/types";

const first = "First/PROJECT.md";
const second = "Second/PROJECT.md";

function mkTask(path: string, project: string | null): Task {
  return {
    id: path, path, title: path, titleInFm: true, status: "todo", priority: "normal",
    due: null, dueTime: null, scheduled: null, scheduledTime: null, duration: null, start: null,
    project, parent: null, labels: [], description: "", recurrence: null, recurBasis: "due",
    reminders: [], sortOrder: null, created: "", completed: null, cancelled: null, externalId: null,
  };
}

function fixture() {
  const makeFile = (path: string) => {
    const name = path.split("/").pop()!;
    const dot = name.lastIndexOf(".");
    const basename = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot + 1) : "md";
    return Object.assign(new TFile(), { path, name, basename, extension });
  };
  const makeFolder = (path: string) =>
    Object.assign(new TFolder(), { path, name: path.split("/").pop() ?? "", children: [] as (TFile | TFolder)[] });

  const root = makeFolder("");
  const files = new Map<string, TFile | TFolder>([
    [first, makeFile(first)],
    [second, makeFile(second)],
    ["First", makeFolder("First")],
    ["Second", makeFolder("Second")],
  ]);
  const frontmatters = new Map<string, Record<string, unknown>>([
    [first, { type: "project" }],
    [second, { type: "project" }],
  ]);

  const syncChildren = () => {
    root.children = [];
    for (const entry of files.values()) {
      if (entry instanceof TFolder) entry.children = [];
    }
    for (const [path, entry] of files.entries()) {
      const slash = path.lastIndexOf("/");
      const parent = slash >= 0 ? files.get(path.slice(0, slash)) : root;
      if (parent instanceof TFolder) parent.children.push(entry);
    }
  };
  syncChildren();

  const addFolder = (path: string): TFolder => {
    const folder = makeFolder(path);
    files.set(path, folder);
    syncChildren();
    return folder;
  };
  const addNote = (path: string, fm: Record<string, unknown>): TFile => {
    const file = makeFile(path);
    files.set(path, file);
    frontmatters.set(path, { ...fm });
    syncChildren();
    return file;
  };

  const app = {
    vault: {
      getRoot: () => root,
      getMarkdownFiles: () => [...files.values()].filter((f): f is TFile => f instanceof TFile),
      getAbstractFileByPath: (path: string) => files.get(path) ?? null,
      createFolder: async (path: string) => {
        if (files.has(path)) throw new Error("Already exists");
        addFolder(path);
      },
    },
    fileManager: {
      renameFile: async (file: TFile, nextPath: string) => {
        if (files.has(nextPath)) throw new Error("File already exists");
        const oldPath = file.path;
        files.delete(oldPath);
        const fm = frontmatters.get(oldPath);
        if (fm) { frontmatters.delete(oldPath); frontmatters.set(nextPath, fm); }
        const name = nextPath.split("/").pop()!;
        const dot = name.lastIndexOf(".");
        file.path = nextPath;
        file.name = name;
        file.basename = dot > 0 ? name.slice(0, dot) : name;
        file.extension = dot > 0 ? name.slice(dot + 1) : "md";
        files.set(nextPath, file);
        syncChildren();
      },
    },
    metadataCache: {
      getFileCache: (file: TFile) => {
        const fm = frontmatters.get(file.path);
        return fm ? { frontmatter: fm } : null;
      },
      getFirstLinkpathDest: () => null,
    },
  } as unknown as App;

  const settings: BeautyTasksSettings = { ...EFFECTIVE_DEFAULTS };
  return { app, settings, files, addNote, addFolder };
}

describe("planTaskLocationAudit and executeTaskLocationAudit", () => {
  it("plans moves for mismatched project and unassigned tasks, predicts collisions, skips templates, and flags unresolved links", async () => {
    const { app, settings, addNote, addFolder } = fixture();
    settings.taskStorageMode = "subfolder";
    addFolder("First/Tasks");
    addFolder("Second/Tasks");
    addFolder("BeautyTasks");
    addFolder("BeautyTasks/Items");
    addFolder("BeautyTasks/Templates");

    addNote("First/Tasks/Already ok.md", { type: "task", project: `[[${first}]]` });
    addNote("Second/Tasks/Review.md", { type: "task", project: `[[${second}]]` });
    addNote("First/Tasks/Review.md", { type: "task", project: `[[${second}]]` }); // collides with Second/Tasks/Review.md
    addNote("BeautyTasks/Items/Review.md", { type: "task", project: `[[${second}]]` }); // collides with both -> Review 3.md
    addNote("First/Tasks/Unassigned.md", { type: "task" }); // unassigned -> Inbox folder
    addNote("First/Tasks/Ambiguous.md", { type: "task", project: "[[PROJECT]]" }); // ambiguous link -> unresolved, NOT inbox!
    addNote("First/Tasks/Broken.md", { type: "task", project: "[[Missing/PROJECT.md]]" });
    addNote("BeautyTasks/Templates/TemplateTask.md", { type: "template", project: `[[${second}]]` });

    const tasks = [
      mkTask("First/Tasks/Already ok.md", first),
      mkTask("Second/Tasks/Review.md", second),
      mkTask("First/Tasks/Review.md", second),
      mkTask("BeautyTasks/Items/Review.md", second),
      mkTask("First/Tasks/Unassigned.md", null),
      mkTask("First/Tasks/Ambiguous.md", null),
      mkTask("First/Tasks/Broken.md", null),
      mkTask("BeautyTasks/Templates/TemplateTask.md", second),
    ];

    const plan = planTaskLocationAudit(app, settings, tasks);
    expect(plan.okCount).toBe(2);
    expect(plan.moves.map((m) => ({ from: m.from, to: m.proposedPath, collision: m.collision }))).toEqual([
      { from: "First/Tasks/Review.md", to: "Second/Tasks/Review 2.md", collision: true },
      { from: "BeautyTasks/Items/Review.md", to: "Second/Tasks/Review 3.md", collision: true },
      { from: "First/Tasks/Unassigned.md", to: "BeautyTasks/Items/Unassigned.md", collision: false },
    ]);
    expect(plan.issues.map((i) => ({ path: i.path, kind: i.kind }))).toEqual([
      { path: "First/Tasks/Ambiguous.md", kind: "unresolved" },
      { path: "First/Tasks/Broken.md", kind: "unresolved" },
    ]);

    const res = await executeTaskLocationAudit(app, settings, plan.moves);
    expect(res).toEqual({ moved: 3, skipped: 0, failed: 0 });
    expect(app.vault.getAbstractFileByPath("Second/Tasks/Review 2.md")).toBeInstanceOf(TFile);
    expect(app.vault.getAbstractFileByPath("Second/Tasks/Review 3.md")).toBeInstanceOf(TFile);
    expect(app.vault.getAbstractFileByPath("BeautyTasks/Items/Unassigned.md")).toBeInstanceOf(TFile);
  });

  it("flags blocked destination folders and performs no moves in global mode while still reporting unresolved links", () => {
    const { app, settings, addNote, addFolder } = fixture();
    addFolder("First/Tasks");
    addNote("Second/Tasks", { type: "note" }); // file blocking subfolder creation
    addNote("First/Tasks/Blocked.md", { type: "task", project: `[[${second}]]` });
    addNote("First/Tasks/BadLink.md", { type: "task", project: "[[Gone/PROJECT.md]]" });

    settings.taskStorageMode = "subfolder";
    const subPlan = planTaskLocationAudit(app, settings, [
      mkTask("First/Tasks/Blocked.md", second),
      mkTask("First/Tasks/BadLink.md", null),
    ]);
    expect(subPlan.moves).toEqual([]);
    expect(subPlan.issues.map((i) => i.kind)).toEqual(["blocked", "unresolved"]);

    settings.taskStorageMode = "global";
    const globalPlan = planTaskLocationAudit(app, settings, [
      mkTask("First/Tasks/Blocked.md", second),
      mkTask("First/Tasks/BadLink.md", null),
    ]);
    expect(globalPlan.moves).toEqual([]);
    expect(globalPlan.okCount).toBe(1);
    expect(globalPlan.issues.map((i) => i.kind)).toEqual(["unresolved"]);
  });
});
