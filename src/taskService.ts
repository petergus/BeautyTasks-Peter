import { App, Notice, TFile, TFolder, normalizePath, stringifyYaml } from "obsidian";
import { BeautyTasksSettings, Priority, Task, TaskStatus } from "./types";
import type { ShiftedDates } from "./templatePlan";
import { combineDT, localStamp } from "./format";
import { firstOpenStatus, isDone, isTrashed } from "./statuses";
import { titleKey, fmTitle, findH1Line, replaceHeadingLine, renameHeadingLine, newTaskBody } from "./taskTitle";
import { fieldKey } from "./fieldNames";
import { ScanCache } from "./scanCache";
import { customTaskProperties, propertyRules } from "./taskProperties";
import { t, projectDisplayName } from "./i18n";

export const slugify = (s: string): string =>
  s.replace(/[\\/:*?"<>|#^[\]]/g, "").replace(/\s+/g, " ").trim().slice(0, 80) || "Task";

/** Label-Normalisierung wie bei der Erfassung (klein, ohne #, Leerzeichen→Bindestrich). */
export const normalizeLabel = (s: string): string =>
  slugify(s).toLowerCase().replace(/^#/, "").replace(/\s+/g, "-");

/** Basename (ohne Ordner und `.md`). Die EINE Quelle: Aufgaben verweisen über den Basename auf
 *  Projekt und Elternaufgabe, und genau diese Zeile stand vorher siebenmal im Quelltext – sechsmal
 *  wörtlich gleich, einmal als `projectName` in einer View-Datei, aus der sogar `main.ts` sie zog. */
export const baseName = (path: string): string => path.split("/").pop()!.replace(/\.md$/, "");

export const newId = (p: string): string =>
  p + "-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// Lokales Datum (YYYY-MM-DD), NICHT UTC: toISOString() würde nachts (lokal 00:00 bis
// UTC-Offset) noch „gestern" liefern. Identisch zur iso()-Logik im Datepicker.
export const todayIso = (): string => {
  const d = new Date();
  const z = (n: number): string => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + z(d.getMonth() + 1) + "-" + z(d.getDate());
};

/** Fehlende Kanon-Felder (`id`, `created`) einer Aufgaben-Notiz nachtragen – idempotent.
 *  Für handgeschriebene `type: task`-Notizen, sobald sie erstmals über die App bearbeitet werden:
 *  hält die Identität über Umbenennen und GCal-Sync stabil. `status`/`project` bleiben unberührt. */
export function ensureCanonicalFm(fm: Record<string, unknown>): void {
  if (fm.id == null || fm.id === "") fm.id = newId("t");
  if (typeof fm.created !== "string" || !fm.created) fm.created = localStamp();
}

/** Frontmatter-Block – nur gesetzte Felder. */
export function buildFrontmatter(obj: Record<string, unknown>): string {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) continue;
    clean[k] = v;
  }
  return "---\n" + stringifyYaml(clean) + "---\n";
}

/** Liegt `path` in diesem Ordner (oder IST er es)? Leerer/ungültiger Ordner = nein. Die EINE
 *  Quelle für Ordner-Zugehörigkeit: genutzt von den Ausschluss-Ordnern (taskIndex) und von der
 *  Herkunftsfrage der Titel-Migration (main). Rein – ohne App, damit testbar. */
export function isUnderFolder(path: string, folder: string): boolean {
  return isUnderPrefix(path, folderPrefix(folder));
}

/**
 * Eine Ordnerangabe auf ihre Vergleichsform bringen: normalisiert, ohne Schlusstrich. `""` heisst
 * „keine brauchbare Angabe" und vergleicht sich später mit nichts.
 *
 * Getrennt vom Vergleich, weil beide Hälften unterschiedlich oft laufen: Der ORDNER ändert sich
 * fast nie, der PFAD bei jeder Notiz. Wer über zehntausend Dateien vergleicht, bereitet den Ordner
 * einmal auf und ruft danach nur noch `isUnderPrefix` – `normalizePath` samt Regex und `trim` je
 * Notiz wäre in `TaskIndex.parse`, der heissesten Schleife des Plugins, reine Verschwendung.
 */
export function folderPrefix(folder: string | null | undefined): string {
  const dir = normalizePath((folder ?? "").trim()).replace(/^(?:\.\/)+/, "").replace(/\/+$/, "").trim();
  return !dir || dir === "." ? "" : dir;
}

/** Liegt `path` unter einem BEREITS aufbereiteten Ordner (s. folderPrefix)? Zwei
 *  String-Vergleiche, keine Allokation – für die heissen Pfade. */
export const isUnderPrefix = (path: string, prefix: string): boolean =>
  !!prefix && (path === prefix || path.startsWith(prefix + "/"));

export async function ensureFolder(app: App, path: string): Promise<void> {
  const p = normalizePath(path);
  if (!app.vault.getAbstractFileByPath(p)) {
    try { await app.vault.createFolder(p); } catch { /* existiert evtl. schon */ }
  }
}

export interface TaskFields {
  title: string;
  titleInFrontmatter?: boolean;  // Titel ins Frontmatter (Default) statt in eine „# Überschrift".
                                 // Explizit false setzen die Kopier-Wege, wenn das Original seinen
                                 // Titel im Text führt – die Kopie hält es dann genauso.
  description?: string | null;  // freier Markdown-Text (Body, zwischen Titel und Log)
  status?: TaskStatus;
  due?: string | null;          // Datums-Teil (YYYY-MM-DD)
  dueTime?: string | null;      // "HH:mm" -> wird in due eingebettet (YYYY-MM-DDTHH:mm)
  scheduled?: string | null;
  scheduledTime?: string | null;
  duration?: number | null;     // Minuten (Event-Länge)
  priority?: Priority;
  customProperties?: Readonly<Record<string, unknown>>;
  project?: string | null;   // Pfad der Projekt-/Bereichsnotiz
  labels?: string[];
  recurrence?: string | null;
  recurBasis?: "due" | "done";
  parent?: string | null;    // Pfad der Eltern-Aufgabe
  reminders?: string[];      // rohe Erinnerungs-Strings (siehe reminders.ts)
  sortOrder?: number | null; // manuelle Position (sort_order). Normalfall: weglassen -> lazy, kein
                             // Feld. Nur gesetzt, wenn eine Reihenfolge bewusst materialisiert wird
                             // (z. B. beim Duplizieren eines Unterbaums), s. filterEngine.planReorder.
}

/**
 * Zeitstempel für eine NEU angelegte Aufgabe. Wird sie gleich als erledigt oder abgebrochen
 * angelegt, gehört der Stempel dazu — sonst fehlt er für immer, denn gesetzt wird er sonst nur
 * beim WECHSEL des Status (setTaskStatus).
 *
 * Das wiegt schwerer, als es aussieht: „Erledigt" und der Papierkorb sortieren absteigend nach
 * diesem Feld, und ein fehlender Wert wird zur leeren Zeichenkette — kleiner als jedes Datum. Die
 * Aufgabe rutschte damit ans ENDE einer womöglich hunderte Einträge langen Liste und galt für den
 * Nutzer als verschwunden. „Heute" zeigt Erledigtes ohnehin nur mit passendem Stempel.
 *
 * Genommen wird der Moment des Anlegens — der einzige Zeitpunkt, den wir kennen, und derselbe,
 * den das Abhaken schreiben würde.
 *
 * `cancelled` ist über die Oberfläche derzeit NICHT erreichbar: Die Statusauswahl beim Anlegen
 * zeigt nur `boardStatuses()`, und die filtert abgebrochene Status heraus (so gewollt — der
 * Papierkorb ist kein Zustand, in dem man etwas anlegt). Der Zweig bleibt trotzdem, weil
 * `createTaskNote` jeden Status entgegennimmt: Käme ein abgebrochener je von woanders (Import,
 * künftiger Aufrufer), stünde ohne ihn derselbe Fehler wieder da — unauffindbar am Ende des
 * Papierkorbs.
 */
export function creationStamps(status: TaskStatus, now: string): { completed: string | null; cancelled: string | null } {
  return {
    completed: isDone(status) ? now : null,
    cancelled: isTrashed(status) ? now : null,
  };
}

/**
 * Zeitstempel bei einem Status WECHSEL. Gegenstück zu `creationStamps`, dieselbe Regel:
 * Ein Stempel gehört zu SEINEM Zustand — er kommt beim Eintritt und geht beim Austritt.
 *
 * Zurückgegeben wird ein Patch: Ein Feld fehlt, wenn es unberührt bleiben soll. `null` heißt
 * ausdrücklich „leeren". So kann der Aufrufer den Unterschied zwischen „nicht anfassen" und
 * „entfernen" nicht versehentlich verlieren.
 *
 * Warum das zählt: Beide Listen (Erledigt, Papierkorb) sortieren absteigend nach ihrem Stempel,
 * und ein fehlender Wert ist die leere Zeichenkette — kleiner als jedes Datum. Eine Aufgabe ohne
 * Stempel steht damit am ENDE ihrer Liste und gilt für den Nutzer als verschwunden.
 */
export function transitionStamps(from: TaskStatus, to: TaskStatus, now: string): { completed?: string | null; cancelled?: string | null } {
  const patch: { completed?: string | null; cancelled?: string | null } = {};
  if (isDone(to) && !isDone(from)) patch.completed = now;
  else if (isDone(from) && !isDone(to)) patch.completed = null;
  if (isTrashed(to) && !isTrashed(from)) patch.cancelled = now;
  else if (isTrashed(from) && !isTrashed(to)) patch.cancelled = null;
  return patch;
}

/**
 * Wohin eine neue Notiz geschrieben wird und unter welchem `type` sie steht.
 *
 * Vorgabe ist die Aufgabe des Vaults (`itemsFolder` + `type: task`). Vorlagen geben hier ihren
 * eigenen Ordner und Typwert mit – dadurch legt DIESELBE Funktion Aufgaben wie Vorlagen an, und
 * es gibt keinen zweiten Schreibweg, der irgendwann auseinanderläuft (s. templateService.ts).
 */
export interface NoteTarget { folder: string; type: string; }

/** Nur der Teil eines Index, den der Kopierer braucht. Strukturell statt `TaskIndex` importiert,
 *  damit taskService keine Abhängigkeit auf den Index bekommt – und damit derselbe Kopierer aus
 *  dem Aufgaben- wie aus dem Vorlagen-Index lesen kann. */
export interface ChildSource { children(path: string): Task[]; }

/** Was der Editor von einem Index braucht (Unteraufgaben-Sektion: zeichnen und nachziehen). */
export interface TaskSource extends ChildSource {
  subscribe(cb: () => void): () => void;
  commentsOf(path: string): number;
  descendants(path: string): Task[];
  all(): Task[];
}

/**
 * In welchem Bestand arbeitet der Editor gerade – in den Aufgaben des Vaults oder in einer
 * Vorlage? Genau zwei Dinge unterscheiden die beiden Fälle:
 *
 *   `index`   – woraus die Unteraufgaben gelesen werden
 *   `target`  – wohin neue Notizen geschrieben werden und unter welchem `type`
 *
 * Alles Übrige (Chips, Titel-Kaskade, Kommentar-Log, Speichern) ist identisch: Eine Vorlage IST
 * ein Aufgabenbaum. Diese zwei Angaben durchzureichen genügt deshalb, um denselben Editor auf
 * Vorlagen laufen zu lassen – es braucht keine zweite Maske.
 *
 * Fehlt `target`, wird in die Aufgaben geschrieben (`itemsFolder` + `type: task`).
 */
export interface EditScope { index: TaskSource; target?: NoteTarget; }

/**
 * Was ein Kopiervorgang (`duplicateSubtree`) über das blosse Duplizieren hinaus tun soll.
 * Alles optional – ohne Angabe verhält er sich wie bisher: gleicher Ordner, gleicher Typ,
 * gleiche Daten, gleiches Projekt.
 */
export interface DuplicateOpts {
  /** Zielordner + Typwert. Gesetzt beim Speichern ALS Vorlage. */
  target?: NoteTarget;
  /** Verschobene Daten je Quellpfad. Gesetzt beim ANWENDEN einer Vorlage (s. templatePlan.ts). */
  dates?: Map<string, ShiftedDates>;
  /** Zielprojekt für ALLE Kopien. `undefined` = das des Originals behalten, `null` = Eingang. */
  project?: string | null;
  /** Woraus gelesen wird. Vorgabe ist der Aufgaben-Index; Vorlagen liegen im zweiten. */
  from?: ChildSource;
  /**
   * Womit die ERSTE Ebene gefüllt wird, statt mit den Kindern von `srcParentPath`.
   *
   * Für Projektvorlagen: Die Aufgaben eines Projekts sind keine Kinder der Projektnotiz – sie
   * verweisen mit `project` auf sie. Ohne diese Angabe fände der Kopierer nichts.
   */
  roots?: Task[];
  /**
   * Für Projektvorlagen beim ANWENDEN: Die direkten Kinder der Wurzel bekommen KEINEN `parent`,
   * sondern werden Aufgaben des Zielprojekts. Tiefere Ebenen bleiben Unteraufgaben.
   *
   * Das ist die Umkehrung von `roots`: Beim Speichern hängen wir die Projektaufgaben unter die
   * Vorlagen-Wurzel (nur so bilden sie einen Baum, den `descendants` findet), beim Anwenden
   * lösen wir sie wieder von ihr.
   */
  detachTop?: boolean;
  /** Intern: bereits besuchte Pfade (Kreis-Schutz). Nicht von aussen setzen. */
  seen?: Set<string>;
}

/** Validate before normalizing, since normalization can hide an absolute or traversal path. */
export function taskFolderPath(raw: string, allowRoot = false): string | null {
  const path = raw.trim();
  if (allowRoot && (path === "" || path === "." || path === "/")) return "";
  if (!path || /[\\:*?"<>|\p{Cc}]/u.test(path)
      || path.split("/").some((part) => !part.trim() || /^\.{1,2}$/.test(part.trim()))) return null;
  return path;
}

export function resolveTaskDestination(
  app: App, settings: BeautyTasksSettings, project: string | null | undefined, target?: NoteTarget,
): { folder: string; project: string | null } {
  const assigned = isInboxLink(project) ? null : project;
  const projectPath = assigned ? resolveProjectReference(app, assigned, "") : null;
  if (assigned && !projectPath) throw new Error(t("err_task_project_unresolved", assigned));
  if (projectPath && /[[\]|#]/.test(projectPath)) {
    throw new Error(t("err_task_project_unresolved", projectPath));
  }
  let folder = taskFolderPath(target?.folder ?? settings.itemsFolder, true);
  if (!target && projectPath && (settings.taskStorageMode === "project" || settings.taskStorageMode === "subfolder")) {
    const parent = projectPath.split("/").slice(0, -1).join("/");
    folder = taskFolderPath(parent, true);
    if (folder !== null && settings.taskStorageMode === "subfolder") {
      const subfolder = taskFolderPath(settings.projectTasksSubfolder);
      folder = subfolder === null ? null : [folder, subfolder].filter(Boolean).join("/");
    }
  }
  if (folder === null) throw new Error(t("err_task_folder_invalid"));
  return { folder, project: projectPath };
}

async function ensureTaskFolder(app: App, folder: string): Promise<void> {
  if (!folder) return;
  let path = "";
  for (const part of folder.split("/")) {
    path = path ? path + "/" + part : part;
    const existing = app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFolder) continue;
    if (existing) throw new Error(t("err_task_folder_blocked", path));
    try { await app.vault.createFolder(path); }
    catch (error) {
      // Another creation may have made the folder after our lookup.
      if (!(app.vault.getAbstractFileByPath(path) instanceof TFolder)) throw error;
    }
  }
}

/** Shared writer for task creation and imports. Obsidian's create never modifies an existing file. */
export async function writeNewTaskFile(
  app: App, settings: BeautyTasksSettings, title: string, project: string | null | undefined,
  note: (projectPath: string | null) => { frontmatter: Record<string, unknown>; body: string },
  target?: NoteTarget,
): Promise<TFile> {
  try {
    const dest = resolveTaskDestination(app, settings, project, target);
    await ensureTaskFolder(app, dest.folder);
    const slug = slugify(title);
    const { frontmatter, body } = note(dest.project);
    const defaults = !target || target.type === "task" ? propertyRules(settings.taskDefaultProperties, false) : {};
    const text = buildFrontmatter({ ...defaults, ...frontmatter }) + body;
    for (let n = 1; ; n++) {
      const name = slug + (n === 1 ? "" : " " + n) + ".md";
      const path = dest.folder ? dest.folder + "/" + name : name;
      if (app.vault.getAbstractFileByPath(path)) continue;
      try { return await app.vault.create(path, text); }
      catch (error) {
        // Retry only if another note took the slot; keep other failures visible.
        if (!app.vault.getAbstractFileByPath(path)) throw error;
      }
    }
  } catch (error) {
    new Notice(t("err_task_create", error instanceof Error ? error.message : String(error)));
    throw error;
  }
}

/** Move an existing task note into the target project's configured folder (or inbox folder when
 *  unassigned). No-op in global mode, for templates, or when the note is already in that folder. */
export async function moveTaskNoteToProject(
  app: App, settings: BeautyTasksSettings, file: TFile, project: string | null | undefined, target?: NoteTarget,
): Promise<string> {
  if (target || settings.taskStorageMode === "global" || isUnderFolder(file.path, settings.templatesFolder)) {
    return file.path;
  }
  try {
    const dest = resolveTaskDestination(app, settings, project);
    const slash = file.path.lastIndexOf("/");
    const currentFolder = slash >= 0 ? file.path.slice(0, slash) : "";
    if (currentFolder === dest.folder) return file.path;

    await ensureTaskFolder(app, dest.folder);
    const fileName = slash >= 0 ? file.path.slice(slash + 1) : file.path;
    const dot = fileName.lastIndexOf(".");
    const ext = file.extension || (dot > 0 ? fileName.slice(dot + 1) : "md");
    const stem = file.basename || (dot > 0 ? fileName.slice(0, dot) : fileName);
    const targetFolder = dest.folder
      ? app.vault.getAbstractFileByPath(dest.folder)
      : (typeof app.vault.getRoot === "function" ? app.vault.getRoot() : null);
    const hasCollision = (candidatePath: string, candidateName: string): boolean => {
      const existing = app.vault.getAbstractFileByPath(candidatePath);
      if (existing && existing !== file) return true;
      if (targetFolder instanceof TFolder && Array.isArray(targetFolder.children)) {
        const lower = candidateName.toLowerCase();
        return targetFolder.children.some((child) => child !== file && child.name?.toLowerCase() === lower);
      }
      return false;
    };

    for (let n = 1; ; n++) {
      const name = stem + (n === 1 ? "" : " " + n) + "." + ext;
      const nextPath = dest.folder ? dest.folder + "/" + name : name;
      if (nextPath === file.path) return file.path;
      if (hasCollision(nextPath, name)) continue;
      try {
        await app.fileManager.renameFile(file, nextPath);
        return nextPath;
      } catch (error) {
        // Retry only if another note claimed the slot; keep other failures visible.
        if (!hasCollision(nextPath, name)) throw error;
      }
    }
  } catch (error) {
    new Notice(t("err_task_move", error instanceof Error ? error.message : String(error)));
    throw error;
  }
}

export function validateTaskDestination(
  app: App, settings: BeautyTasksSettings, project: string | null | undefined, target?: NoteTarget,
): { folder: string; project: string | null } {
  const dest = resolveTaskDestination(app, settings, project, target);
  if (dest.folder) {
    let path = "";
    for (const part of dest.folder.split("/")) {
      path = path ? path + "/" + part : part;
      const existing = app.vault.getAbstractFileByPath(path);
      if (existing && !(existing instanceof TFolder)) throw new Error(t("err_task_folder_blocked", path));
    }
  }
  return dest;
}

/** Freeze a task subtree from a live ChildSource before files move or re-index. */
export function snapshotSubtree(source: ChildSource, rootPath: string): ChildSource {
  const byParent = new Map<string, Task[]>();
  const seen = new Set<string>([rootPath]);
  const walk = (parentPath: string): void => {
    const kids = source.children(parentPath);
    byParent.set(parentPath, kids.map((k) => ({ ...k, labels: [...k.labels], reminders: [...k.reminders] })));
    for (const kid of kids) {
      if (seen.has(kid.path)) continue;
      seen.add(kid.path);
      walk(kid.path);
    }
  };
  walk(rootPath);
  return { children: (parentPath: string) => byParent.get(parentPath) ?? [] };
}

function remapMovedParentLink(raw: unknown, movedPaths: ReadonlyMap<string, string>): string | null {
  if (typeof raw !== "string") return null;
  const target = projectLinkTarget(raw);
  if (!target) return null;
  const direct = movedPaths.get(target) ?? (target.endsWith(".md") ? undefined : movedPaths.get(target + ".md"));
  if (direct) return target === direct ? null : raw.replace(target, direct);
  if (!target.includes("/")) {
    const key = baseName(target).toLowerCase();
    const matches = [...movedPaths.entries()].filter(([oldPath]) => baseName(oldPath).toLowerCase() === key);
    if (matches.length === 1 && target !== matches[0][1]) return raw.replace(target, matches[0][1]);
  }
  return null;
}

/** Reassign a task (and all its descendant subtasks) to a project or inbox:
 *  validates the target destination BEFORE mutating any frontmatter, updates `project:`,
 *  keeps `parent:` links intact across moves, and moves files when folder routing is enabled. */
export async function reassignTaskProject(
  app: App,
  settings: BeautyTasksSettings,
  file: TFile,
  project: string | null | undefined,
  descendants: readonly TFile[] = [],
  opts: { skipRootFrontmatter?: boolean; target?: NoteTarget } = {},
): Promise<{ path: string; project: string | null }> {
  const assigned = isInboxLink(project) ? null : (project ?? null);
  let nextProject = assigned;
  if (!opts.target && settings.taskStorageMode !== "global") {
    try {
      nextProject = validateTaskDestination(app, settings, assigned).project;
    } catch (error) {
      new Notice(t("err_task_move", error instanceof Error ? error.message : String(error)));
      throw error;
    }
  }

  const movedPaths = new Map<string, string>();
  const oldRootPath = file.path;
  if (!opts.skipRootFrontmatter) {
    await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      ensureCanonicalFm(fm);
      if (nextProject) fm.project = projectWikiLink(nextProject); else delete fm.project;
    });
  }
  let nextRootPath = file.path;
  try {
    nextRootPath = await moveTaskNoteToProject(app, settings, file, nextProject, opts.target);
  } catch {
    nextRootPath = file.path;
  }
  if (nextRootPath !== oldRootPath) movedPaths.set(oldRootPath, nextRootPath);

  for (const child of descendants) {
    if (child === file) continue;
    const oldChildPath = child.path;
    await app.fileManager.processFrontMatter(child, (fm: Record<string, unknown>) => {
      ensureCanonicalFm(fm);
      if (nextProject) fm.project = projectWikiLink(nextProject); else delete fm.project;
      const remappedParent = remapMovedParentLink(fm.parent, movedPaths);
      if (remappedParent) fm.parent = remappedParent;
    });
    try {
      const nextChildPath = await moveTaskNoteToProject(app, settings, child, nextProject, opts.target);
      if (nextChildPath !== oldChildPath) movedPaths.set(oldChildPath, nextChildPath);
    } catch {
      // Notice already shown by moveTaskNoteToProject; continue migrating remaining descendants.
    }
  }

  return { path: nextRootPath, project: nextProject };
}

