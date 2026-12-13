// Units of a product sold inside bundles, for the product performance page.
//
// Two kinds of bundle lines reach order_items:
//   * simple bundles — the line's variation_id is the bundle product's variation;
//     components come from bundle_items (bundle_id).
//   * variable bundles — the line carries bundle_variation_id; components come
//     from bundle_variation_items.
// Units = line quantity × component quantity. Revenue stays with the bundle.

export interface ComponentDef {
  varId: string;
  varName: string;
  varCost: number;
  compQty: number;
}

export interface BundleLine {
  quantity: number | string | null;
  variation_id?: string | null;
  bundle_variation_id?: string | null;
}

export interface BundleComponentMaps {
  /** bundle product's variation id → this product's components in that simple bundle */
  simpleByBundleVariation: Map<string, ComponentDef[]>;
  /** bundle_variation_id → this product's components in that variable-bundle option */
  variableByBundleVariation: Map<string, ComponentDef[]>;
}

export interface ComponentUnits {
  def: ComponentDef;
  units: number;
}

/** The product's components (with unit counts) contained in one order line. */
export function componentsForLine(line: BundleLine, maps: BundleComponentMaps): ComponentUnits[] {
  const qty = Number(line.quantity) || 0;
  if (qty <= 0) return [];
  const defs =
    (line.bundle_variation_id && maps.variableByBundleVariation.get(line.bundle_variation_id)) ||
    (line.variation_id && maps.simpleByBundleVariation.get(line.variation_id)) ||
    [];
  return defs.filter((d) => d.compQty > 0).map((def) => ({ def, units: qty * def.compQty }));
}

/** Adds a component definition to a map entry without duplicating the same variation. */
export function addDef(map: Map<string, ComponentDef[]>, key: string, def: ComponentDef) {
  const list = map.get(key) || [];
  const existing = list.find((d) => d.varId === def.varId);
  if (existing) existing.compQty += def.compQty;
  else list.push({ ...def });
  map.set(key, list);
}
