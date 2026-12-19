import { App, Component, TFile } from "obsidian";
import { Task, Priority, BeautyTasksSettings } from "./types";
import { archivedProjectPaths, isInboxName, isProjectType, resolveProjectPath, projectLinkTarget, projectLabel, uniqueProjectBasename, allProjItems, baseName, isUnderFolder, folderPrefix, isUnderPrefix } from "./taskService";
import { isKnownStatus, isOpen, isDone, isTrashed, firstOpenStatus } from "./statuses";
import { extractNoteBody, noteBodySnippet } from "./detailLog";
import { titleKey, fmTitle, firstH1, resolveTitle } from "./taskTitle";
import { customTaskProperties } from "./taskProperties";
import { fieldKey, labelKey } from "./fieldNames";
import { clearScanCaches } from "./scanCache";
import { orderChain, severReferences, agendaDate, isOverdueTask, isTodayTask, isUpcomingTask } from "./filterEngine";   // umgekehrt nur `import type` – kein Laufzeit-Zyklus

const PRIO = new Set<string>(["highest", "high", "medium", "normal", "low", "lowest"]);
const BODY_READ_CONCURRENCY = 32;
const asDate = (v: unknown): string | null =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
const asTime = (v: unknown): string | null => {
  const m = typeof v === "string" ? v.match(/T(\d{2}:\d{2})/) : null;
  return m ? m[1] : null;
};
const asNum = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);

/**
 * Woraus dieser Index seine Einträge zieht. Es gibt zwei Ausprägungen und sonst keine:
 *
 *   TASK_SCOPE      – die Aufgaben des Vaults (`type: task`), überall ausser in den
 *                     Ausschluss-Ordnern und im Vorlagen-Ordner.
 *   TEMPLATE_SCOPE  – die Vorlagen (`type: template`), NUR im Vorlagen-Ordner.
 *
 * Warum ein zweiter Index derselben Klasse statt einer Sonderbehandlung IM Index: Vorlagen sind
 * Aufgabenbäume mit exakt derselben Struktur, nur an einem anderen Ort und mit einem anderen
 * Typwert. Als eigener Index sind sie für jede Ansicht, jeden Zähler, den Google-Sync und den
 * Erinnerungs-Scan schlicht nicht vorhanden – ohne dass an einer dieser Stellen eine Zeile
 * Ausschluss stünde. Genau diese Ausschluss-Zeilen sind die Fehlerquelle, die wir vermeiden.
 */
export interface IndexScope {
  /** Frontmatter-`type`-Wert, an dem dieser Index seine Notizen erkennt. */
  typeValue: string;
  /** Ordner, auf den sich dieser Index beschränkt. Fehlt er, gilt der ganze Vault. */
  restrictTo?: (s: BeautyTasksSettings) => string;
}

export const TASK_SCOPE: IndexScope = { typeValue: "task" };
export const TEMPLATE_SCOPE: IndexScope = { typeValue: "template", restrictTo: (s) => s.templatesFolder };

/** Dünne, reaktive Schicht über metadataCache. Liest Aufgaben aus dem geparsten
 *  Frontmatter (kein eigenes Datei-Lesen/Parsen). Inkrementell über Events. */
export class TaskIndex extends Component {
  private byPath = new Map<string, Task>();
  private byId = new Map<string, string>();        // id -> path (überlebt Umbenennen, für Sync)
  private commentCounts = new Map<string, number>(); // path -> Anzahl [!log]-Einträge (Kommentare/Anhänge)
  private noteBodies = new Set<string>();
  private noteSnippets = new Map<string, string>();
  private bodyMetaStamp = new Map<string, string>(); // path -> "mtime:size:titleInFm:title"
  private buildGen = 0;
  private subs = new Set<() => void>();
  private timer: number | null = null;
  private archivedDirty = true;                 // neu berechnen, sobald sich etwas geändert hat
  private archivedSet = new Set<string>();       // Pfade archivierter Projekte
  // Project membership changes also affect links in tasks whose own metadata was untouched.
  private projectPaths = new Set<string>();
  /** Wurde der Index MINDESTENS EINMAL aufgebaut? Vorher ist er nicht leer, sondern UNBEKANNT –
   *  wer daraus „dieser Vault hat nichts davon" schließt, irrt (s. ready). */
  // Aufbereitete Ordner-Präfixe samt ihrer Rohwerte (s. syncPrefixes).
  private ownRaw = "\u0000";
  private ownPrefix = "";
  private tplRaw = "\u0000";
  private tplPrefix = "";
  private built = false;
  /** Sind die Abos schon verdrahtet? build() wird mehrfach gerufen (Migrationen, Importe, s.
   *  main.ts) und registrierte bis hierher JEDES MAL neue Handler auf metadataCache/vault. Nach
   *  drei Aufbauten lief upsert bei jeder Dateiänderung dreifach – unsichtbar, aber teuer. */
  private wired = false;