/** Neue Aufgaben-Notiz anlegen (kollisionssicherer Dateiname). */
export async function createTaskNote(app: App, settings: BeautyTasksSettings, f: TaskFields, target?: NoteTarget): Promise<TFile> {
  const status = f.status ?? firstOpenStatus();
  const jetzt = localStamp();
  const stamps = creationStamps(status, jetzt);
  return writeNewTaskFile(app, settings, f.title, f.project, (projectPath) => ({
    frontmatter: {
      ...customTaskProperties(f.customProperties ?? {}),
      [fieldKey("type")]: target?.type ?? "task",
      id: newId("t"),
      // Regelfall: der Titel steht hier. Nur wenn er ausdrücklich in den Text soll, bleibt das
      // Feld leer (null wird von buildFrontmatter verworfen) und newTaskBody schreibt die H1.
      [titleKey()]: f.titleInFrontmatter === false ? null : f.title,
      status,
      completed: stamps.completed,   // null -> von buildFrontmatter verworfen
      cancelled: stamps.cancelled,
      priority: f.priority && f.priority !== "normal" ? f.priority : undefined,
      due: f.due ? combineDT(f.due, f.dueTime) : null,
      scheduled: f.scheduled ? combineDT(f.scheduled, f.scheduledTime) : null,
      duration: f.duration ?? null,
      project: projectPath ? projectWikiLink(projectPath) : null,
      parent: f.parent ? "[[" + f.parent + "]]" : null,
      [fieldKey("labels")]: f.labels ?? [],
      recurrence: f.recurrence ?? null,
      recur_basis: f.recurrence && f.recurBasis === "done" ? "done" : null,
      reminders: f.reminders ?? [],
      sort_order: f.sortOrder ?? null,   // null -> von buildFrontmatter verworfen (lazy, kein Feld)
      // Mit Uhrzeit (wie `completed`): sonst sind alle Aufgaben eines Tages beim Sortieren nach
      // „Erstellt" gleichwertig und die Richtung bleibt ohne sichtbare Wirkung. Ältere Notizen
      // behalten ihr reines Datum – der Vergleich in sortTasks kommt mit beidem zurecht.
      created: jetzt,
      description: (f.description ?? "").trim() || null,   // Beschreibung im Frontmatter, nicht im Body
    },
    body: newTaskBody(f.title, f.titleInFrontmatter !== false),
  }), target);
}

