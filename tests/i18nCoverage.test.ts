import { describe, it, expect } from "vitest";
import { setLocale, t, pickLocale } from "../src/i18n";

// Fehlt ein Schlüssel in einer Sprache, fällt t() still auf Englisch zurück – im Test-Vault des
// Entwicklers sieht das niemand, im spanischen Menü steht dann eine englische Zeile. Deshalb sind
// die Texte, die einen ZWEITEN Tab bzw. den Planungs-Split öffnen, hier je Sprache festgenagelt.

const LOCALES = ["en", "de", "es", "pt", "fr", "tr", "zh", "ru", "ja", "it"];
const KEYS = ["menu_open_new_tab", "menu_open_right", "menu_open_window", "plan_open"];

describe("Öffnen-Menü: in jeder Sprache übersetzt", () => {
  it("kennt alle zehn Sprachen", () => {
    for (const loc of LOCALES) expect(pickLocale(loc)).toBe(loc);
  });

  it("liefert je Sprache einen eigenen Text (kein stiller Rückfall auf Englisch)", () => {
    setLocale("en");
    const en = KEYS.map((k) => t(k));
    expect(en).toEqual([
      "Open in new tab", "Open to the right", "Open in new window", "Open planning view",
    ]);

    for (const loc of LOCALES.filter((l) => l !== "en")) {
      setLocale(loc);
      for (const [i, key] of KEYS.entries()) {
        const s = t(key);
        expect(s, `${loc}/${key} fehlt`).not.toBe(key);      // kein Rückfall auf den Schlüssel
        expect(s, `${loc}/${key} ist englisch`).not.toBe(en[i]);
      }
    }
    setLocale("en");
  });

  it("deutsch im abgestimmten Wortlaut", () => {
    // Die ersten drei bewusst wie in Obsidians Datei-Explorer – wer sein Vault kennt, kennt sie schon.
    setLocale("de");
    expect(t("menu_open_new_tab")).toBe("In neuem Tab öffnen");
    expect(t("menu_open_right")).toBe("Rechts daneben öffnen");
    expect(t("menu_open_window")).toBe("In neuem Fenster öffnen");
    expect(t("plan_open")).toBe("Planungsansicht öffnen");
    setLocale("en");
  });

  it("Befehl und Menüeintrag teilen sich EINEN Schlüssel", () => {
    // Sie sollen wortgleich sein (ausdrücklich so entschieden). Zwei Schlüssel mit demselben Text
    // in zehn Sprachen wären eine Einladung, dass einer davon irgendwann nachgezogen wird und der
    // andere nicht – deshalb gibt es „plan_open" nur einmal.
    for (const loc of LOCALES) {
      setLocale(loc);
      expect(t("plan_open"), loc).not.toBe("plan_open");
    }
    setLocale("en");
  });
});

const FORK_KEYS = [
  "set_fork_build",
  "set_task_storage", "set_task_storage_project", "set_task_storage_subfolder", "set_task_subfolder",
  "err_task_folder_invalid", "err_task_project_unresolved", "err_task_create", "err_task_move", "err_task_folder_blocked",
  "set_project_name_mode", "set_project_name_filename", "set_project_name_property", "set_project_name_folder", "set_project_title_key",
  "set_task_default_properties", "set_task_default_properties_desc",
  "set_visible_properties", "set_visible_properties_desc",
  "prop_clear", "prop_custom_ph", "prop_unset",
  "filter_properties", "filter_properties_desc", "err_task_properties",
  "filter_prop_add", "filter_prop_key_ph", "filter_prop_val_ph",
  "filter_prop_op_is", "filter_prop_op_is_not", "filter_prop_op_empty", "filter_prop_op_not_empty", "filter_prop_remove",
  "cmd_audit_locations", "audit_title", "audit_summary", "audit_include_unassigned",
  "audit_collisions_note", "audit_moves_heading", "audit_issues_heading", "audit_collision_badge",
  "audit_move_btn", "audit_done", "audit_all_ok", "audit_global_noop",
  "note_split_open", "note_split_close", "msg_note_split_empty",
  "bulk_select",
];

describe("Fork- & Phase-1-Texte: in jeder Sprache übersetzt", () => {
  it("liefert für jeden Fork-Schlüssel in allen neun Nicht-EN-Sprachen eine eigene Übersetzung", () => {
    setLocale("en");
    const en = new Map(FORK_KEYS.map((k) => [k, t(k)]));
    for (const key of FORK_KEYS) {
      expect(en.get(key), `en/${key} fehlt`).not.toBe(key);
    }

    for (const loc of LOCALES.filter((l) => l !== "en")) {
      setLocale(loc);
      for (const key of FORK_KEYS) {
        const s = t(key);
        expect(s, `${loc}/${key} fehlt`).not.toBe(key);
        expect(s, `${loc}/${key} fällt auf Englisch zurück`).not.toBe(en.get(key));
      }
    }
    setLocale("en");
  });
});
