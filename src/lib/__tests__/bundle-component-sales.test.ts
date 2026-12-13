import { describe, it, expect } from "vitest";
import { addDef, componentsForLine, type BundleComponentMaps, type ComponentDef } from "@/lib/bundle-component-sales";

const tent: ComponentDef = { varId: "tent", varName: "ירוק", varCost: 100, compQty: 1 };
const pegs: ComponentDef = { varId: "pegs", varName: "יתדות", varCost: 5, compQty: 4 };

function maps(): BundleComponentMaps {
  const m: BundleComponentMaps = { simpleByBundleVariation: new Map(), variableByBundleVariation: new Map() };
  addDef(m.simpleByBundleVariation, "camp-kit-var", tent);
  addDef(m.simpleByBundleVariation, "camp-kit-var", pegs);
  addDef(m.variableByBundleVariation, "bv-green", tent);
  return m;
}

describe("componentsForLine", () => {
  it("counts components of a simple bundle line (by the bundle's variation)", () => {
    const r = componentsForLine({ quantity: 2, variation_id: "camp-kit-var" }, maps());
    expect(r.map((c) => [c.def.varId, c.units])).toEqual([["tent", 2], ["pegs", 8]]);
  });

  it("counts components of a variable bundle line (by bundle_variation_id)", () => {
    const r = componentsForLine({ quantity: 3, variation_id: "whatever", bundle_variation_id: "bv-green" }, maps());
    expect(r.map((c) => [c.def.varId, c.units])).toEqual([["tent", 3]]);
  });

  it("ignores lines of bundles that don't contain the product", () => {
    expect(componentsForLine({ quantity: 1, variation_id: "other" }, maps())).toEqual([]);
    expect(componentsForLine({ quantity: 0, variation_id: "camp-kit-var" }, maps())).toEqual([]);
  });
});

describe("addDef", () => {
  it("merges the same variation listed twice in one bundle", () => {
    const m = new Map<string, ComponentDef[]>();
    addDef(m, "b", tent);
    addDef(m, "b", { ...tent, compQty: 2 });
    expect(m.get("b")).toEqual([{ ...tent, compQty: 3 }]);
    expect(tent.compQty).toBe(1); // input not mutated
  });
});