/** Titel einer bestehenden Aufgaben-Notiz setzen – nach der Kaskade aus taskTitle.ts.
 *
 *  Der Reihenfolge liegt eine Zusage zugrunde: Steht der Titel im Frontmatter, wird der Body
 *  NICHT angefasst. Ob `title:` existiert, entscheidet deshalb processFrontMatter (die lebende
 *  Quelle) und nicht der metadataCache – ein veralteter Cache dürfte diese Zusage nie brechen.
 *  Die H1 dagegen wird auf dem frischen Dateiinhalt INNERHALB von process() gesucht, kann also
 *  nicht veralten; passt die Zeile wider Erwarten nicht mehr, landet der Titel im Frontmatter,
 *  statt blind irgendwohin geschrieben zu werden. Der Dateiname bleibt unberührt (Slug/Identität). */
export async function setTaskTitle(app: App, file: TFile, title: string): Promise<void> {
  let inFm = false;
  await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
    inFm = fmTitle(fm[titleKey()]) !== null;
    if (inFm) fm[titleKey()] = title;
  });
  if (inFm) return;
  let wrote = false;
  await app.vault.process(file, (c) => {
    const line = findH1Line(c);
    if (line === null) return c;
    const out = replaceHeadingLine(c, line, title);
    if (out === null) return c;
    wrote = true;
    return out;
  });
  if (!wrote) await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => { fm[titleKey()] = title; });
}

