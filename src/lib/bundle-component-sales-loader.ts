import { supabase } from "@/integrations/supabase/client";
import { addDef, type BundleComponentMaps, type ComponentDef } from "@/lib/bundle-component-sales";

export interface BundleSaleLine {
  id: string;
  quantity: number;
  total_price: number;
  variation_id: string | null;
  bundle_variation_id: string | null;
  orders: {
    id: string;
    order_number: number;
    status: string;
    created_at: string;
    customer_name: string | null;
    includes_vat: boolean | null;
  };
}

export interface BundleComponentSales {
  maps: BundleComponentMaps;
  lines: BundleSaleLine[];
  /** Name of the bundle an order line belongs to. */
  bundleNameOf: (line: Pick<BundleSaleLine, "variation_id" | "bundle_variation_id">) => string;
}

/**
 * Completed-order lines of bundles that contain any of `variationIds`, with the
 * maps that turn each line into component units (see componentsForLine).
 *
 * Covers simple bundles (bundle_items; the line sits on the bundle product's
 * variation) and variable bundles (bundle_variation_items; the line carries
 * bundle_variation_id). Bundles whose product is `excludeProductId` are left
 * out, so a bundle that lists its own variation as a component, or a product's
 * own sales, are never counted twice.
 */
export async function loadBundleComponentSales(opts: {
  variationIds: string[];
  excludeProductId?: string;
  startDate: string;
  endDate?: string;
}): Promise<BundleComponentSales> {
  const maps: BundleComponentMaps = { simpleByBundleVariation: new Map(), variableByBundleVariation: new Map() };
  const nameByVariation = new Map<string, string>();
  const nameByBv = new Map<string, string>();
  const result: BundleComponentSales = {
    maps,
    lines: [],
    bundleNameOf: (l) =>
      (l.bundle_variation_id && nameByBv.get(l.bundle_variation_id)) ||
      (l.variation_id && nameByVariation.get(l.variation_id)) ||
      "מארז",
  };
  if (opts.variationIds.length === 0) return result;

  const toDef = (row: any): ComponentDef => ({
    varId: row.product_variations?.id || row.variation_id,
    varName: row.product_variations?.name || "ברירת מחדל",
    varCost: Number(row.product_variations?.cost_price || 0),
    compQty: Number(row.quantity || 0),
  });

  const [{ data: bvis, error: e1 }, { data: bis, error: e2 }] = await Promise.all([
    supabase
      .from("bundle_variation_items")
      .select("bundle_variation_id, variation_id, quantity, product_variations!inner(id, name, cost_price)")
      .in("variation_id", opts.variationIds),
    supabase
      .from("bundle_items")
      .select("bundle_id, variation_id, quantity, product_variations!inner(id, name, cost_price)")
      .in("variation_id", opts.variationIds),
  ]);
  if (e1) throw e1;
  if (e2) throw e2;

  const bvIdsAll = [...new Set((bvis || []).map((r: any) => r.bundle_variation_id as string))];
  const { data: bvRows } = bvIdsAll.length
    ? await supabase.from("bundle_variations").select("id, bundle_id").in("id", bvIdsAll)
    : { data: [] as any[] };
  const bundleIdByBv = new Map((bvRows || []).map((r: any) => [r.id as string, r.bundle_id as string]));
  const simpleBundleIdsAll = [...new Set((bis || []).map((r: any) => r.bundle_id as string))];
  const bundleIds = [...new Set([...simpleBundleIdsAll, ...bundleIdByBv.values()])];
  const { data: bundleRows } = bundleIds.length
    ? await supabase.from("bundles").select("id, product_id").in("id", bundleIds)
    : { data: [] as any[] };
  const productIdByBundle = new Map((bundleRows || []).map((b: any) => [b.id as string, b.product_id as string]));
  const included = (bundleId: string | undefined) =>
    !!bundleId && productIdByBundle.has(bundleId) && productIdByBundle.get(bundleId) !== opts.excludeProductId;

  for (const r of bvis || []) {
    if (included(bundleIdByBv.get((r as any).bundle_variation_id))) {
      addDef(maps.variableByBundleVariation, (r as any).bundle_variation_id, toDef(r));
    }
  }
  const simpleBundleIds = simpleBundleIdsAll.filter(included);
  const bundleProductIds = [...new Set([...productIdByBundle.entries()].filter(([b]) => included(b)).map(([, p]) => p))];
  const simpleProductIds = simpleBundleIds.map((b) => productIdByBundle.get(b)!);

  const [{ data: bundleProducts }, { data: bundleVars }] = await Promise.all([
    bundleProductIds.length
      ? supabase.from("products").select("id, name, name_ar").in("id", bundleProductIds)
      : Promise.resolve({ data: [] as any[] }),
    simpleProductIds.length
      ? supabase.from("product_variations").select("id, product_id").in("product_id", simpleProductIds)
      : Promise.resolve({ data: [] as any[] }),
  ]);
  const productName = new Map((bundleProducts || []).map((p: any) => [p.id as string, (p.name_ar || p.name || "מארז") as string]));
  const nameOfBundle = (bundleId: string) => productName.get(productIdByBundle.get(bundleId) || "") || "מארז";
  for (const bvId of maps.variableByBundleVariation.keys()) nameByBv.set(bvId, nameOfBundle(bundleIdByBv.get(bvId)!));

  // Simple bundles: every variation of the bundle product carries the bundle's components.
  const bundleIdByProduct = new Map(simpleBundleIds.map((b) => [productIdByBundle.get(b)!, b]));
  const defsByBundle = new Map<string, ComponentDef[]>();
  for (const r of bis || []) {
    if (simpleBundleIds.includes((r as any).bundle_id)) addDef(defsByBundle, (r as any).bundle_id, toDef(r));
  }
  for (const v of bundleVars || []) {
    const bundleId = bundleIdByProduct.get((v as any).product_id);
    if (!bundleId) continue;
    for (const def of defsByBundle.get(bundleId) || []) addDef(maps.simpleByBundleVariation, (v as any).id, def);
    nameByVariation.set((v as any).id, nameOfBundle(bundleId));
  }

  const lineSelect =
    "id, quantity, total_price, variation_id, bundle_variation_id, orders!inner(id, order_number, status, created_at, customer_name, includes_vat)";
  const inRange = (q: any) => {
    q = q.gte("orders.created_at", opts.startDate).eq("orders.status", "completed");
    return opts.endDate ? q.lte("orders.created_at", opts.endDate) : q;
  };
  const bvIds = [...maps.variableByBundleVariation.keys()];
  const simpleVarIds = [...maps.simpleByBundleVariation.keys()];
  const [variableRes, simpleRes] = await Promise.all([
    bvIds.length ? inRange(supabase.from("order_items").select(lineSelect).in("bundle_variation_id", bvIds)) : Promise.resolve({ data: [] }),
    simpleVarIds.length ? inRange(supabase.from("order_items").select(lineSelect).in("variation_id", simpleVarIds)) : Promise.resolve({ data: [] }),
  ]);
  if ((variableRes as any).error) throw (variableRes as any).error;
  if ((simpleRes as any).error) throw (simpleRes as any).error;
  const seen = new Set<string>();
  for (const l of [...((variableRes as any).data || []), ...((simpleRes as any).data || [])]) {
    if (seen.has(l.id)) continue;
    seen.add(l.id);
    result.lines.push(l);
  }
  return result;
}
