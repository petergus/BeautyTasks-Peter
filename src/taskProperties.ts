import { Notice, parseYaml, stringifyYaml } from "obsidian";
import { isReservedTaskProperty } from "./fieldNames";
import { openPopover, popRow } from "./popover";
import { t } from "./i18n";
import type { PropertyScalar, Task } from "./types";

export const isValidPropertyKey = (key: string): boolean => !!key.trim() && key === key.trim()
  && !/[\p{Cc}]/u.test(key)
  && !["__proto__", "prototype", "constructor"].includes(key.toLowerCase())
  && !isReservedTaskProperty(key);

export const isPropertyScalar = (value: unknown): value is PropertyScalar =>
  typeof value === "string" || typeof value === "boolean"
  || (typeof value === "number" && Number.isFinite(value));

export function customTaskProperties(fm: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fm).filter(([key]) => isValidPropertyKey(key)));
}

export type PropertyCriteria = Record<string, PropertyScalar | null>;

export function propertyRules(value: unknown, allowMissing: false): Record<string, PropertyScalar>;
export function propertyRules(value: unknown, allowMissing: true): PropertyCriteria;
export function propertyRules(value: unknown, allowMissing: boolean): PropertyCriteria;
export function propertyRules(value: unknown, allowMissing: boolean): PropertyCriteria {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key, rule]) =>
    isValidPropertyKey(key) && (isPropertyScalar(rule) || (allowMissing && rule === null))));
}

export function matchesProperties(properties: Readonly<Record<string, unknown>> | undefined, criteria: PropertyCriteria): boolean {
  return Object.entries(criteria).every(([key, expected]) => {
    const actual = properties && Object.prototype.hasOwnProperty.call(properties, key) ? properties[key] : undefined;
    return expected === null ? actual == null : actual === expected;
  });
}

/** Parse comma- or newline-separated property keys, removing invalid/reserved keys and duplicates. */
export function parsePropertyKeyList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\n]/)) {
    const key = part.trim();
    if (!key || !isValidPropertyKey(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

export interface PropertyBadge {
  key: string;
  value: PropertyScalar;
}

/** Resolve configured scalar property badges present on a task. */
export function visiblePropertyBadges(
  properties: Readonly<Record<string, unknown>> | undefined,
  keys: readonly string[],
): PropertyBadge[] {
  if (!properties || !keys.length) return [];
  const out: PropertyBadge[] = [];
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(properties, key)) continue;
    const val = properties[key];
    if (!isPropertyScalar(val)) continue;
    if (typeof val === "string" && !val.trim()) continue;
    out.push({ key, value: val });
  }
  return out;
}

/** Ordered unique keys to expose in the task editor: visible keys, default keys, then existing scalar keys. */
export function editablePropertyKeys(
  properties: Readonly<Record<string, unknown>> | undefined,
  visibleKeys: readonly string[],
  defaultProps: Readonly<Record<string, PropertyScalar>>,
  extraKeys: readonly string[] = [],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (key: string): void => {
    if (!isValidPropertyKey(key) || seen.has(key)) return;
    seen.add(key);
    out.push(key);
  };
  for (const k of visibleKeys) add(k);
  for (const k of Object.keys(defaultProps)) add(k);
  if (properties) {
    for (const [k, v] of Object.entries(properties)) {
      if (isPropertyScalar(v)) add(k);
    }
  }
  for (const k of extraKeys) add(k);
  return out;
}

/** Collect distinct scalar values for a property key from defaults and indexed tasks. */
export function collectPropertyValues(
  tasks: readonly Task[],
  defaultProps: Readonly<Record<string, PropertyScalar>>,
  key: string,
): PropertyScalar[] {
  const seen = new Map<string, PropertyScalar>();
  const add = (val: unknown): void => {
    if (!isPropertyScalar(val)) return;
    if (typeof val === "string" && !val.trim()) return;
    const id = typeof val + ":" + String(val);
    if (!seen.has(id)) seen.set(id, val);
  };
  if (Object.prototype.hasOwnProperty.call(defaultProps, key)) add(defaultProps[key]);
  for (const task of tasks) {
    if (task.properties && Object.prototype.hasOwnProperty.call(task.properties, key)) {
      add(task.properties[key]);
    }
  }
  return [...seen.values()].sort((a, b) => String(a).localeCompare(String(b)));
}

/** Parse a user-typed scalar value (empty = clear, true/false = boolean, finite number = number, else string). */
export function parseScalarValue(raw: string): PropertyScalar | null {
  const s = raw.trim();
  if (!s) return null;
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  return s;
}

/** Compact popover to pick an existing value, type a new scalar value, or clear a custom property. */
export function openPropertyValuePicker(
  anchor: HTMLElement,
  key: string,
  current: PropertyScalar | null,
  suggestions: readonly PropertyScalar[],
  onPick: (value: PropertyScalar | null) => void,
): void {
  openPopover(anchor, (pop, close) => {
    pop.addClass("bt-picker");
    pop.createDiv({ cls: "bt-pop-head", text: key });
    const choose = (val: PropertyScalar | null): void => { close(); onPick(val); };
    for (const val of suggestions) {
      const selected = current !== null && current === val;
      popRow(pop, "tag", String(val), () => choose(val), selected);
    }
    if (current !== null) {
      popRow(pop, "x", t("prop_clear"), () => choose(null));
    }
    const inputWrap = pop.createDiv({ cls: "bt-pop-prop-wrap" });
    const input = inputWrap.createEl("input", {
      type: "text",
      cls: "bt-pop-input",
      attr: { placeholder: t("prop_custom_ph") },
    });
    input.onkeydown = (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const parsed = parseScalarValue(input.value);
      if (parsed !== null) choose(parsed);
    };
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
