import { describe, expect, it } from "vitest";
import { App, TFile, TFolder } from "obsidian";
import { createTaskNote, resolveTaskDestination, taskFolderPath } from "../src/taskService";
import { EFFECTIVE_DEFAULTS } from "../src/settingsDelta";
import type { BeautyTasksSettings } from "../src/types";

const first = "First/PROJECT.md";
const second = "Second/PROJECT.md";

function fixture() {
  const note = (path: string, basename: string) => Object.assign(new TFile(), { path, basename });
  const files = new Map<string, TFile | TFolder>([
    [first, note(first, "PROJECT")], [second, note(second, "PROJECT")],
    ["Root.md", note("Root.md", "Root")],
    ["First", new TFolder()], ["Second", new TFolder()],
  ]);
  const contents = new Map<string, string>();
  const app = {
    vault: {
      getMarkdownFiles: () => [files.get(first), files.get(second), files.get("Root.md")],
      getAbstractFileByPath: (path: string) => files.get(path) ?? null,
      createFolder: async (path: string) => {
        if (files.has(path)) throw new Error("Already exists");
        files.set(path, new TFolder());
      },
      create: async (path: string, text: string) => {
        if (files.has(path)) throw new Error("Already exists");
        const file = note(path, path.split("/").pop()!.slice(0, -3));
        files.set(path, file);
        contents.set(path, text);
        return file;
      },
    },
    metadataCache: {
      getFileCache: () => ({ frontmatter: { type: "project" } }),
      getFirstLinkpathDest: () => null,
    },
  } as unknown as App;
  const settings: BeautyTasksSettings = { ...EFFECTIVE_DEFAULTS };
  return { app, settings, contents };
}

describe("task file routing", () => {
  it("keeps the global default and sends unassigned notes to the inbox folder in every mode", async () => {
    const { app, settings, contents } = fixture();
    const created = await createTaskNote(app, settings, { title: "Legacy", project: first });
    expect(created.path).toBe("BeautyTasks/Items/Legacy.md");
    expect(contents.get(created.path)).toContain('project: "[[First/PROJECT.md]]"');
    for (const taskStorageMode of ["project", "subfolder"] as const) {
      expect(resolveTaskDestination(app, { ...settings, taskStorageMode }, null))
        .toEqual({ folder: settings.itemsFolder, project: null });
    }
  });

  it("routes to the exact project beside its note, including the vault root", async () => {
    const { app, settings } = fixture();
    settings.taskStorageMode = "project";
    expect((await createTaskNote(app, settings, { title: "Same", project: first })).path).toBe("First/Same.md");
    expect((await createTaskNote(app, settings, { title: "Same", project: second })).path).toBe("Second/Same.md");
    expect((await createTaskNote(app, settings, { title: "At root", project: "Root.md" })).path).toBe("At root.md");
  });

  it("creates nested folders and gives concurrent attempts distinct names", async () => {
    const { app, settings, contents } = fixture();
    settings.taskStorageMode = "subfolder";
    settings.projectTasksSubfolder = "Work/Tasks";
    const fields = { title: "Collision", project: first };
    const files = await Promise.all([createTaskNote(app, settings, fields), createTaskNote(app, settings, fields)]);
    expect(files.map((file) => file.path).sort()).toEqual(["First/Work/Tasks/Collision 2.md", "First/Work/Tasks/Collision.md"]);
    expect(contents.size).toBe(2);
  });

  it("rejects unsafe paths and unknown or ambiguous projects without creating a task", async () => {
    const { app, settings, contents } = fixture();
    settings.taskStorageMode = "subfolder";
    for (const folder of ["../Outside", "Deep/../Outside", "/absolute", "C:/absolute", "a\\b", "a//b"]) {
      expect(taskFolderPath(folder)).toBeNull();
    }
    await expect(createTaskNote(app, settings, { title: "Lost", project: "PROJECT" })).rejects.toThrow(/resolve/);
    await expect(createTaskNote(app, settings, { title: "Lost", project: "Gone/PROJECT.md" })).rejects.toThrow(/resolve/);
    settings.projectTasksSubfolder = "../Outside";
    await expect(createTaskNote(app, settings, { title: "Escaped", project: first })).rejects.toThrow(/relative/);
    expect(contents.size).toBe(0);
  });

  it("keeps template files in their own storage and applies defaults only to tasks", async () => {
    const { app, settings, contents } = fixture();
    settings.taskStorageMode = "subfolder";
    settings.taskDefaultProperties = { owner: "human", created_by: "human", status: "done", due: "reserved" };
    const task = await createTaskNote(app, settings, {
      title: "Explicit", project: first, customProperties: { owner: "agent", nested: ["keep"], status: "cancelled" },
    });
    expect(contents.get(task.path)).toContain('owner: "agent"');
    expect(contents.get(task.path)).toContain('created_by: "human"');
    expect(contents.get(task.path)).toContain('nested: ["keep"]');
    expect(contents.get(task.path)).toContain('status: "todo"');
    expect(contents.get(task.path)).not.toContain("due:");

    const template = await createTaskNote(app, settings, { title: "Draft", project: first }, { folder: "Templates", type: "template" });
    expect(template.path).toBe("Templates/Draft.md");
    expect(contents.get(template.path)).toContain('type: "template"');
    expect(contents.get(template.path)).not.toContain("created_by:");
  });
});
