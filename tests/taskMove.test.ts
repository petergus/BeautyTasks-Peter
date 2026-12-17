import { describe, expect, it } from "vitest";
import { App, TFile, TFolder } from "obsidian";
import { moveTaskNoteToProject, reassignTaskProject, validateTaskDestination, snapshotSubtree } from "../src/taskService";
import { EFFECTIVE_DEFAULTS } from "../src/settingsDelta";
import type { BeautyTasksSettings, Task } from "../src/types";

const first = "First/PROJECT.md";
const second = "Second/PROJECT.md";
const sharedA = "Shared/Alpha.md";
const sharedB = "Shared/Beta.md";
const rootProj = "Root.md";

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
    [sharedA, makeFile(sharedA)],
    [sharedB, makeFile(sharedB)],
    [rootProj, makeFile(rootProj)],
    ["First", makeFolder("First")],
    ["Second", makeFolder("Second")],
    ["Shared", makeFolder("Shared")],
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

  const renames: { from: string; to: string }[] = [];
  const frontmatters = new Map<string, Record<string, unknown>>();
  const addFile = (path: string, fm: Record<string, unknown> = {}): TFile => {
    const file = makeFile(path);
    files.set(path, file);
    frontmatters.set(path, { ...fm });
    syncChildren();
    return file;
  };
  const addFolder = (path: string): TFolder => {
    const folder = makeFolder(path);
    files.set(path, folder);
    syncChildren();
    return folder;
  };

  const projectPaths = new Set([first, second, sharedA, sharedB, rootProj]);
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
      processFrontMatter: async (file: TFile, fn: (fm: Record<string, unknown>) => void) => {
        const fm = frontmatters.get(file.path) ?? {};
        fn(fm);
        frontmatters.set(file.path, fm);
      },
      renameFile: async (file: TFile, nextPath: string) => {
        if (files.has(nextPath)) throw new Error("File already exists");
        const oldPath = file.path;
        files.delete(oldPath);
        const oldFm = frontmatters.get(oldPath);
        if (oldFm) {
          frontmatters.delete(oldPath);
          frontmatters.set(nextPath, oldFm);
        }
        const name = nextPath.split("/").pop()!;
        const dot = name.lastIndexOf(".");
        file.path = nextPath;
        file.name = name;
        file.basename = dot > 0 ? name.slice(0, dot) : name;
        file.extension = dot > 0 ? name.slice(dot + 1) : "md";
        files.set(nextPath, file);
        syncChildren();
        renames.push({ from: oldPath, to: nextPath });
      },
    },
    metadataCache: {
      getFileCache: (file: TFile) =>
        projectPaths.has(file.path) ? { frontmatter: { type: "project" } } : { frontmatter: { type: "task" } },
      getFirstLinkpathDest: () => null,
    },
  } as unknown as App;

  const settings: BeautyTasksSettings = { ...EFFECTIVE_DEFAULTS };
  return { app, settings, files, frontmatters, renames, addFile, addFolder };
}

