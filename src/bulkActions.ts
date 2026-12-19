import { viewPaths } from "./viewSelection";
import { Menu, Notice, TFile } from "obsidian";
import type BeautyTasksPlugin from "./main";
import type { Task } from "./types";
import { BulkSelection } from "./bulkSelection";
import { PRIOS } from "./chips";
import { openDatePicker } from "./datePicker";
import { t } from "./i18n";

export const taskRows = ".bt-task[data-path], .bt-calview-chip[data-path], .bt-calview-block[data-path], .bt-calview-panel-card[data-path]";

export class BulkActions {
  private selection?: BulkSelection;
  private bar?: HTMLElement;
  private busy = false;

  constructor(private root: HTMLElement, private plugin: BeautyTasksPlugin) {}

  get active(): boolean { return !!this.selection; }

  includes(path: string): boolean { return this.selection?.paths.has(path) ?? false; }

  private selectAll(): void {
    if (!this.active || this.busy) return;
    const next = new BulkSelection();
    for (const path of viewPaths(this.root)) next.paths.add(path);
    this.selection = next;
    this.paint();
  }

  private rows(): HTMLElement[] {
    return Array.from(this.root.querySelectorAll<HTMLElement>(taskRows));
  }

  close(): void {
    this.selection = undefined;
    this.bar?.remove();
    this.bar = undefined;
    this.root.removeClass("bt-selecting");
    this.root.querySelectorAll(".bt-picked").forEach(el => el.removeClass("bt-picked"));
    this.root.querySelector(".bt-select-btn")?.setAttribute("aria-pressed", "false");
  }

  start(): void {
    if (this.busy) return;
    if (this.selection) return this.close();
    this.selection = new BulkSelection();
    this.root.addClass("bt-selecting");
    this.bar = createDiv({ cls: "bt-bulk-bar" });
    this.root.before(this.bar);
    this.root.focus({ preventScroll: true });
    this.paint();
  }

  click(e: MouseEvent): void {
    if (!this.active && (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey)) return;
    const row = (e.target as HTMLElement).closest<HTMLElement>(taskRows);
    const path = row?.dataset.path;
    if (!path) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (this.busy) return;
    if (!this.active) this.start();
    const order = e.shiftKey ? this.rows().filter(r => r.getClientRects().length).map(r => r.dataset.path!) : [];
    this.selection?.toggle(path, order, e.shiftKey);
    this.paint();
  }

  private isLiveTask(path: string): boolean {
    return !!this.plugin.index.get(path)
      && this.plugin.app.vault.getAbstractFileByPath(path) instanceof TFile;
  }

  highlight(): void {
    if (!this.selection) return;
    if (this.selection.prune(path => this.isLiveTask(path))) {
      this.paint();
      return;
    }
    this.root.querySelector(".bt-select-btn")?.setAttribute("aria-pressed", "true");
    for (const row of this.rows()) row.toggleClass("bt-picked", this.selection.paths.has(row.dataset.path!));
  }

  private paint(): void {
    const bar = this.bar, selection = this.selection;
    if (!bar || !selection) return;
    this.highlight();
    bar.empty();
    const n = selection.paths.size;
    bar.createSpan({ text: t("filter_n_selected", n), attr: { "aria-live": "polite" } });
    const all = bar.createEl("button", { text: t("bulk_all"), cls: "bt-select-all" });
    all.disabled = this.busy;
    all.onclick = () => this.selectAll();
    const date = bar.createEl("button", { text: t("sec_reschedule"), cls: "mod-cta" });
    const priority = bar.createEl("button", { text: t("chip_priority") });
    date.disabled = priority.disabled = !n || this.busy;
    date.onclick = () => openDatePicker(date, "", value =>
      void this.apply(selection, tasks => this.plugin.rescheduleTasks(tasks, value)),
      undefined, { commit: "confirm", confirmLabel: t("sec_reschedule") });
    priority.onclick = e => {
      const menu = new Menu();
      for (const p of PRIOS) menu.addItem(item => item.setTitle(t(p.key)).onClick(() =>
        void this.apply(selection, async tasks => {
          for (const task of tasks) await this.plugin.setTaskPriority(task, p.value);
        })));
      menu.showAtMouseEvent(e);
    };
    const cancel = bar.createEl("button", { text: t("btn_cancel") });
    cancel.disabled = this.busy;
    cancel.onclick = () => this.close();
  }

  escape(): void { if (!this.busy) this.close(); }

  private async apply(selection: BulkSelection, update: (tasks: Task[]) => Promise<void>): Promise<void> {
    if (this.busy || selection !== this.selection) return;
    this.busy = true;
    this.paint();
    try {
      selection.prune(path => this.isLiveTask(path));
      const tasks: Task[] = [];
      for (const path of selection.paths) {
        const task = this.plugin.index.get(path);
        if (task && this.plugin.app.vault.getAbstractFileByPath(path) instanceof TFile) tasks.push(task);
      }
      if (tasks.length) await update(tasks);
      this.close();
    } catch (error) {
      new Notice(t("err_detail_save") + " " + String(error));
    } finally {
      this.busy = false;
      this.paint();
    }
  }
}
