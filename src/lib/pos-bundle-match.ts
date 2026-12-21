// POS: turn loose products in the cart into a bundle automatically when the
// cart holds a bundle's full contents (e.g. a "2 tables" bundle: 3 tables in
// the cart → 1 bundle at the bundle price + 1 table at its own price).
//
// Every bundle composition is a fixed list of variations: a simple bundle's
// bundle_items, or one option (bundle_variation) of a variable bundle.
// Greedy: the composition that saves the most is applied first, as many times
// as the cart allows; a bundle is only formed when it is cheaper than its parts.

export interface BundleComposition {
  /** Stable key: bundle_variation_id for a variable-bundle option, else the bundle's sellable variation id. */
  key: string;
  label: string;
  optionName?: string;
  /** The bundle product's variation used on the order line. */
  variation_id: string;
  bundle_variation_id?: string;
  price: number;
  components: { variation_id: string; quantity: number }[];
}

export interface LooseLine {
  variation_id: string;
  quantity: number;
  unit_price: number;
}

export interface BundleMatch {
  composition: BundleComposition;
  times: number;
  /** Price of the parts minus the bundle price, for one bundle. */
  savingEach: number;
}

export interface MatchResult {
  matches: BundleMatch[];
  /** Quantities left per variation after forming the bundles. */
  remaining: Map<string, number>;
}

export function matchBundles(lines: LooseLine[], compositions: BundleComposition[], declined: Set<string> = new Set()): MatchResult {
  const qty = new Map<string, number>();
  const price = new Map<string, number>();
  for (const l of lines) {
    if (!l.variation_id || l.quantity <= 0) continue;
    qty.set(l.variation_id, (qty.get(l.variation_id) || 0) + l.quantity);
    if (!price.has(l.variation_id)) price.set(l.variation_id, Number(l.unit_price) || 0);
  }

  const candidates = compositions
    .filter((c) => !declined.has(c.key))
    .map((c) => {
      // Merge repeated components and require at least two units in total.
      const need = new Map<string, number>();
      for (const comp of c.components) {
        if (comp.quantity > 0) need.set(comp.variation_id, (need.get(comp.variation_id) || 0) + comp.quantity);
      }
      const units = [...need.values()].reduce((s, n) => s + n, 0);
      const partsPrice = [...need.entries()].reduce((s, [v, n]) => s + (price.get(v) ?? Infinity) * n, 0);
      return { c, need, units, saving: partsPrice - c.price };
    })
    .filter((x) => x.need.size > 0 && x.units >= 2 && Number.isFinite(x.saving) && x.saving > 0.005)
    .sort((a, b) => b.saving - a.saving || b.units - a.units);

  const matches: BundleMatch[] = [];
  for (const x of candidates) {
    let times = Infinity;
    for (const [v, n] of x.need) times = Math.min(times, Math.floor((qty.get(v) || 0) / n));
    if (!Number.isFinite(times) || times <= 0) continue;
    for (const [v, n] of x.need) qty.set(v, (qty.get(v) || 0) - n * times);
    matches.push({ composition: x.c, times, savingEach: Math.round(x.saving * 100) / 100 });
  }
  return { matches, remaining: qty };
}
