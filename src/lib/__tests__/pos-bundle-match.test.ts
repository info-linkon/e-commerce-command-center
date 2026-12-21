import { describe, it, expect } from "vitest";
import { matchBundles, type BundleComposition } from "@/lib/pos-bundle-match";

const twoTables: BundleComposition = {
  key: "tables2", label: "מארז 2 שולחנות", variation_id: "bundle-tables", price: 300,
  components: [{ variation_id: "table", quantity: 2 }],
};
const camp: BundleComposition = {
  key: "camp", label: "מארז קמפינג", variation_id: "bundle-camp", price: 500,
  components: [{ variation_id: "tent", quantity: 1 }, { variation_id: "chair", quantity: 2 }],
};

describe("matchBundles", () => {
  it("3 tables with a 2-table bundle → 1 bundle + 1 table", () => {
    const r = matchBundles([{ variation_id: "table", quantity: 3, unit_price: 200 }], [twoTables]);
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0].times).toBe(1);
    expect(r.matches[0].savingEach).toBe(100);
    expect(r.remaining.get("table")).toBe(1);
  });

  it("forms the bundle as many times as the cart allows", () => {
    const r = matchBundles([{ variation_id: "table", quantity: 5, unit_price: 200 }], [twoTables]);
    expect(r.matches[0].times).toBe(2);
    expect(r.remaining.get("table")).toBe(1);
  });

  it("needs every component of the bundle", () => {
    const r = matchBundles([{ variation_id: "tent", quantity: 1, unit_price: 400 }, { variation_id: "chair", quantity: 1, unit_price: 100 }], [camp]);
    expect(r.matches).toHaveLength(0);
    const full = matchBundles([{ variation_id: "tent", quantity: 1, unit_price: 400 }, { variation_id: "chair", quantity: 2, unit_price: 100 }], [camp]);
    expect(full.matches[0].composition.key).toBe("camp");
    expect(full.remaining.get("chair")).toBe(0);
  });

  it("never forms a bundle that costs more than its parts", () => {
    const r = matchBundles([{ variation_id: "table", quantity: 2, unit_price: 100 }], [twoTables]);
    expect(r.matches).toHaveLength(0);
  });

  it("skips bundles the cashier broke apart", () => {
    const r = matchBundles([{ variation_id: "table", quantity: 2, unit_price: 200 }], [twoTables], new Set(["tables2"]));
    expect(r.matches).toHaveLength(0);
  });

  it("applies the bigger saving first when bundles compete for the same items", () => {
    const tableChair: BundleComposition = {
      key: "tc", label: "שולחן+כיסא", variation_id: "bundle-tc", price: 250,
      components: [{ variation_id: "table", quantity: 1 }, { variation_id: "chair", quantity: 1 }],
    };
    const r = matchBundles(
      [{ variation_id: "table", quantity: 2, unit_price: 200 }, { variation_id: "chair", quantity: 1, unit_price: 100 }],
      [twoTables, tableChair],
    );
    // 2 tables: saving 100; table+chair: saving 50 → the 2-table bundle wins.
    expect(r.matches.map((m) => m.composition.key)).toEqual(["tables2"]);
    expect(r.remaining.get("chair")).toBe(1);
  });
});
