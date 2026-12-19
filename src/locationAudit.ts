import { App, TFile, TFolder } from "obsidian";
import type { BeautyTasksSettings, Task } from "./types";
import {
  isInboxLink,
  isUnderFolder,
  moveTaskNoteToProject,
  projectLinkTarget,
  resolveProjectPath,
  validateTaskDestination,
} from "./taskService";
import { t } from "./i18n";

export interface PlannedTaskMove {
  task: Task;
  file: TFile;
  projectPath: string | null;
  from: string;
  toFolder: string;
  proposedPath: string;
  collision: boolean;
}

export interface AuditIssue {
  task: Task;
  path: string;
  kind: "unresolved" | "blocked";
  rawProject: string | null;
  reason: string;
}

export interface LocationAuditPlan {
  storageMode: BeautyTasksSettings["taskStorageMode"];
  okCount: number;
  moves: PlannedTaskMove[];
  issues: AuditIssue[];
}

export interface LocationAuditResult {
  moved: number;
  skipped: number;
  failed: number;
}

function parentDirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(0, slash) : "";
}

function predictDestinationPath(
  app: App,
  file: TFile,
  destFolder: string,
  claimedLower: Set<string>,
): { path: string; collision: boolean } {
  const slash = file.path.lastIndexOf("/");
  const fileName = slash >= 0 ? file.path.slice(slash + 1) : file.path;
  const dot = fileName.lastIndexOf(".");
  const ext = file.extension || (dot > 0 ? fileName.slice(dot + 1) : "md");
  const stem = file.basename || (dot > 0 ? fileName.slice(0, dot) : fileName);
  const targetFolder = destFolder
    ? app.vault.getAbstractFileByPath(destFolder)
    : (typeof app.vault.getRoot === "function" ? app.vault.getRoot() : null);

  const isTaken = (candidatePath: string, candidateName: string): boolean => {
    const lowerPath = candidatePath.toLowerCase();
    if (claimedLower.has(lowerPath)) return true;
    const existing = app.vault.getAbstractFileByPath(candidatePath);
    if (existing && existing !== file) return true;
    if (targetFolder instanceof TFolder && Array.isArray(targetFolder.children)) {
      const lowerName = candidateName.toLowerCase();
      return targetFolder.children.some((c) => c !== file && c.name?.toLowerCase() === lowerName);
    }
    return false;
  };

  for (let n = 1; ; n++) {
    const name = stem + (n === 1 ? "" : " " + n) + "." + ext;
    const candidatePath = destFolder ? destFolder + "/" + name : name;
    if (isTaken(candidatePath, name)) continue;
    claimedLower.add(candidatePath.toLowerCase());
    return { path: candidatePath, collision: n > 1 };
  }
}

/** Dry-run planner comparing each task's authoritative `project:` frontmatter against its
 *  physical vault folder. Never mutates files or changes frontmatter based on folder location. */
export function planTaskLocationAudit(
  app: App,
  settings: BeautyTasksSettings,
  tasks: readonly Task[],
): LocationAuditPlan {
  const moves: PlannedTaskMove[] = [];
  const issues: AuditIssue[] = [];
  let okCount = 0;
  const claimedLower = new Set<string>();

  for (const task of tasks) {
    if (isUnderFolder(task.path, settings.templatesFolder)) continue;
    const file = app.vault.getAbstractFileByPath(task.path);
    if (!(file instanceof TFile)) continue;

    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    const rawProject: unknown = fm ? fm.project : undefined;
    const rawStr = typeof rawProject === "string" ? rawProject.trim() : "";
    const rawTarget = rawStr ? projectLinkTarget(rawStr) : null;

    // Distinguish truly unassigned/inbox tasks from broken or ambiguous project links.
    let resolvedProject: string | null = null;
    if (rawStr && !isInboxLink(rawTarget ?? rawStr)) {
      resolvedProject = resolveProjectPath(app, rawStr, file.path);
      if (!resolvedProject) {
        issues.push({
          task,
          path: file.path,
          kind: "unresolved",
          rawProject: rawStr,
          reason: t("err_task_project_unresolved", rawTarget ?? rawStr),
        });
        continue;
      }
    } else if (!rawStr && task.project && !isInboxLink(task.project)) {
      resolvedProject = task.project;
    }

    if (settings.taskStorageMode === "global") {
      okCount++;
      continue;
    }

    let dest: { folder: string; project: string | null };
    try {
      dest = validateTaskDestination(app, settings, resolvedProject);
    } catch (error) {
      issues.push({
        task,
        path: file.path,
        kind: "blocked",
        rawProject: rawStr || resolvedProject,
        reason: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    if (parentDirOf(file.path) === dest.folder) {
      okCount++;
      continue;
    }

    const predicted = predictDestinationPath(app, file, dest.folder, claimedLower);
    moves.push({
      task,
      file,
      projectPath: dest.project,
      from: file.path,
      toFolder: dest.folder,
      proposedPath: predicted.path,
      collision: predicted.collision,
    });
  }

  return {
    storageMode: settings.taskStorageMode,
    okCount,
    moves,
    issues,
  };
}

/** Execute confirmed moves sequentially through moveTaskNoteToProject so collisions and link
 *  updates follow the exact same safe path as single-task reassignment. */
export async function executeTaskLocationAudit(
  app: App,
  settings: BeautyTasksSettings,
  moves: readonly PlannedTaskMove[],
): Promise<LocationAuditResult> {
  let moved = 0;
  let skipped = 0;
  let failed = 0;

  for (const item of moves) {
    const prevPath = item.file.path;
    try {
      const nextPath = await moveTaskNoteToProject(app, settings, item.file, item.projectPath);
      if (nextPath !== prevPath) moved++;
      else skipped++;
    } catch {
      failed++;
    }
  }

  return { moved, skipped, failed };
}