describe("moveTaskNoteToProject", () => {
  it("moves task notes into the target project's tasks subfolder and creates missing folders", async () => {
    const { app, settings, addFile, addFolder, renames } = fixture();
    settings.taskStorageMode = "subfolder";
    settings.projectTasksSubfolder = "Work/Tasks";
    addFolder("First/Work");
    addFolder("First/Work/Tasks");
    const task = addFile("First/Work/Tasks/Ship feature.md");

    const moved = await moveTaskNoteToProject(app, settings, task, second);
    expect(moved).toBe("Second/Work/Tasks/Ship feature.md");
    expect(task.path).toBe("Second/Work/Tasks/Ship feature.md");
    expect(renames).toEqual([{ from: "First/Work/Tasks/Ship feature.md", to: "Second/Work/Tasks/Ship feature.md" }]);
  });

  it("moves task notes beside the project note in project mode, including vault root", async () => {
    const { app, settings, addFile } = fixture();
    settings.taskStorageMode = "project";
    const task = addFile("First/Plan launch.md");

    expect(await moveTaskNoteToProject(app, settings, task, second)).toBe("Second/Plan launch.md");
    expect(await moveTaskNoteToProject(app, settings, task, rootProj)).toBe("Plan launch.md");
  });

  it("moves unassigned tasks to the inbox folder in project and subfolder modes", async () => {
    const { app, settings, addFile } = fixture();
    settings.taskStorageMode = "subfolder";
    addFile("First/Tasks/Triage.md");
    const task = app.vault.getAbstractFileByPath("First/Tasks/Triage.md") as TFile;

    expect(await moveTaskNoteToProject(app, settings, task, null)).toBe("BeautyTasks/Items/Triage.md");

    settings.taskStorageMode = "project";
    expect(await moveTaskNoteToProject(app, settings, task, first)).toBe("First/Triage.md");
    expect(await moveTaskNoteToProject(app, settings, task, "Inbox")).toBe("BeautyTasks/Items/Triage.md");
  });

  it("does not move files in global mode or when already in the destination folder", async () => {
    const { app, settings, addFile, addFolder, renames } = fixture();
    const customTask = addFile("Custom/Keep here.md");

    expect(await moveTaskNoteToProject(app, settings, customTask, second)).toBe("Custom/Keep here.md");
    expect(renames).toEqual([]);

    settings.taskStorageMode = "subfolder";
    addFolder("Shared/Tasks");
    const sharedTask = addFile("Shared/Tasks/Same dir.md");
    expect(await moveTaskNoteToProject(app, settings, sharedTask, sharedB)).toBe("Shared/Tasks/Same dir.md");
    expect(renames).toEqual([]);
  });

  it("avoids exact, case-insensitive, and concurrent filename collisions", async () => {
    const { app, settings, addFile, addFolder } = fixture();
    settings.taskStorageMode = "subfolder";
    addFolder("First/Tasks");
    addFolder("Second/Tasks");
    addFile("Second/Tasks/Follow up.md");
    addFile("Second/Tasks/follow up 2.md");

    const taskA = addFile("First/Tasks/Follow up.md");
    expect(await moveTaskNoteToProject(app, settings, taskA, second)).toBe("Second/Tasks/Follow up 3.md");

    const taskB = addFile("First/Tasks/Parallel.md");
    const taskC = addFile("Shared/Parallel.md");
    const results = await Promise.all([
      moveTaskNoteToProject(app, settings, taskB, second),
      moveTaskNoteToProject(app, settings, taskC, second),
    ]);
    expect(results.sort()).toEqual(["Second/Tasks/Parallel 2.md", "Second/Tasks/Parallel.md"]);
  });

  it("never moves template notes", async () => {
    const { app, settings, addFile, addFolder, renames } = fixture();
    settings.taskStorageMode = "subfolder";
    addFolder("BeautyTasks");
    addFolder("BeautyTasks/Templates");
    const tpl = addFile("BeautyTasks/Templates/Checklist.md");

    expect(await moveTaskNoteToProject(app, settings, tpl, second)).toBe("BeautyTasks/Templates/Checklist.md");
    const regular = addFile("First/Task.md");
    expect(
      await moveTaskNoteToProject(app, settings, regular, second, { folder: "BeautyTasks/Templates", type: "template" }),
    ).toBe("First/Task.md");
    expect(renames).toEqual([]);
  });

  it("rejects unresolved projects, invalid folders, and blocked folder paths safely", async () => {
    const { app, settings, addFile, renames } = fixture();
    settings.taskStorageMode = "subfolder";
    const task = addFile("First/Tasks/Safe.md");

    await expect(moveTaskNoteToProject(app, settings, task, "PROJECT")).rejects.toThrow(/resolve/);
    await expect(moveTaskNoteToProject(app, settings, task, "Missing/PROJECT.md")).rejects.toThrow(/resolve/);

    addFile("Second/Tasks");
    await expect(moveTaskNoteToProject(app, settings, task, second)).rejects.toThrow(/already exists/);

    settings.projectTasksSubfolder = "../Outside";
    await expect(moveTaskNoteToProject(app, settings, task, first)).rejects.toThrow(/relative/);
    expect(task.path).toBe("First/Tasks/Safe.md");
    expect(renames).toEqual([]);
  });
});

