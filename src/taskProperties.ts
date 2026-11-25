import { Notice, parseYaml, stringifyYaml } from "obsidian";
import { isReservedTaskProperty } from "./fieldNames";
import { t } from "./i18n";
import type { PropertyScalar } from "./types";

const validKey = (key: string): boolean => !!key.trim() && key === key.trim()
  && !/[\p{Cc}]/u.test(key)
  && !["__proto__", "prototype", "constructor"].includes(key.toLowerCase())
  && !isReservedTaskProperty(key);

const isScalar = (value: unknown): value is PropertyScalar =>
  typeof value === "string" || typeof value === "boolean"
  || (typeof value === "number" && Number.isFinite(value));

export function customTaskProperties(fm: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fm).filter(([key]) => validKey(key)));
}

export type PropertyCriteria = Record<string, PropertyScalar | null>;

export function propertyRules(value: unknown, allowMissing: false): Record<string, PropertyScalar>;
export function propertyRules(value: unknown, allowMissing: true): PropertyCriteria;
export function propertyRules(value: unknown, allowMissing: boolean): PropertyCriteria;
export function propertyRules(value: unknown, allowMissing: boolean): PropertyCriteria {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key, rule]) =>
    validKey(key) && (isScalar(rule) || (allowMissing && rule === null))));
}

export function matchesProperties(properties: Readonly<Record<string, unknown>> | undefined, criteria: PropertyCriteria): boolean {
  return Object.entries(criteria).every(([key, expected]) => {
    const actual = properties && Object.prototype.hasOwnProperty.call(properties, key) ? properties[key] : undefined;
    return expected === null ? actual == null : actual === expected;
  });
}

/** Both filter surfaces use the same YAML editor and type validation as task defaults. */
export function bindPropertyRules(
  input: HTMLTextAreaElement, current: PropertyCriteria, allowMissing: boolean,
  onChange: (rules: PropertyCriteria) => void,
): void {
  input.value = Object.keys(current).length ? stringifyYaml(current).trimEnd() : "";
  input.addEventListener("change", () => {
    try {
      const raw: unknown = input.value.trim() ? parseYaml(input.value) : {};
      const rules = propertyRules(raw, allowMissing);
      if (raw == null || typeof raw !== "object" || Array.isArray(raw)
          || Object.keys(raw).length !== Object.keys(rules).length) throw new Error("Invalid property rules");
      onChange(rules);
    } catch {
      input.setAttribute("aria-invalid", "true");
      new Notice(t("err_task_properties"));
      return;
    }
    input.removeAttribute("aria-invalid");
  });
}

export function renderPropertyFilter(
  container: HTMLElement, current: PropertyCriteria, onChange: (rules: PropertyCriteria) => void,
): void {
  const label = container.createEl("label", { cls: "bt-filter-row" });
  label.createSpan({ text: t("filter_properties") });
  const input = label.createEl("textarea", {
    cls: "bt-filter-input", attr: { rows: "2", placeholder: "owner: human" },
  });
  input.title = t("filter_properties_desc");
  bindPropertyRules(input, current, true, onChange);
}
