import { describe, expect, it } from "vitest";
import { isExampleWarranty, PRESETS, presetServiceKey, presetWeatherRules, type TradePreset } from "../src/presets";
import { hasSpanishText, spanishPreset } from "../src/presetsEs";

/** Every word of a preset that people read once it's theirs, as the Spanish has to cover it. */
function words(preset: TradePreset): string[] {
  return [
    preset.name,
    preset.description,
    ...preset.services.flatMap((s) => [s.name, ...(s.category ? [s.category] : [])]),
    ...preset.checklists.flatMap((c) => [c.name, ...(c.services ?? []), ...c.items.flatMap((i) => [i.label, ...(i.options ?? [])])]),
    ...preset.intake_forms.flatMap((f) => [f.name, ...f.questions.flatMap((q) => [q.label, ...(q.options ?? [])])]),
    ...preset.sop_categories,
    ...(preset.packages ?? []).flatMap((p) => [p.name, p.roof, ...p.included.map((i) => i.service), ...p.quick, ...(p.highlights ?? []), ...(p.warranty ? [p.warranty] : [])]),
    ...(preset.custom_fields ?? []).flatMap((f) => [f.label, ...(f.choices ?? [])]),
    ...preset.weather_rules.flatMap((r) => (r.applies_to ? [r.applies_to] : [])),
  ];
}

describe("the starting content in Spanish", () => {
  it.each(Object.values(PRESETS))("$name has Spanish for every word people read", (preset) => {
    const missing = words(preset).filter((w) => !hasSpanishText(w, preset.id));
    expect(missing).toEqual([]);
  });

  it.each(Object.values(PRESETS))("$name keeps what code reads: keys, slugs, units, formulas, kinds and prices", (preset) => {
    const es = spanishPreset(preset);
    expect(es.id).toBe(preset.id);
    expect(es.formulas).toEqual(preset.formulas);
    // Each service is the same one: the key its English name gives it, its unit, price, cost and formula.
    expect(es.services.map((s) => ({ key: s.key, unit: s.unit, unit_price: s.unit_price, unit_cost: s.unit_cost, formula_name: s.formula_name, default_depth_in: s.default_depth_in }))).toEqual(
      preset.services.map((s) => ({ key: presetServiceKey(s), unit: s.unit, unit_price: s.unit_price, unit_cost: s.unit_cost, formula_name: s.formula_name, default_depth_in: s.default_depth_in })),
    );
    expect(es.services.map((s) => presetServiceKey(s))).toEqual(preset.services.map((s) => presetServiceKey(s)));
    expect(es.intake_forms.map(({ name: _name, questions: _q, ...rest }) => rest)).toEqual(preset.intake_forms.map(({ name: _name, questions: _q, ...rest }) => rest));
    expect(es.intake_forms.flatMap((f) => f.questions.map((q) => [q.key, q.type, q.required]))).toEqual(preset.intake_forms.flatMap((f) => f.questions.map((q) => [q.key, q.type, q.required])));
    expect(es.checklists.map((c) => [c.every_job, c.work, c.items.map((i) => [i.key, i.type, i.required])])).toEqual(preset.checklists.map((c) => [c.every_job, c.work, c.items.map((i) => [i.key, i.type, i.required])]));
    expect(es.packages?.map((p) => [p.style, p.default, p.tier, p.included.map((i) => i.quantity)])).toEqual(preset.packages?.map((p) => [p.style, p.default, p.tier, p.included.map((i) => i.quantity)]));
    expect(es.custom_fields?.map((f) => [f.key, f.type, f.records])).toEqual(preset.custom_fields?.map((f) => [f.key, f.type, f.records]));
    expect(es.weather_rules.map(({ applies_to: _a, ...rest }) => rest)).toEqual(preset.weather_rules.map(({ applies_to: _a, ...rest }) => rest));
  });

  it.each(Object.values(PRESETS))("$name still points each checklist, weather rule and package at a service it has", (preset) => {
    const es = spanishPreset(preset);
    const names = new Set(es.services.map((s) => s.name));
    expect(names.size).toBe(preset.services.length);
    for (const c of es.checklists) for (const name of c.services ?? []) expect(names.has(name), `${c.name}: ${name}`).toBe(true);
    for (const r of es.weather_rules) if (r.applies_to && !r.work) expect(names.has(r.applies_to), r.applies_to).toBe(true);
    for (const p of es.packages ?? []) {
      expect(names.has(p.roof), p.roof).toBe(true);
      for (const name of [...p.included.map((i) => i.service), ...p.quick]) expect(names.has(name), name).toBe(true);
    }
    // And a weather rule for a service still gets its id from the Spanish name, as the English one does.
    const ids = es.services.map((_, i) => `id-${i}`);
    const rules = presetWeatherRules(es, (name) => ids[es.services.findIndex((s) => s.name === name)]);
    for (const r of rules) if (r.applies_to && !r.work) expect(r.service_id, r.applies_to).toBeTruthy();
  });

  it.each(Object.values(PRESETS))("$name changes no English: the preset itself is the same after", (preset) => {
    const before = JSON.stringify(preset);
    spanishPreset(preset);
    expect(JSON.stringify(preset)).toBe(before);
  });

  it("is really Spanish, not the English copied over", () => {
    for (const preset of Object.values(PRESETS)) {
      const es = spanishPreset(preset);
      expect(es.name, preset.id).not.toBe(preset.name === "HVAC" ? "" : preset.name);
      expect(es.services.some((s, i) => s.name !== preset.services[i]!.name)).toBe(true);
    }
  });

  it("still flags a Spanish example warranty as an example", () => {
    const roofing = spanishPreset(PRESETS.roofing_exteriors!);
    for (const p of roofing.packages!) expect(isExampleWarranty(p.warranty), p.name).toBe(true);
    for (const p of PRESETS.roofing_exteriors!.packages!) expect(isExampleWarranty(p.warranty)).toBe(true);
    expect(isExampleWarranty("Garantía de 5 años en la mano de obra.")).toBe(false);
  });
});