/** Erste H1 einer Notiz umschreiben – für Notizen, deren Name aus dem DATEINAMEN kommt (Projekte,
 *  Bereiche, gespeicherte Filter). Dort ist die Überschrift reine Kosmetik. Angefasst wird sie nur,
 *  wenn sie noch den ALTEN Namen trägt: Neue Notizen bekommen gar keine mehr, und wer in einer
 *  bestehenden seine eigene Struktur angelegt hat, behält sie. Zeilengenau statt per Regex über den
 *  ganzen Text – sonst träfe es auch ein „# …" in einem Code-Block. */
export async function retitleHeading(app: App, file: TFile, oldTitle: string, newTitle: string): Promise<void> {
  await app.vault.process(file, (c) => renameHeadingLine(c, findH1Line(c), oldTitle, newTitle));
}

/** Obsidian-Deeplink (obsidian://) zur Aufgabe in die Zwischenablage kopieren –
 *  genutzt vom Task-Modal („+"-Menü) UND vom Zeilen-Kontextmenü. */
export function copyTaskLink(app: App, path: string): void {
  const vault = encodeURIComponent(app.vault.getName());
  const file = encodeURIComponent(path.replace(/\.md$/, ""));
  navigator.clipboard.writeText(`obsidian://open?vault=${vault}&file=${file}`)
    .then(() => new Notice(t("msg_link_copied")))
    .catch((err) => { console.error("BeautyTasks: copy link failed", err); new Notice(t("msg_link_copy_failed")); });
}