  // ── Abfrage-Cache ────────────────────────────────────────────────────────────────────────
  // open() filtert über ALLE Aufgaben und prüft je Aufgabe den Projektpfad. Eine einzige Nav-Zeichnung ruft open() rund 30-mal auf (je
  // Projekt, Label, Filter und View-Zähler) – das sind Tausende identischer Durchläufe für Zahlen,
  // die sich zwischendurch gar nicht ändern können. Der Cache wird bei JEDER Mutation verworfen;
  // die Aufrufer mutieren die Ergebnisse nicht (sie filtern/sortieren stets in Kopien).
  private openCache: Task[] | null = null;
  private projectCache: Map<string, Task[]> | null = null;   // Projektpfad -> offene Aufgaben
  private labelCache: Map<string, Task[]> | null = null;     // Label -> offene Aufgaben
  private orderKeyCache: Map<string, number[]> | null = null;   // Pfad -> Positionskette (s. orderKey)
  private childCache: Map<string, Task[]> | null = null;     // Eltern-Pfad -> Unteraufgaben (s. byParentMap)

  /** Alle abgeleiteten Abfragen verwerfen. Aufrufen, wenn sich Aufgaben ODER Archiv-Status ändern. */
  private invalidate(): void {
    this.openCache = null;
    this.projectCache = null;
    this.labelCache = null;
    this.orderKeyCache = null;
    this.childCache = null;
  }

  constructor(private app: App, private getSettings: () => BeautyTasksSettings,
              private scope: IndexScope = TASK_SCOPE) { super(); }

  /**
   * Gehört diese Notiz in DIESEN Index? Zwei Ausprägungen, eine Frage (s. IndexScope).
   *
   * Ordner-gebunden (Vorlagen): nur innerhalb des eigenen Ordners. Steht dort nichts (der Nutzer
   * hat das Feld geleert), indiziert dieser Index NICHTS – ein leerer Ordnername darf nie zu
   * „ganzer Vault" werden, sonst zöge der Vorlagen-Index plötzlich fremde `type: template`-Notizen
   * ein (Templater-Nutzer markieren so gern ihre Bausteine).
   *
   * Vault-weit (Aufgaben): überall ausser in den Ausschluss-Ordnern des Nutzers – Schutz vor
   * fremden `type: task`-Notizen anderer Plugins – UND ausser im Vorlagen-Ordner. Letzteres ist
   * Gürtel zum Hosenträger: Vorlagen tragen `type: template` und fielen schon am Typ-Tor durch.
   * Schreibt aber jemand von Hand `type: task` in eine Vorlagen-Notiz, stünde sie sonst als echte
   * Aufgabe in Heute, im Kalender, im Google-Sync und im Erinnerungs-Scan.
   */
  private inScope(path: string): boolean {
    const s = this.getSettings();
    this.syncPrefixes(s);
    if (this.scope.restrictTo) return isUnderPrefix(path, this.ownPrefix);
    if (isUnderPrefix(path, this.tplPrefix)) return false;
    // `.some` legt für jeden Aufruf eine Closure an. Die Ausschluss-Liste ist bei fast jedem
    // Nutzer leer – dann kostet die Abkürzung nichts und spart die Allokation je Notiz.
    const ex = s.excludeFolders;
    return ex.length === 0 || !ex.some((dir) => isUnderFolder(path, dir));
  }

  /**
   * Die beiden Ordner-Präfixe auf dem Stand der Einstellungen halten.
   *
   * `inScope` läuft für JEDE Notiz des Vaults – beim Aufbau und bei jeder Änderung. Den Ordner
   * dort jedes Mal durch `normalizePath` samt Regex und `trim` zu schicken, wäre Arbeit für einen
   * Wert, der sich fast nie ändert. Verglichen werden deshalb die ROHWERTE (zwei
   * String-Vergleiche, keine Allokation); aufbereitet wird nur, wenn sich wirklich etwas geändert
   * hat. Das ist nötig, weil ein Wechsel des Ordners in den Einstellungen KEINEN Neuaufbau
   * auslöst (s. folderRow in settingsTab.ts) – ein einmalig gemerkter Wert würde also veralten.
   *
   * Der Sentinel `\u0000` kann als Ordnername nicht vorkommen und erzwingt den ersten Lauf.
   */
  private syncPrefixes(s: BeautyTasksSettings): void {
    const own = this.scope.restrictTo ? this.scope.restrictTo(s) : "";
    if (own !== this.ownRaw) { this.ownRaw = own; this.ownPrefix = folderPrefix(own); }
    const tpl = s.templatesFolder ?? "";
    if (tpl !== this.tplRaw) { this.tplRaw = tpl; this.tplPrefix = folderPrefix(tpl); }
  }

