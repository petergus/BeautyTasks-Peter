import { describe, expect, it } from "vitest";
import { App, TFile, TFolder } from "obsidian";
import { moveTaskNoteToProject } from "../src/taskService";
import { EFFECTIVE_DEFAULTS } from "../src/settingsDelta";
import type { BeautyTasksSettings } from "../src/types";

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
  const addFile = (path: string): TFile => {
    const file = makeFile(path);
    files.set(path, file);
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
      renameFile: async (file: TFile, nextPath: string) => {
        if (files.has(nextPath)) throw new Error("File already exists");
        const oldPath = file.path;
        files.delete(oldPath);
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
  return { app, settings, files, renames, addFile, addFolder };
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