/**
 * Die Notiz einer Aufgabe im Editor öffnen.
 *
 * `where` wird unverändert an `getLeaf()` durchgereicht und stammt idealerweise aus
 * `Keymap.isModEvent(e)`: Das liefert genau den Wert, den Obsidian erwartet, und folgt damit
 * der Plattform (Cmd auf macOS, Ctrl sonst) und der Einstellung des Nutzers. Eine eigene
 * Auslegung von ctrlKey/shiftKey wiche irgendwann davon ab – und wäre auf macOS schlicht
 * falsch, wo Ctrl+Klick der Rechtsklick ist.
 *
 * Existiert die Notiz nicht mehr (Index noch nicht nachgezogen), passiert bewusst nichts:
 * Ein Fehlklick auf eine gerade gelöschte Zeile soll nicht mit einer Meldung antworten.
 */
export function openTaskNote(app: App, path: string, where: "tab" | "split" | "window" | boolean = "tab"): void {
  const f = app.vault.getAbstractFileByPath(path);
  if (f instanceof TFile) void app.workspace.getLeaf(where).openFile(f);
}

/** Vorhandene Projekte (Basename, alphabetisch) für den Picker. */
export function listProjects(app: App): string[] {
  return app.vault.getMarkdownFiles()
    .filter((file) => app.metadataCache.getFileCache(file)?.frontmatter?.[fieldKey("type")] === "project")
    .map((file) => file.basename)
    .sort((a, b) => a.localeCompare(b, "de"));
}

export interface ProjItem {
  name: string; path: string; icon: string; color: string | null;
  type: "project" | "area"; hidden: boolean; archived: boolean;
  description: string;   // kurze Beschreibung aus dem Frontmatter (Body bleibt dem Nutzer)
}

const byName = (a: ProjItem, b: ProjItem) => a.name.localeCompare(b.name, "de");
const isInbox = (p: ProjItem) => isInboxName(baseName(p.path));

/** Reservierter Routing-Key des Eingangs (eingebaute Ansicht, KEINE Notiz). Der Doppelpunkt ist
 *  in Datei-Pfaden unzulässig – der Key kann daher nie mit einem echten Projekt-Pfad kollidieren. */
export const INBOX_KEY = "bt:inbox";

/** Pfad einer evtl. noch vorhandenen (alten) Inbox-Projekt-Notiz – nur für die Migration. */
export function inboxNotePath(app: App): string | null {
  return allProjItems(app).find(isInbox)?.path ?? null;
}

/** Ist dieser Projekt-NAME der reservierte Eingang? („Inbox"/„Eingang"). */
export const isInboxName = (name: string | null | undefined): boolean => !!name && /^(inbox|eingang)$/i.test(name);

/** Frontmatter-`type`-Werte, die eine Notiz zu einer verweisbaren Liste machen (Projekt ODER
 *  Bereich). Die EINE Wahrheit – nur ein solches Ziel darf ein Aufgaben-`project`-Link auflösen;
 *  ein Verweis auf irgendeine andere Notiz (z. B. ein altes Fremd-Dashboard) zählt nicht. */
export const isProjectType = (type: unknown): boolean => type === "project" || type === "area";

/** Preserve explicit vault paths. Bare legacy links are accepted only for a unique list.
 * Native resolution handles qualified relative links using the source note's path.
 * Non-list notes cannot become projects, even if Obsidian resolves a link to one. */