describe("reassignTaskProject and validateTaskDestination", () => {
  it("pre-validates destination before modifying frontmatter on root or descendants", async () => {
    const { app, settings, frontmatters, renames, addFile, addFolder } = fixture();
    settings.taskStorageMode = "subfolder";
    addFolder("First/Tasks");
    const parent = addFile("First/Tasks/Parent.md", { type: "task", project: `[[${first}]]` });
    const child = addFile("First/Tasks/Child.md", { type: "task", project: `[[${first}]]`, parent: "[[First/Tasks/Parent.md]]" });

    // File blocking target folder segment must abort before any frontmatter write.
    addFile("Second/Tasks");
    expect(() => validateTaskDestination(app, settings, second)).toThrow(/already exists/);
    await expect(reassignTaskProject(app, settings, parent, second, [child])).rejects.toThrow(/already exists/);
    expect(frontmatters.get(parent.path)?.project).toBe(`[[${first}]]`);
    expect(frontmatters.get(child.path)?.project).toBe(`[[${first}]]`);
    expect(renames).toEqual([]);
  });

  it("cascades project frontmatter, folder moves, and parent links across multi-level subtasks", async () => {
    const { app, settings, frontmatters, addFile, addFolder } = fixture();
    settings.taskStorageMode = "subfolder";
    addFolder("First/Tasks");
    const parent = addFile("First/Tasks/Parent.md", { type: "task", project: `[[${first}]]` });
    const child = addFile("First/Tasks/Child.md", {
      type: "task", project: `[[${first}]]`, parent: "[[First/Tasks/Parent.md]]",
    });
    const grandchild = addFile("First/Tasks/Grandchild.md", {
      type: "task", project: `[[${first}]]`, parent: "[[Child]]",
    });

    const res = await reassignTaskProject(app, settings, parent, second, [child, grandchild]);
    expect(res).toEqual({ path: "Second/Tasks/Parent.md", project: second });
    expect(parent.path).toBe("Second/Tasks/Parent.md");
    expect(child.path).toBe("Second/Tasks/Child.md");
    expect(grandchild.path).toBe("Second/Tasks/Grandchild.md");

    expect(frontmatters.get(parent.path)?.project).toBe(`[[${second}]]`);
    expect(frontmatters.get(child.path)?.project).toBe(`[[${second}]]`);
    expect(frontmatters.get(child.path)?.parent).toBe("[[Second/Tasks/Parent.md]]");
    expect(frontmatters.get(grandchild.path)?.project).toBe(`[[${second}]]`);
    expect(frontmatters.get(grandchild.path)?.parent).toBe("[[Second/Tasks/Child.md]]");

    // Unassigning moves the entire subtree to the inbox folder and clears project.
    const inboxRes = await reassignTaskProject(app, settings, parent, null, [child, grandchild]);
    expect(inboxRes).toEqual({ path: "BeautyTasks/Items/Parent.md", project: null });
    expect(child.path).toBe("BeautyTasks/Items/Child.md");
    expect(grandchild.path).toBe("BeautyTasks/Items/Grandchild.md");
    expect(frontmatters.get(parent.path)?.project).toBeUndefined();
    expect(frontmatters.get(child.path)?.project).toBeUndefined();
    expect(frontmatters.get(child.path)?.parent).toBe("[[BeautyTasks/Items/Parent.md]]");
    expect(frontmatters.get(grandchild.path)?.parent).toBe("[[BeautyTasks/Items/Child.md]]");
  });

  it("updates descendant project frontmatter without moving files in global mode", async () => {
    const { app, settings, frontmatters, renames, addFile, addFolder } = fixture();
    settings.taskStorageMode = "global";
    addFolder("Custom");
    const parent = addFile("Custom/Parent.md", { type: "task", project: `[[${first}]]` });
    const child = addFile("Custom/Child.md", { type: "task", project: `[[${first}]]`, parent: "[[Custom/Parent.md]]" });

    const res = await reassignTaskProject(app, settings, parent, second, [child]);
    expect(res).toEqual({ path: "Custom/Parent.md", project: second });
    expect(frontmatters.get("Custom/Parent.md")?.project).toBe(`[[${second}]]`);
    expect(frontmatters.get("Custom/Child.md")?.project).toBe(`[[${second}]]`);
    expect(renames).toEqual([]);
  });
});

describe("snapshotSubtree", () => {
  it("preserves subtree structure across source mutations and guards against cycles", () => {
    const mk = (path: string, parent: string | null): Task => ({
      id: path, path, title: path, titleInFm: true, status: "todo", priority: "normal",
      due: null, dueTime: null, scheduled: null, scheduledTime: null, duration: null, start: null,
      project: first, parent, labels: ["a"], description: "", recurrence: null, recurBasis: "due",
      reminders: [], sortOrder: null, created: "", completed: null, cancelled: null, externalId: null,
    });
    const map = new Map<string, Task[]>([
      ["First/Tasks/P.md", [mk("First/Tasks/C.md", "First/Tasks/P.md")]],
      ["First/Tasks/C.md", [mk("First/Tasks/G.md", "First/Tasks/C.md"), mk("First/Tasks/P.md", "First/Tasks/C.md")]],
      ["First/Tasks/G.md", []],
    ]);
    const live = { children: (p: string) => map.get(p) ?? [] };
    const snap = snapshotSubtree(live, "First/Tasks/P.md");

    // Mutate/clear live index (simulating file moves before re-index).
    map.clear();

    expect(snap.children("First/Tasks/P.md").map((t) => t.path)).toEqual(["First/Tasks/C.md"]);
    expect(snap.children("First/Tasks/C.md").map((t) => t.path)).toEqual(["First/Tasks/G.md", "First/Tasks/P.md"]);
    expect(snap.children("First/Tasks/G.md")).toEqual([]);
  });
});
