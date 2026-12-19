import { Modal, Notice } from "obsidian";
import type BeautyTasksPlugin from "./main";
import {
  executeTaskLocationAudit,
  LocationAuditPlan,
  PlannedTaskMove,
} from "./locationAudit";
import { t } from "./i18n";

/** Dry-run preview and confirmation modal for syncing task note folders to their `project:` frontmatter. */
export class LocationAuditModal extends Modal {
  private includeUnassigned = true;
  private running = false;

  constructor(private plugin: BeautyTasksPlugin, private plan: LocationAuditPlan) {
    super(plugin.app);
  }

  private selectedMoves(): PlannedTaskMove[] {
    return this.includeUnassigned
      ? this.plan.moves
      : this.plan.moves.filter((m) => m.projectPath !== null);
  }

  onOpen(): void {
    this.modalEl.addClass("bt-audit-modal");
    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: t("audit_title") });

    const unassignedMoves = this.plan.moves.filter((m) => m.projectPath === null);
    const activeMoves = this.selectedMoves();
    const collisions = activeMoves.filter((m) => m.collision).length;

    contentEl.createEl("p", {
      cls: "bt-confirm-msg",
      text: t("audit_summary", activeMoves.length, this.plan.issues.length, this.plan.okCount),
    });

    if (unassignedMoves.length > 0) {
      const row = contentEl.createEl("label", { cls: "bt-confirm-check" });
      const cb = row.createEl("input", { attr: { type: "checkbox" } });
      cb.checked = this.includeUnassigned;
      cb.onchange = () => {
        this.includeUnassigned = cb.checked;
        this.render();
      };
      row.createSpan({ text: t("audit_include_unassigned", unassignedMoves.length) });
    }

    if (collisions > 0) {
      contentEl.createEl("p", { cls: "bt-audit-warn", text: t("audit_collisions_note", collisions) });
    }

    if (activeMoves.length > 0) {
      contentEl.createEl("h4", { cls: "bt-modal-h", text: t("audit_moves_heading", activeMoves.length) });
      const list = contentEl.createDiv({ cls: "bt-audit-list" });
      for (const m of activeMoves) {
        const item = list.createDiv({ cls: "bt-audit-item" });
        item.createDiv({ cls: "bt-audit-from", text: m.from });
        const toRow = item.createDiv({ cls: "bt-audit-to" });
        toRow.createSpan({ text: "→ " + m.proposedPath });
        if (m.collision) toRow.createSpan({ cls: "bt-audit-badge", text: t("audit_collision_badge") });
      }
    }

    if (this.plan.issues.length > 0) {
      contentEl.createEl("h4", { cls: "bt-modal-h", text: t("audit_issues_heading", this.plan.issues.length) });
      const list = contentEl.createDiv({ cls: "bt-audit-list" });
      for (const issue of this.plan.issues) {
        const item = list.createDiv({ cls: "bt-audit-item is-issue" });
        item.createDiv({ cls: "bt-audit-from", text: issue.path });
        item.createDiv({ cls: "bt-audit-reason", text: issue.reason });
      }
    }

    const foot = contentEl.createDiv({ cls: "bt-foot" });
    foot.createDiv();
    const actions = foot.createDiv({ cls: "bt-actions" });
    actions.createEl("button", { text: t("btn_cancel") }).onclick = () => this.close();

    if (activeMoves.length > 0) {
      const confirm = actions.createEl("button", {
        cls: "mod-cta",
        text: t("audit_move_btn", activeMoves.length),
      });
      confirm.disabled = this.running;
      confirm.onclick = () => void this.runMoves(activeMoves, confirm);
    }
  }

  private async runMoves(moves: readonly PlannedTaskMove[], btn: HTMLButtonElement): Promise<void> {
    if (this.running) return;
    this.running = true;
    btn.disabled = true;
    try {
      const res = await executeTaskLocationAudit(this.app, this.plugin.settings, moves);
      new Notice(t("audit_done", res.moved, res.skipped, res.failed));
      this.close();
    } finally {
      this.running = false;
    }
  }
}