export function projectLinkTarget(value: unknown): string | null {
  return typeof value === "string" ? value.match(/^\[\[([^|#\]]+)(?:[|#][^\]]*)?\]\]$/)?.[1].trim() || null : null;
}

const projectPathKey = (path: string): string => path.replace(/\.md$/i, "") + ".md";
const basenameKey = (path: string): string => baseName(path).toLowerCase();

export function resolveProjectReference(app: App, value: string, sourcePath: string): string | null {
  const catalog = projectCatalog(app);
  const exact = catalog.paths.get(projectPathKey(value));
  if (exact && (value.includes("/") || value.endsWith(".md"))) return exact.path;
  if (!value.includes("/")) {
    const candidates = catalog.basenames.get(basenameKey(value));
    if (candidates?.length !== 1) return null;
    const native = app.metadataCache.getFirstLinkpathDest(value, sourcePath);
    return native && catalog.paths.has(native.path) ? native.path : candidates[0].path;
  }
  if (!value.startsWith("./") && !value.startsWith("../")) {
    const suffix = "/" + projectPathKey(value);
    if ((catalog.basenames.get(basenameKey(value)) ?? []).filter((p) => p.path.endsWith(suffix)).length > 1) return null;
  }
  const native = app.metadataCache.getFirstLinkpathDest(value, sourcePath);
  return native && catalog.paths.has(native.path) ? native.path : null;
}

export function resolveProjectPath(app: App, value: unknown, sourcePath: string): string | null {
  const target = projectLinkTarget(value);
  return target ? resolveProjectReference(app, target, sourcePath) : null;
}

export function projectWikiLink(path: string): string { return "[[" + path + "]]"; }

/** „Nicht einsortiert" = im Eingang: kein Projekt ODER Verweis auf die reservierte Inbox-Notiz.
 *  `project` ist ein aufgelöster Pfad (Task.project) ODER ein Basisname (Editor-Feld). */
export const isInboxLink = (project: string | null | undefined): boolean =>
  !project || isInboxName(project.split("/").pop()!.replace(/\.md$/, ""));

/** Alle Projekt-/Bereich-Notizen mit Meta (Typ, Icon, Farbe, Sichtbarkeit, Archiv).
 *
 *  Der Durchlauf ist gemerkt (s. ScanCache): Er geht über JEDE Notiz des Vaults, liefert aber
 *  solange dasselbe, bis sich eine Projekt-/Bereichsnotiz ändert. Die Seitenleiste fragt ihn
 *  bei jeder Index-Meldung – bei jedem Häkchen also, wo sich hier nichts geändert haben kann. */
type ProjectNaming = Pick<BeautyTasksSettings, "projectNameMode" | "projectNameProperty"> & {
  excludeFolders?: readonly string[];
  projectsFolder?: string;
};
const projectNaming = new WeakMap<App, ProjectNaming>();

export function setProjectNaming(app: App, settings: ProjectNaming): void {
  projectNaming.set(app, settings);
  projScan.clear();
}

export function excludedFolderPrefixes(app: App): string[] {
  return (projectNaming.get(app)?.excludeFolders ?? []).map(folderPrefix).filter(Boolean);
}

export function projectName(file: TFile, fm: Record<string, unknown> | undefined, settings?: ProjectNaming): string {
  if (settings?.projectNameMode === "property") {
    const title = fmTitle(fm?.[settings.projectNameProperty]);
    if (title) return title;
    if (/^(?:projects?|areas?|index)$/i.test(file.basename)) {
      const segments = file.path.split("/");
      return segments[segments.length - 2] ?? file.basename;
    }
    return file.basename;
  }
  if (settings?.projectNameMode === "folder") {
    const segments = file.path.split("/");
    return segments[segments.length - 2] ?? file.basename;
  }
  return file.basename;
}

interface PendingProject { type: ProjItem["type"]; name?: string }
const pendingProjects = new WeakMap<TFile, PendingProject>();

export function rememberCreatedProject(file: TFile, type: ProjItem["type"], name?: string): void {
  pendingProjects.set(file, { type, name });
  projScan.clear();
}

const projScan = new ScanCache<ProjItem>(isProjectType, (app) => {
  const settings = projectNaming.get(app);
  const exclude = excludedFolderPrefixes(app);
  return app.vault.getMarkdownFiles().flatMap((f) => {
    if (exclude.some((prefix) => isUnderPrefix(f.path, prefix))) return [];
    const fm = app.metadataCache.getFileCache(f)?.frontmatter;
    const pending = fm ? undefined : pendingProjects.get(f);
    if (fm) pendingProjects.delete(f);
    const ty: unknown = fm ? fm[fieldKey("type")] : pending?.type;
    const type: "project" | "area" | null = ty === "area" ? "area" : ty === "project" ? "project" : null;
    if (!type) return [];
    return [{
      name: (!fm && pending?.name) ? pending.name : projectName(f, fm, settings), path: f.path, type,
      // Bereiche immer circle-small (per CSS gefüllt), unabhängig vom icon-Frontmatter.
      // Projekte: eigenes icon-Frontmatter respektieren, sonst Default „folder".
      icon: type === "area" ? "circle-small" : (typeof fm?.icon === "string" && fm.icon ? fm.icon : "folder"),
      color: typeof fm?.color === "string" ? fm.color : null,
      description: typeof fm?.description === "string" ? fm.description : "",
      hidden: !!fm?.nav_hidden, archived: fm?.status === "archived",
    }];
  });
});

interface ProjectCatalog {
  items: ProjItem[];
  paths: Map<string, ProjItem>;
  basenames: Map<string, ProjItem[]>;
  nameCounts: Map<string, number>;
}

const projectCatalogs = new WeakMap<App, ProjectCatalog>();

function projectCatalog(app: App): ProjectCatalog {
  const items = projScan.get(app);
  const cached = projectCatalogs.get(app);
  if (cached?.items === items) return cached;
  const paths = new Map<string, ProjItem>();
  const basenames = new Map<string, ProjItem[]>();
  const nameCounts = new Map<string, number>();
  for (const item of items) {
    paths.set(item.path, item);
    const key = basenameKey(item.path);
    const list = basenames.get(key) ?? [];
    list.push(item);
    basenames.set(key, list);
    const name = item.name.toLowerCase();
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  const catalog = { items, paths, basenames, nameCounts };
  projectCatalogs.set(app, catalog);
  return catalog;
}

export function allProjItems(app: App): ProjItem[] { return projectCatalog(app).items; }

export function projectItem(app: App, path: string | null | undefined): ProjItem | undefined {
  return path ? projectCatalog(app).paths.get(path) : undefined;
}

export function projectLabel(app: App, path: string | null | undefined, disambiguate = false): string {
  if (!path) return projectDisplayName(path);
  const item = projectItem(app, path);
  if (!item) return projectDisplayName(baseName(path));
  const catalog = projectCatalog(app);
  const duplicate = (catalog.nameCounts.get(item.name.toLowerCase()) ?? 0) > 1;
  return disambiguate && duplicate ? item.name + " (" + path + ")" : item.name;
}

/** Resolve the owning non-archived project or area for a vault file path:
 *  1. The file itself if it is an active project/area note.
 *  2. The nearest ancestor folder containing a unique active project/area note
 *     (returns null if a folder directly contains multiple project/area notes). */
export function projectForFilePath(app: App, filePath: string | null | undefined): string | null {
  if (!filePath) return null;
  const active = allProjItems(app).filter((p) => !p.archived && !isInbox(p));
  if (!active.length) return null;
  const direct = active.find((p) => p.path === filePath);
  if (direct) return direct.path;

  const byDir = new Map<string, ProjItem[]>();
  for (const p of active) {
    const slash = p.path.lastIndexOf("/");
    const dir = slash >= 0 ? p.path.slice(0, slash) : "";
    if (!dir) continue;
    const list = byDir.get(dir) ?? [];
    list.push(p);
    byDir.set(dir, list);
  }

  let slash = filePath.lastIndexOf("/");
  while (slash >= 0) {
    const dir = filePath.slice(0, slash);
    const matches = byDir.get(dir);
    if (matches?.length === 1) return matches[0].path;
    if (matches && matches.length > 1) return null;
    slash = dir.lastIndexOf("/");
  }
  return null;
}

export function uniqueProjectBasename(app: App, path: string): string | null {
  return projectCatalog(app).basenames.get(basenameKey(path))?.length === 1 ? baseName(path) : null;
}

/** Eingang + Bereiche + Projekte (ohne Archivierte) für Picker/Nav. „hidden" bleibt drin;
 *  die Nav filtert es selbst, der Aufgaben-Picker zeigt es weiterhin. */
/** Pfade aller archivierten Projekte/Bereiche – zum Ausblenden ihrer
 *  Aufgaben aus Sammelansichten (Heute, Demnächst, Labels, Projekt-Boards …). */
export function archivedProjectPaths(app: App): Set<string> {
  return new Set(allProjItems(app).filter((p) => p.archived).map((p) => p.path));
}

/** Ergebnis von listProjectsAndAreas – benannt, weil es als Ganzes durchgereicht wird
 *  (Signatur und Zähler der Seitenleiste teilen sich EINEN Durchlauf, s. tryPatchNav). */
export interface ProjLists { bereiche: ProjItem[]; projekte: ProjItem[] }

export function listProjectsAndAreas(app: App): ProjLists {
  const all = allProjItems(app).filter((p) => !p.archived);
  const bereiche = all.filter((p) => p.type === "area").sort(byName);
  // Eine evtl. noch vorhandene (alte) Inbox-Notiz NIE als Projekt anbieten – der Eingang ist
  // eine eingebaute Ansicht ohne Notiz. Die Migration räumt die Notiz ohnehin weg.
  const projekte = all.filter((p) => p.type === "project" && !isInbox(p)).sort(byName);
  return { bereiche, projekte };
}

/** Bekannte Projekt- und Bereichsnamen – die Liste, gegen die `@Projekt` in der Texterkennung
 *  aufgelöst wird. Bewusst nur BESTEHENDE: Ein Tippfehler soll kein Projekt anlegen, sondern
 *  Text bleiben (s. parseQuickEntry). Beide Eingabe-Masken benutzen dieselbe Liste, damit
 *  dieselbe Eingabe überall dasselbe bedeutet. */
export function knownProjectNames(app: App): Record<string, string> {
  const { bereiche, projekte } = listProjectsAndAreas(app);
  const items = [...bereiche, ...projekte];
  const catalog = projectCatalog(app);
  const names = new Map(items.map((p) => [p.name.toLowerCase(), p]));
  return Object.fromEntries(items.flatMap((p) => {
    const entries: [string, string][] = [[p.path, p.path]];
    if (catalog.nameCounts.get(p.name.toLowerCase()) === 1) entries.push([p.name, p.path]);
    const base = uniqueProjectBasename(app, p.path);
    if (base && !names.has(base.toLowerCase())) entries.push([base, p.path]);
    return entries;
  }));
}

/** Verwaltung: aktive (Bereiche + Projekte, ohne Eingang) und archivierte Einträge. */
export function listManaged(app: App): { active: ProjItem[]; archived: ProjItem[] } {
  const all = allProjItems(app).filter((p) => !isInbox(p));
  const active = all.filter((p) => !p.archived)
    .sort((a, b) => (a.type === b.type ? byName(a, b) : a.type === "area" ? -1 : 1));   // Bereiche zuerst
  const archived = all.filter((p) => p.archived).sort(byName);
  return { active, archived };
}

const PROJECT_FM_RESERVED = new Set(["id", "status", "color", "description", "nav_hidden", "created"]);

function writableProjectNameProperty(naming?: ProjectNaming): string | null {
  const key = (naming?.projectNameProperty ?? "title").trim();
  if (!key || key === fieldKey("type") || PROJECT_FM_RESERVED.has(key.toLowerCase())) return null;
  return key;
}

/** Neues Projekt (oder mit asArea=true direkt einen Bereich) anlegen; gibt den Pfad
 *  zurück. Bereiche entstehen sonst per Umwandeln eines Projekts (setProjectType). */
export async function createProjectNote(app: App, settings: BeautyTasksSettings, name: string, asArea = false, color: string | null = null, hidden = false, description = ""): Promise<string> {
  const folder = folderPrefix(settings.projectsFolder);
  if (folder) await ensureFolder(app, folder);
  const displayName = name.trim();
  const base = slugify(displayName);
  const mode = settings.projectNameMode;
  let dest: string;
  let pendingName: string | undefined;

  if (mode === "folder") {
    let projectDir = normalizePath((folder ? folder + "/" : "") + base);
    let n = 2;
    while (app.vault.getAbstractFileByPath(projectDir)) {
      projectDir = normalizePath((folder ? folder + "/" : "") + base + " " + n);
      n++;
      if (n > 200) break;
    }
    await ensureFolder(app, projectDir);
    dest = normalizePath(projectDir + "/" + (asArea ? "AREA.md" : "PROJECT.md"));
    pendingName = projectDir.split("/").pop() ?? base;
  } else {
    dest = normalizePath((folder ? folder + "/" : "") + base + ".md");
    let n = 2;
    while (app.vault.getAbstractFileByPath(dest)) { dest = normalizePath((folder ? folder + "/" : "") + base + " " + n + ".md"); n++; if (n > 200) break; }
  }

  const fmObj: Record<string, unknown> = {
    [fieldKey("type")]: asArea ? "area" : "project",
    id: newId("p"),
    status: "active",
    color: color ?? undefined,
    description: description.trim() || undefined,
    nav_hidden: hidden ? true : undefined,
    created: todayIso(),
  };
  if (mode === "property" && displayName) {
    const propKey = writableProjectNameProperty(settings);
    if (propKey) {
      fmObj[propKey] = displayName;
      pendingName = displayName;
    }
  }
  const fm = buildFrontmatter(fmObj);
  // Kein „# Name" mehr im Body: Der Name kommt aus dem Dateinamen (bzw. Frontmatter/Ordner), die
  // Überschrift wäre redundant – und der Body gehört ab hier vollständig dem Nutzer.
  const file = await app.vault.create(dest, fm + "\n");
  rememberCreatedProject(file, asArea ? "area" : "project", pendingName);
  return dest;
}

/** Projekt ↔ Bereich umschalten – ändert NUR den Frontmatter-type (kein Verschieben,
 *  keine sonstigen Änderungen). Bereich = type:area, Projekt = type:project. */
export async function setProjectType(app: App, path: string, toArea: boolean): Promise<void> {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return;
  await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => { fm[fieldKey("type")] = toArea ? "area" : "project"; });
}

/** Ist die Notiz an diesem Pfad ein Bereich (type: area)? */
export function isAreaPath(app: App, path: string): boolean {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return false;
  const fm = app.metadataCache.getFileCache(file)?.frontmatter;
  return fm?.[fieldKey("type")] === "area";
}

/** Projekt archivieren/wiederherstellen (status: archived|active). */
export async function setProjectArchived(app: App, path: string, archived: boolean): Promise<void> {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return;
  await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => { fm.status = archived ? "archived" : "active"; });
}

/** Sichtbarkeit in der Nav umschalten (nav_hidden gesetzt = ausgeblendet). */
export async function setNavHidden(app: App, path: string, hidden: boolean): Promise<void> {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return;
  await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
    if (hidden) fm.nav_hidden = true; else delete fm.nav_hidden;
  });
}

/** Icon-Farbe eines Projekts/Bereichs setzen (Frontmatter `color`; null = entfernen). */
export async function setProjectColor(app: App, path: string, color: string | null): Promise<void> {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return;
  await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => { if (color) fm.color = color; else delete fm.color; });
}

/** Kurzbeschreibung eines Projekts/Bereichs setzen (Frontmatter `description`; leer = entfernen).
 *  Bewusst im Frontmatter und nicht im Body – der gehört dem Nutzer (s. „Notiz öffnen"). */
export async function setProjectDescription(app: App, path: string, description: string): Promise<void> {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return;
  const text = description.trim();
  await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
    if (text) fm.description = text; else delete fm.description;
  });
}