  /** Pfade archivierter Projekte, gecacht bis zur nächsten Änderung (notify setzt dirty). */
  private archivedProjects(): Set<string> {
    if (this.archivedDirty) { this.archivedSet = archivedProjectPaths(this.app); this.archivedDirty = false; }
    return this.archivedSet;
  }

  hasProject(path: string): boolean { return this.projectPaths.has(path); }

  refreshProjects(): void {
    this.projectPaths = new Set(allProjItems(this.app).map((item) => item.path));
    for (const [path, task] of this.byPath) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) continue;
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
      const next = this.projectFields(file, fm?.project);
      if (task.project !== next.project || task.projectName !== next.projectName
          || task.legacyProjectName !== next.legacyProjectName) {
        this.byPath.set(path, { ...task, ...next });
      }
    }
    this.notify();
  }

  private projectFields(file: TFile, value: unknown): Pick<Task, "project" | "projectName" | "legacyProjectName"> {
    const project = resolveProjectPath(this.app, value, file.path);
    return {
      project,
      projectName: project ? projectLabel(this.app, project, true) : undefined,
      legacyProjectName: project ? uniqueProjectBasename(this.app, project) : null,
    };
  }

  /**
   * Steht der Index? Solange das false ist, heißt „keine Aufgabe mit diesem Label" NICHT „gibt es
   * nicht", sondern „noch nicht nachgesehen". Genau diese beiden Zustände hat die Seitenleiste
   * bis 1.39.0 verwechselt und beim Start „+ Label erstellen" angeboten, obwohl der Vault voller
   * Labels war (s. renderNavInto).
   */
  get ready(): boolean { return this.built; }

  /** NACH onLayoutReady aufrufen – dann sind Wikilinks auflösbar. */
  build(): void {
    const gen = ++this.buildGen;
    this.byPath.clear();
    this.byId.clear();
    this.invalidate();
    // Ein ordner-gebundener Index (Vorlagen) filtert VORHER: Sein Ordner hält eine Handvoll
    // Notizen, der Vault Zehntausende. Ohne den Filter liefe für jede fremde Datei ein `upsert`,
    // das nur wieder aussteigt. Der Aufgaben-Index filtert NICHT vor – dort hat `upsert` auch für
    // Nicht-Aufgaben etwas zu tun (Projekt-/Bereichs-Notizen halten die Auflösungskarte frisch).
    // build() ist im Plugin das Signal „von vorn": Feldnamen-Wechsel, Migration, Import, kalter
    // Metadaten-Cache. Dann darf auch kein gemerkter Vault-Durchlauf stehenbleiben – nach einem
    // Feldnamen-Wechsel sucht er sonst weiter unter dem alten Schlüssel (s. scanCache).
    clearScanCaches();
    this.projectPaths = new Set(allProjItems(this.app).map((item) => item.path));
    const alle = this.app.vault.getMarkdownFiles();
    const files = this.scope.restrictTo ? alle.filter((f) => this.inScope(f.path)) : alle;
    for (const f of files) this.upsert(f, false, true);   // Frontmatter sofort, Body separat (s. u.)

    // Drop cached body-meta only for paths that are no longer indexed tasks; unchanged tasks
    // keep their cached commentCounts/noteBodies/noteSnippets across rebuilds (zero disk I/O).
    for (const p of [...this.bodyMetaStamp.keys()]) {
      if (!this.byPath.has(p)) this.clearBodyMeta(p);
    }
    for (const p of [...this.commentCounts.keys()]) {
      if (!this.byPath.has(p)) this.commentCounts.delete(p);
    }
    for (const p of [...this.noteBodies]) {
      if (!this.byPath.has(p)) this.noteBodies.delete(p);
    }
    for (const p of [...this.noteSnippets.keys()]) {
      if (!this.byPath.has(p)) this.noteSnippets.delete(p);
    }

    // Body-Metadaten (Beschreibung + Kommentarzahl) asynchron mit begrenzter Parallelität
    // nachladen – und GENAU EINMAL melden, falls sich etwas geändert hat.
    const toRead = files.filter((f) => {
      const task = this.byPath.get(f.path);
      if (!task) return false;
      const stamp = this.bodyStamp(f, task);
      return stamp === null || this.bodyMetaStamp.get(f.path) !== stamp;
    });
    if (toRead.length) {
      void this.readBodyMetaBatch(toRead, gen).then((anyChanged) => {
        if (anyChanged && this.buildGen === gen) this.notify();
      });
    }

    this.built = true;
    if (this.wired) { this.notify(); return; }   // Abos nur EINMAL verdrahten (s. wired)
    this.wired = true;

    const { metadataCache: mc, vault } = this.app;
    this.registerEvent(mc.on("changed", (f) => {
      const type: unknown = mc.getFileCache(f)?.frontmatter?.[fieldKey("type")];
      if (this.projectPaths.has(f.path) || isProjectType(type)) this.refreshProjects();
      this.upsert(f);
    }));
    // Sicherheitsnetz gegen einen kalten Metadaten-Cache: `onLayoutReady` sagt NICHTS darüber, ob
    // Obsidian mit dem Indizieren fertig ist – das ist ein eigenes Ereignis ("resolved": „Called
    // when all files has been resolved", obsidian.d.ts). War der Cache beim Aufbau noch kalt,
    // stünde der Index sonst dauerhaft zu kurz: Aufgaben, deren Frontmatter erst danach ankommt,
    // meldet "changed" zwar – Dateien, die Obsidian aus seinem Cache lädt, aber nicht.
    // Einmal nachbauen, dann abmelden; Folge-"resolved" (jede spätere Änderung) sind uninteressant.
    const nachbauen = mc.on("resolved", () => { mc.offref(nachbauen); this.build(); });
    this.registerEvent(nachbauen);
    // Neu angelegte Dateien: beim "create" ist das Frontmatter noch nicht geparst ->
    // kurz später erneut versuchen (sonst erscheinen neue Aufgaben erst nach Reload).
    this.registerEvent(vault.on("create", (f) => {
      if (!(f instanceof TFile) || f.extension !== "md") return;
      // Ordner-gebundener Index: für fremde Dateien gar nicht erst einen Timer stellen. Bei einem
      // Massen-Import (Stresstest, Sync-Erstabgleich) wären das sonst zehntausend Timer, die
      // ausschliesslich dazu dienen, sich selbst für unzuständig zu erklären.
      if (this.scope.restrictTo && !this.inScope(f.path)) return;
      window.setTimeout(() => this.upsert(f), 80);
    }));
    this.registerEvent(vault.on("delete", (f) => {
      if (!(f instanceof TFile) || f.extension !== "md") return;
      const wasProject = this.projectPaths.has(f.path);
      this.remove(f.path);                          // war es eine Aufgabe: raus + gemeldet
      // Aufgaben, die auf die gelöschte Notiz zeigten (Projekt ODER Eltern-Aufgabe), SOFORT umhängen:
      // parse() läuft beim Löschen des Verweisziels nicht von allein, der aufgelöste Pfad bliebe
      // hängen (Aufgabe weiter im gelöschten Projekt statt im Eingang). Deterministisch kappen,
      // unabhängig davon, wann der Metadaten-Cache nachzieht.
      const severed = severReferences([...this.byPath.values()], f.path);
      for (const t of severed) this.byPath.set(t.path, t);
      if (wasProject) this.refreshProjects();
      else if (severed.length) this.notify();
    }));
    this.registerEvent(vault.on("rename", (f, old) => {
      if (!(f instanceof TFile)) return;
      this.remove(old, false);
      this.upsert(f, false);
      if (this.projectPaths.has(old) || isProjectType(mc.getFileCache(f)?.frontmatter?.[fieldKey("type")])) {
        this.refreshProjects();
      }
      this.notify();
    }));
    this.notify();
  }

  // ── Mutation (inkrementell, nie Vollscan im Betrieb) ──
  private upsert(f: TFile, notify = true, skipBody = false): void {
    if (f.extension !== "md") return;
    // Ordner-gebundener Index (Vorlagen): alles ausserhalb geht ihn nichts an – auch nicht der
    // Projekt-Zweig unten, der sonst bei JEDER fremden Dateiänderung im Vault eine Meldung
    // auslöste und damit die Vorlagen-Ansicht grundlos neu zeichnen liesse.
    if (this.scope.restrictTo && !this.inScope(f.path)) { this.remove(f.path, notify); return; }
    const t = this.parse(f);
    if (!t) {
      this.remove(f.path, notify);
      return;
    }
    const prev = this.byPath.get(f.path);
    if (prev && prev.id !== t.id) this.byId.delete(prev.id);
    this.byPath.set(f.path, t);
    this.byId.set(t.id, f.path);
    this.invalidate();
    // skipBody: nur beim initialen build – dort werden die Bodys gesammelt geladen (ein notify).
    if (!skipBody) void this.readBodyMeta(f);   // Kommentar-Anzahl + Beschreibung (async, eigenes notify)
    if (notify) this.notify();
  }

  private clearBodyMeta(path: string): void {
    this.commentCounts.delete(path);
    this.noteBodies.delete(path);
    this.noteSnippets.delete(path);
    this.bodyMetaStamp.delete(path);
  }

  private remove(path: string, notify = true): void {
    const t = this.byPath.get(path);
    this.clearBodyMeta(path);
    if (!t) return;
    this.byPath.delete(path);
    if (this.byId.get(t.id) === path) this.byId.delete(t.id);
    this.invalidate();
    if (notify) this.notify();
  }

  /** Anzahl der [!log]-Einträge (Kommentare/Anhänge) einer Aufgabe – für das Chip. */
  commentsOf(path: string): number { return this.commentCounts.get(path) ?? 0; }
  hasNoteBody(path: string): boolean { return this.noteBodies.has(path); }
  noteSnippetOf(path: string): string { return this.noteSnippets.get(path) ?? ""; }

  private bodyStamp(f: TFile, task: Task): string | null {
    const st = f.stat;
    if (!st || typeof st.mtime !== "number" || typeof st.size !== "number") return null;
    return `${st.mtime}:${st.size}:${task.titleInFm ? "1" : "0"}:${task.title}`;
  }

  /** Read body metadata for a batch of task files with bounded concurrency. */
  private async readBodyMetaBatch(files: readonly TFile[], gen: number): Promise<boolean> {
    let cursor = 0;
    let anyChanged = false;
    const workers = Math.min(BODY_READ_CONCURRENCY, files.length);
    const worker = async (): Promise<void> => {
      while (cursor < files.length && this.buildGen === gen) {
        const f = files[cursor++];
        if (await this.readBodyMeta(f, false)) anyChanged = true;
      }
    };
    await Promise.all(Array.from({ length: workers }, () => worker()));
    return anyChanged;
  }

  /** Body EINMAL lesen: Kommentar-Anzahl und Notizinhalt ableiten (cachedRead ist gecacht).
   *  Gibt zurück, ob sich etwas geändert hat. `notify = false` unterdrückt die Meldung. */
  private async readBodyMeta(f: TFile, notify = true): Promise<boolean> {
    const taskBefore = this.byPath.get(f.path);
    if (!taskBefore) return false;
    const stampBefore = this.bodyStamp(f, taskBefore);
    if (stampBefore !== null && this.bodyMetaStamp.get(f.path) === stampBefore) return false;

    let content: string;
    try { content = await this.app.vault.cachedRead(f); }
    catch { return false; }
    // Guard against the task being deleted or renamed while cachedRead was in flight.
    const task = this.byPath.get(f.path);
    if (!task) return false;
    const n = (content.match(/^>\s*\[!log\]/gim) ?? []).length;
    const prevN = this.commentCounts.get(f.path) ?? 0;
    if (n) this.commentCounts.set(f.path, n); else this.commentCounts.delete(f.path);

    const body = extractNoteBody(content, { titleInFm: task.titleInFm, title: task.title });
    const hasBody = body.length > 0;
    const snippet = hasBody ? noteBodySnippet(body) : "";
    const prevHasBody = this.noteBodies.has(f.path);
    const prevSnippet = this.noteSnippets.get(f.path) ?? "";
    if (hasBody) this.noteBodies.add(f.path); else this.noteBodies.delete(f.path);
    if (snippet) this.noteSnippets.set(f.path, snippet); else this.noteSnippets.delete(f.path);

    const stampAfter = this.bodyStamp(f, task);
    if (stampAfter !== null && stampAfter === stampBefore) {
      this.bodyMetaStamp.set(f.path, stampAfter);
    }

    const changed = n !== prevN || hasBody !== prevHasBody || snippet !== prevSnippet;
    if (changed && notify) this.notify();
    return changed;
  }

  /** Frontmatter -> Task (Defaults + Enum-Schutz). null = keine Aufgabe. */
  private parse(f: TFile): Task | null {
    if (!this.inScope(f.path)) return null;     // ausserhalb des Geltungsbereichs (s. inScope)
    const cache = this.app.metadataCache.getFileCache(f);
    const fm = cache?.frontmatter;
    if (!fm || fm[fieldKey("type")] !== this.scope.typeValue) return null;
    const link = (v: unknown): string | null => {
      const target = projectLinkTarget(v);
      if (!target) return null;
      const dest = (target.endsWith(".md") ? this.app.vault.getAbstractFileByPath(target) : null)
        ?? this.app.metadataCache.getFirstLinkpathDest(target, f.path);
      return dest ? dest.path : null;
    };
    const fromFm = fmTitle(fm[titleKey()]);
    return {
      id: String(fm.id ?? f.path),
      path: f.path,
      // Titel-Kaskade (s. taskTitle.ts): `title:` -> erste H1 -> Dateiname. Ungekürzt; der
      // Dateiname ist nur ein Slug (max. 80) und bleibt die Identität.
      title: resolveTitle(fromFm, firstH1(cache?.headings), f.basename),
      titleInFm: fromFm !== null,
      // Unbekannter/leerer Status -> erste offene Phase, damit die Aufgabe sichtbar bleibt (statt
      // Status-Limbo). Ausnahme: der reservierte Sentinel "cancelled" bleibt erhalten, sonst würden
      // abgebrochene Aufgaben ohne definierten Abgebrochen-Status wieder als aktiv auftauchen.
      status: typeof fm.status === "string" && isKnownStatus(fm.status) ? fm.status
        : fm.status === "cancelled" ? "cancelled" : firstOpenStatus(),
      priority: (typeof fm.priority === "string" && PRIO.has(fm.priority) ? fm.priority : "normal") as Priority,
      due: asDate(fm.due),
      dueTime: asTime(fm.due),
      scheduled: asDate(fm.scheduled),
      scheduledTime: asTime(fm.scheduled),
      duration: asNum(fm.duration),
      sortOrder: asNum(fm.sort_order),
      start: asDate(fm.start),
      // Projektpfade werden separat validiert; parent bleibt beim generischen Link-Resolver.
      ...this.projectFields(f, fm.project),
      properties: customTaskProperties(fm),
      parent: link(fm.parent),
      labels: Array.isArray(fm[labelKey()]) ? (fm[labelKey()] as unknown[]).map(String) : [],
      description: typeof fm.description === "string" ? fm.description : "",
      recurrence: typeof fm.recurrence === "string" ? fm.recurrence : null,
      recurBasis: fm.recur_basis === "done" ? "done" : "due",
      reminders: Array.isArray(fm.reminders) ? fm.reminders.map(String) : [],
      created: typeof fm.created === "string" ? fm.created : "",
      completed: typeof fm.completed === "string" ? fm.completed : null,   // voller Zeitstempel (Uhrzeit für Erledigt-Sortierung)
      cancelled: typeof fm.cancelled === "string" ? fm.cancelled : null,   // voller Zeitstempel (Uhrzeit für Papierkorb-Sortierung)
      externalId: fm.external_id != null ? String(fm.external_id) : null,
    };
  }

  // ── Reaktivität ──
  subscribe(cb: () => void): () => void { this.subs.add(cb); return () => this.subs.delete(cb); }
  private notify(): void {
    this.archivedDirty = true;   // Projekt-Notiz könnte (ent)archiviert worden sein
    this.invalidate();
    if (this.timer) return;
    this.timer = window.setTimeout(() => { this.timer = null; this.subs.forEach((cb) => cb()); }, 50);
  }

  // ── Abfragen (für die Views) ──
  all(): Task[] { return [...this.byPath.values()]; }
  get(path: string): Task | undefined { return this.byPath.get(path); }
  getById(id: string): Task | undefined { const p = this.byId.get(id); return p ? this.byPath.get(p) : undefined; }
  /** Offene Aufgaben (todo/doing) OHNE die aus archivierten Projekten – Basis aller
   *  Sammelansichten, damit archivierte Projekte nirgends mehr auftauchen. */
  open(): Task[] {
    if (this.openCache) return this.openCache;
    const archived = this.archivedProjects();
    this.openCache = this.all().filter((t) => isOpen(t.status)
      && !(t.project && archived.has(t.project)));
    return this.openCache;
  }
  /** Alle Aufgaben außer denen aus archivierten Projekten – JEDEN Status, auch erledigte und
   *  abgebrochene. Basis für Filter mit ausdrücklichem Status-Kriterium: dort entscheiden die
   *  gewählten Status, was sichtbar ist, nicht eine vorgelagerte Auswahl (s. applyFilter). */
  unarchived(): Task[] {
    const archived = this.archivedProjects();
    return this.all().filter((t) => !(t.project && archived.has(t.project)));
  }
  /** True, wenn das Projekt archiviert ist – für Ansichten/Zähler, die all() nutzen. */
  isProjectArchived(project: string | null | undefined): boolean {
    return !!project && this.archivedProjects().has(project);
  }
  // Zeit-Ansichten: Platzierung nach agendaDate (Fälligkeit, ersatzweise Deadline) und
  // Überfälligkeit nach beiden Feldern – die EINE Regel steht in filterEngine.
  overdue(today: string): Task[] { return this.open().filter((t) => isOverdueTask(t, today)); }
  dueToday(today: string): Task[] { return this.open().filter((t) => isTodayTask(t, today)); }
  upcoming(today: string): Task[] {
    return this.open().filter((t) => isUpcomingTask(t, today))
      .sort((a, b) => agendaDate(a)!.localeCompare(agendaDate(b)!));
  }
  done(): Task[] {
    return this.all().filter((t) => isDone(t.status))
      .sort((a, b) => (b.completed ?? "").localeCompare(a.completed ?? ""));
  }
  /** Abgebrochene Aufgaben (Papierkorb), neueste zuerst. */
  cancelled(): Task[] {
    return this.all().filter((t) => isTrashed(t.status))
      .sort((a, b) => (b.cancelled ?? "").localeCompare(a.cancelled ?? ""));
  }
  /** Offene Aufgaben je Projektpfad – EINMAL gruppiert statt je Projekt ein Vollscan. */
  private byProjectMap(): Map<string, Task[]> {
    if (this.projectCache) return this.projectCache;
    const m = new Map<string, Task[]>();
    for (const t of this.open()) {
      if (!t.project) continue;
      const name = t.project;
      const arr = m.get(name);
      if (arr) arr.push(t); else m.set(name, [t]);
    }
    this.projectCache = m;
    return m;
  }
  byProject(path: string): Task[] {
    return this.byProjectMap().get(path) ?? [];
  }

  /** ALLE Aufgaben eines Projekts/Bereichs – JEDER Status (auch erledigt/abgebrochen) UND auch aus
   *  archivierten Projekten. Für Lösch-Operationen (Kaskade/Zähler): byProject baut auf open() (nur
   *  offen, ohne Archiv) und darf hier NICHT verwendet werden, sonst blieben erledigte bzw. alle
   *  Aufgaben archivierter Projekte beim Löschen unberücksichtigt. */
  allInProject(path: string): Task[] {
    return this.all().filter((t) => t.project === path);
  }

  /** Eingang, ALLE Status (fürs Board): „nicht einsortiert" = alter `[[Inbox]]`-Verweis ODER
   *  (optional, per Einstellung) gar kein Projekt. Papierkorb bleibt außen vor (globaler Papierkorb). */
  inbox(): Task[] {
    const filed = this.all().filter((t) => t.project != null && isInboxName(baseName(t.project)) && !isTrashed(t.status));
    const unfiled = this.getSettings().showUnfiledInInbox ? this.all().filter((t) => !t.project && !isTrashed(t.status)) : [];
    return [...filed, ...unfiled];
  }

  /** Offene Eingangs-Aufgaben – für den Sidebar-Zähler. */
  inboxOpen(): Task[] {
    return this.inbox().filter((t) => isOpen(t.status));
  }

  /** Offene Aufgaben je Label – ebenfalls einmal gruppiert (eine Aufgabe kann mehrere haben). */
  private byLabelMap(): Map<string, Task[]> {
    if (this.labelCache) return this.labelCache;
    const m = new Map<string, Task[]>();
    for (const t of this.open()) {
      for (const l of t.labels) {
        const arr = m.get(l);
        if (arr) arr.push(t); else m.set(l, [t]);
      }
    }
    this.labelCache = m;
    return m;
  }
  byLabel(label: string): Task[] { return this.byLabelMap().get(label) ?? []; }
  /**
   * Sortierschlüssel der Handreihenfolge (s. filterEngine.orderChain), gecacht je Pfad.
   *
   * Lexikografisch verglichen ergibt die Kette in JEDER Darstellung dieselbe Ordnung: Kinder
   * folgen ihrem Elter und stehen untereinander in der gewählten Reihenfolge. Auch dann, wenn der
   * Elter gar nicht in der sortierten Liste vorkommt (Label-Gruppe ohne ihn) – die Unteraufgabe
   * sortiert an der Stelle, an der ihr Elter stünde, statt willkürlich. Deshalb lebt der Schlüssel
   * hier und nicht in sortTasks: er braucht den ganzen Bestand, nicht nur die übergebene Liste.
   */
  orderKey(task: Task): number[] {
    if (!this.orderKeyCache) this.orderKeyCache = new Map<string, number[]>();
    const cache: Map<string, number[]> = this.orderKeyCache;
    const hit = cache.get(task.path);
    if (hit) return hit;
    const chain = orderChain(task, (p) => this.byPath.get(p));
    cache.set(task.path, chain);
    return chain;
  }

  /**
   * Unteraufgaben je Eltern-Pfad – EINMAL gruppiert, wie byProjectMap/byLabelMap.
   *
   * Vorher war `children()` ein `all().filter(...)`: ein Vollscan über den ganzen Bestand PLUS
   * eine frische Array-Kopie, und das je gezeichneter Zeile mehrfach (Unteraufgaben-Badge,
   * Verschachtelung, nestingHosts – s. heuteView). Die Kosten wuchsen damit quadratisch zur
   * Aufgabenzahl: bei zwei Aufrufen je Aufgabe gemessene 98 ms (2000 Aufgaben) bzw. 411 ms
   * (5000) je Zeichenvorgang, gegenüber 0,8 bzw. 1,6 ms hier. Aufbau EIN Durchlauf, Zugriff O(1).
   */
  private byParentMap(): Map<string, Task[]> {
    if (this.childCache) return this.childCache;
    const m = new Map<string, Task[]>();
    // Über byPath statt all(): identische Reihenfolge (Map hält die Einfügereihenfolge), aber
    // ohne die Zwischen-Kopie des gesamten Bestands.
    for (const t of this.byPath.values()) {
      if (!t.parent) continue;
      const arr = m.get(t.parent);
      if (arr) arr.push(t); else m.set(t.parent, [t]);
    }
    this.childCache = m;
    return m;
  }

  /** Die direkten Unteraufgaben (JEDER Status, in Index-Reihenfolge). Wie bei byProject/byLabel
   *  gehört das Ergebnis dem Cache: nicht an Ort und Stelle sortieren oder umhängen, sondern
   *  vorher kopieren (`sortSubtasks` und die `.filter()`-Aufrufer tun das bereits). */
  children(parentPath: string): Task[] { return this.byParentMap().get(parentPath) ?? []; }
  /**
   * Alle Nachfahren (rekursiv, jeder Status) einer Aufgabe – z. B. für Kaskaden-Aktionen.
   *
   * Mit Schutz gegen Kreise: `parent` ist ein von Hand schreibbares Frontmatter-Feld, und eine
   * Aufgabe, die sich selbst (oder über eine Kette) als Elternaufgabe führt, ließ die Rekursion
   * bis zum Stapelüberlauf laufen. Das traf keine Anzeige, sondern die Kaskaden: Löschen mit
   * Unteraufgaben, Papierkorb und Duplizieren. Gefunden von der Differenzprüfung in
   * tests/taskIndexFuzz.test.ts; ein Kreis ist unsinnig, darf die App aber nicht anhalten.
   */
  descendants(path: string): Task[] {
    const out: Task[] = [];
    const gesehen = new Set<string>([path]);
    const walk = (p: string): void => {
      for (const kid of this.children(p)) {
        if (gesehen.has(kid.path)) continue;
        gesehen.add(kid.path);
        out.push(kid);
        walk(kid.path);
      }
    };
    walk(path);
    return out;
  }

  /** Demnächst: künftige datierte Aufgaben, gruppiert nach ISO-Datum (aufsteigend). */
  upcomingByDate(today: string): { date: string; tasks: Task[] }[] {
    const groups = new Map<string, Task[]>();
    for (const t of this.upcoming(today)) {
      const d = agendaDate(t)!;
      const arr = groups.get(d) ?? [];
      arr.push(t); groups.set(d, arr);
    }
    return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, tasks]) => ({ date, tasks }));
  }
}