/** Projekt umbenennen: folgt `projectNameMode` – Dateiname (Default), konfigurierte
 *  Frontmatter-Eigenschaft (`property`) oder eigener Projekt-Ordner (`folder`). Passt ggf.
 *  eine noch unveränderte H1-Überschrift mit an (s. retitleHeading). */
export async function renameProjectNote(app: App, path: string, newName: string, settings?: ProjectNaming): Promise<string | null> {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return null;
  const trimmed = newName.trim();
  if (!trimmed) return null;
  const naming = settings ?? projectNaming.get(app);
  const mode = naming?.projectNameMode ?? "filename";

  if (mode === "property") {
    const propKey = writableProjectNameProperty(naming);
    if (!propKey) return null;
    const oldDisplay = projectName(file, app.metadataCache.getFileCache(file)?.frontmatter, naming);
    if (trimmed === oldDisplay) return trimmed;
    await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => { fm[propKey] = trimmed; });
    await retitleHeading(app, file, oldDisplay, trimmed);
    return trimmed;
  }

  const base = slugify(trimmed);
  if (!base) return null;

  const slash = file.path.lastIndexOf("/");
  const parentPath = slash >= 0 ? file.path.slice(0, slash) : "";

  if (mode === "folder") {
    if (parentPath) {
      const projectsRoot = folderPrefix(naming?.projectsFolder);
      if (projectsRoot && parentPath === projectsRoot) return null;
      const parentFolder = file.parent ?? app.vault.getAbstractFileByPath(parentPath);
      if (!(parentFolder instanceof TFolder)) return null;
      // Only rename the enclosing folder when no other project/area note shares it directly.
      const siblingFromFolder = Array.isArray(parentFolder.children) && parentFolder.children.some((child) =>
        child instanceof TFile && child !== file && child.extension === "md"
        && isProjectType(app.metadataCache.getFileCache(child)?.frontmatter?.[fieldKey("type")]));
      const siblingFromCatalog = allProjItems(app).some((item) => {
        if (item.path === file.path) return false;
        const idx = item.path.lastIndexOf("/");
        return (idx >= 0 ? item.path.slice(0, idx) : "") === parentPath;
      });
      if (siblingFromFolder || siblingFromCatalog) return null;
      const parentSlash = parentPath.lastIndexOf("/");
      const oldFolderName = parentSlash >= 0 ? parentPath.slice(parentSlash + 1) : parentPath;
      if (base === oldFolderName) return oldFolderName;
      const grandParent = parentSlash >= 0 ? parentPath.slice(0, parentSlash) : "";
      const nextDir = normalizePath((grandParent ? grandParent + "/" : "") + base);
      const existing = app.vault.getAbstractFileByPath(nextDir);
      const grandParentFolder = grandParent
        ? app.vault.getAbstractFileByPath(grandParent)
        : (typeof app.vault.getRoot === "function" ? app.vault.getRoot() : null);
      const dirCollision = (existing && existing !== parentFolder)
        || (grandParentFolder instanceof TFolder && Array.isArray(grandParentFolder.children)
          && grandParentFolder.children.some((c) => c !== parentFolder && c.name?.toLowerCase() === base.toLowerCase()));
      if (dirCollision) return null;
      await app.fileManager.renameFile(parentFolder, nextDir);
      const fileName = file.name || file.path.slice(slash + 1);
      const renamed = app.vault.getAbstractFileByPath(normalizePath(nextDir + "/" + fileName));
      if (renamed instanceof TFile) await retitleHeading(app, renamed, oldFolderName, trimmed);
      return base;
    }
  }

  const oldName = file.basename;   // vor dem Umbenennen merken – danach heißt die Datei anders
  if (base === file.basename) return file.basename;
  const dest = normalizePath((parentPath ? parentPath + "/" : "") + base + ".md");
  const existing = app.vault.getAbstractFileByPath(dest);
  if (existing && existing !== file) return null;   // Namenskollision
  await app.fileManager.renameFile(file, dest);
  const renamed = app.vault.getAbstractFileByPath(dest);
  if (renamed instanceof TFile) await retitleHeading(app, renamed, oldName, trimmed);
  return base;
}

/** Projekt in den Obsidian-Papierkorb verschieben (reversibel). */
export async function deleteProjectNote(app: App, path: string): Promise<void> {
  const file = app.vault.getAbstractFileByPath(path);
  if (file instanceof TFile) await app.fileManager.trashFile(file);
}
