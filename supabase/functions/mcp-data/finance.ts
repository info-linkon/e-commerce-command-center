// Finance / operations tools for the read-only MCP server.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { NON_SALE_STATUSES, VAT_RATE, dateProps, range, israelDay, fetchAll, clamp, round2, type Tool } from "./shared.ts";

const CHANNEL_LABEL: Record<string, string> = { website: "אתר", pos: "קופה", manual: "ידני" };

/** ok / cancelled / unfulfilled / deleted — every order lands in exactly one group. */
function statusGroup(o: { status: string; deleted_at: string | null }): string {
  if (o.deleted_at) return "deleted";
  if (o.status === "cancelled") return "cancelled";
  if (o.status === "unfulfilled" || o.status === "external_unfulfilled") return "unfulfilled";
  return "ok";
}
const STATUS_LABEL: Record<string, string> = { ok: "תקין", cancelled: "בוטל", unfulfilled: "לא מומש", deleted: "נמחק" };

// ---------- profitability (same rules as the CRM "רווחיות" report) ----------

type Basis = "completed" | "all_sales";
const basisProp = {
  basis: {
    type: "string",
    enum: ["completed", "all_sales"],
    description:
      "completed (default) = only completed orders, exactly like the CRM profitability report. all_sales = every order that counts as a sale (not cancelled / unfulfilled / deleted).",
  },
};

type Line = {
  orderCreated: string;
  productId: string | null;
  productName: string;
  categoryName: string | null;
  quantity: number;
  revenueGross: number;
  revenueNet: number;
  cost: number;
};

async function loadProfitLines(db: SupabaseClient, fromIso: string, toIso: string, basis: Basis): Promise<Line[]> {
  const rows = await fetchAll<any>((a, b) => {
    let q = db.from("order_items")
      .select("quantity, total_price, bundle_variation_id, product_variations(cost_price, name, products(id, name, name_ar, cost_price, categories!category_id(name))), bundle_variations(name, name_he), orders!inner(status, created_at, includes_vat, deleted_at)")
      .is("orders.deleted_at", null)
      .gte("orders.created_at", fromIso).lt("orders.created_at", toIso);
    q = basis === "completed" ? q.eq("orders.status", "completed") : q.not("orders.status", "in", `(${NON_SALE_STATUSES.join(",")})`);
    return q.range(a, b);
  });

  // Bundle unit cost = sum of component costs (variation cost, else product cost).
  const bundleIds = [...new Set(rows.map((r) => r.bundle_variation_id).filter(Boolean))];
  const bundleCost = new Map<string, number>();
  for (let i = 0; i < bundleIds.length; i += 200) {
    const { data, error } = await db.from("bundle_variation_items")
      .select("bundle_variation_id, quantity, product_variations(cost_price, products(cost_price))")
      .in("bundle_variation_id", bundleIds.slice(i, i + 200));
    if (error) throw new Error(error.message);
    for (const c of data || []) {
      const pv: any = (c as any).product_variations;
      const unit = Number(pv?.cost_price || 0) > 0 ? Number(pv.cost_price) : Number(pv?.products?.cost_price || 0);
      const id = (c as any).bundle_variation_id;
      bundleCost.set(id, (bundleCost.get(id) || 0) + unit * Number((c as any).quantity || 0));
    }
  }

  return rows.map((r) => {
    const v = r.product_variations;
    const p = v?.products;
    const gross = Number(r.total_price || 0);
    const net = r.orders?.includes_vat !== false ? gross / (1 + VAT_RATE) : gross;
    const unitCost = r.bundle_variation_id
      ? bundleCost.get(r.bundle_variation_id) || 0
      : Number(v?.cost_price || 0) > 0 ? Number(v.cost_price) : Number(p?.cost_price || 0);
    const qty = Number(r.quantity || 0);
    return {
      orderCreated: r.orders?.created_at,
      productId: p?.id || null,
      productName: p?.name_ar || p?.name || r.bundle_variations?.name_he || r.bundle_variations?.name || "לא ידוע",
      categoryName: p?.categories?.name || null,
      quantity: qty,
      revenueGross: gross,
      revenueNet: net,
      cost: unitCost * qty,
    };
  });
}

const money = (n: number) => round2(n);

export const FINANCE_TOOLS: Tool[] = [
  {
    name: "daily_orders",
    title: "Daily orders by channel & status",
    description:
      "One row per day + channel (website/pos/manual) + status group (ok / cancelled / unfulfilled / deleted) with order count and total. Includes cancelled, unfulfilled and deleted orders (unlike sales_summary). Works for long ranges (e.g. from April to today).",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Start date YYYY-MM-DD (Israel time). Default: 2026-04-01." },
        to: { type: "string", description: "End date YYYY-MM-DD inclusive. Default: today." },
        include_zero_days: { type: "boolean", description: "Default false." },
      },
    },
    run: async (db, args) => {
      const r = range({ ...args, from: args.from || "2026-04-01" });
      const orders = await fetchAll<any>((a, b) =>
        db.from("orders").select("created_at, source, status, deleted_at, total")
          .gte("created_at", r.fromIso).lt("created_at", r.toIso).order("created_at").range(a, b), 100000);
      const m = new Map<string, { date: string; channel: string; status: string; orders: number; total: number }>();
      const totals = new Map<string, { orders: number; total: number }>();
      for (const o of orders) {
        const date = israelDay(o.created_at);
        const status = statusGroup(o);
        const key = `${date}|${o.source}|${status}`;
        const row = m.get(key) || { date, channel: o.source, status, orders: 0, total: 0 };
        row.orders += 1; row.total += Number(o.total || 0);
        m.set(key, row);
        const t = totals.get(status) || { orders: 0, total: 0 };
        t.orders += 1; t.total += Number(o.total || 0); totals.set(status, t);
      }
      const rows = [...m.values()]
        .sort((a, b) => a.date.localeCompare(b.date) || a.channel.localeCompare(b.channel) || a.status.localeCompare(b.status))
        .map((x) => ({ ...x, channel_label: CHANNEL_LABEL[x.channel] || x.channel, status_label: STATUS_LABEL[x.status], total: money(x.total) }));
      return {
        from: r.from, to: r.to, currency: "ILS",
        status_groups: { ok: "every order that counts as a sale", cancelled: "status cancelled", unfulfilled: "status unfulfilled / external_unfulfilled", deleted: "moved to trash (deleted_at), any status" },
        totals_by_status: [...totals.entries()].map(([k, v]) => ({ status: k, status_label: STATUS_LABEL[k], orders: v.orders, total: money(v.total) })),
        rows,
      };
    },
  },
  {
    name: "product_profitability",
    title: "Profitability by product",
    description:
      "Per product for a date range: quantity, revenue with and without VAT (18%), cost of goods, gross profit and margin — same calculation as the CRM 'רווחיות' report (revenue ÷ 1.18 when the order includes VAT; cost = variation cost, else product cost; bundles use component costs).",
    inputSchema: {
      type: "object",
      properties: {
        ...dateProps,
        ...basisProp,
        sort_by: { type: "string", enum: ["profit", "revenue", "quantity", "margin"], description: "Default profit." },
        limit: { type: "number", description: "Default 50, max 500." },
      },
    },
    run: async (db, args) => {
      const r = range(args);
      const basis: Basis = args.basis === "all_sales" ? "all_sales" : "completed";
      const lines = await loadProfitLines(db, r.fromIso, r.toIso, basis);
      const m = new Map<string, any>();
      for (const l of lines) {
        const k = l.productId || l.productName;
        const x = m.get(k) || { product: l.productName, category: l.categoryName, quantity: 0, revenue_gross: 0, revenue_net: 0, cost: 0 };
        x.quantity += l.quantity; x.revenue_gross += l.revenueGross; x.revenue_net += l.revenueNet; x.cost += l.cost;
        m.set(k, x);
      }
      const products = [...m.values()].map((x) => ({
        ...x,
        revenue_gross: money(x.revenue_gross), revenue_net: money(x.revenue_net), cost: money(x.cost),
        profit: money(x.revenue_net - x.cost),
        margin_pct: x.revenue_net > 0 ? round2(((x.revenue_net - x.cost) / x.revenue_net) * 100) : null,
        missing_cost: x.cost === 0 && x.quantity > 0,
      }));
      const key = ["revenue", "quantity", "margin"].includes(args.sort_by) ? args.sort_by : "profit";
      const sortVal = (p: any) => key === "revenue" ? p.revenue_net : key === "quantity" ? p.quantity : key === "margin" ? (p.margin_pct ?? -1e9) : p.profit;
      products.sort((a, b) => sortVal(b) - sortVal(a));
      const tot = lines.reduce((s, l) => ({ g: s.g + l.revenueGross, n: s.n + l.revenueNet, c: s.c + l.cost }), { g: 0, n: 0, c: 0 });
      return {
        from: r.from, to: r.to, basis, currency: "ILS", vat_rate: VAT_RATE,
        totals: {
          revenue_gross: money(tot.g), vat: money(tot.g - tot.n), revenue_net: money(tot.n), cost: money(tot.c),
          profit: money(tot.n - tot.c), margin_pct: tot.n > 0 ? round2(((tot.n - tot.c) / tot.n) * 100) : null,
          products_missing_cost: products.filter((p) => p.missing_cost).length,
        },
        products: products.slice(0, clamp(args.limit, 50, 500)),
      };
    },
  },
  {
    name: "monthly_summary",
    title: "Monthly summary",
    description:
      "Per month: revenue with and without VAT, cost of goods, gross profit, expenses by category (shipping / salary / marketing / other — bank deposits excluded and shown separately) and net profit. Revenue/cost use the CRM profitability rules (see basis).",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Start date YYYY-MM-DD. Default: 2026-04-01." },
        to: { type: "string", description: "End date YYYY-MM-DD inclusive. Default: today." },
        ...basisProp,
      },
    },
    run: async (db, args) => {
      const r = range({ ...args, from: args.from || "2026-04-01" });
      const basis: Basis = args.basis === "all_sales" ? "all_sales" : "completed";
      const lines = await loadProfitLines(db, r.fromIso, r.toIso, basis);
      const expenses = await fetchAll<any>((a, b) =>
        db.from("expenses").select("amount, category, created_at").gte("created_at", r.fromIso).lt("created_at", r.toIso).range(a, b));
      const months = new Map<string, any>();
      const get = (k: string) => {
        if (!months.has(k)) months.set(k, { month: k, revenue_gross: 0, revenue_net: 0, cost: 0, expenses: { shipping: 0, salary: 0, marketing: 0, other: 0 }, bank_deposits: 0 });
        return months.get(k);
      };
      for (const l of lines) {
        const m = get(israelDay(l.orderCreated).slice(0, 7));
        m.revenue_gross += l.revenueGross; m.revenue_net += l.revenueNet; m.cost += l.cost;
      }
      for (const e of expenses) {
        const m = get(israelDay(e.created_at).slice(0, 7));
        if (e.category === "bank_deposit") m.bank_deposits += Number(e.amount || 0);
        else m.expenses[e.category in m.expenses ? e.category : "other"] += Number(e.amount || 0);
      }
      const out = [...months.values()].sort((a, b) => a.month.localeCompare(b.month)).map((m) => {
        const exp = Object.values(m.expenses as Record<string, number>).reduce((s, v) => s + v, 0);
        const gross = m.revenue_net - m.cost;
        return {
          month: m.month,
          revenue_gross: money(m.revenue_gross), vat: money(m.revenue_gross - m.revenue_net), revenue_net: money(m.revenue_net),
          cost_of_goods: money(m.cost), gross_profit: money(gross),
          gross_margin_pct: m.revenue_net > 0 ? round2((gross / m.revenue_net) * 100) : null,
          expenses: Object.fromEntries(Object.entries(m.expenses as Record<string, number>).map(([k, v]) => [k, money(v)])),
          expenses_total: money(exp),
          net_profit: money(gross - exp),
          bank_deposits_not_expense: money(m.bank_deposits),
        };
      });
      return { from: r.from, to: r.to, basis, currency: "ILS", vat_rate: VAT_RATE, months: out };
    },
  },
  {
    name: "shipping_by_order_date",
    title: "Shipping charged vs courier paid",
    description:
      "Shipping per order, grouped by the day the ORDER was created: shipping fee charged to the customer vs. what was paid to the courier (shipping expenses linked to the order). Also lists shipping expenses that aren't linked to a single order.",
    inputSchema: {
      type: "object",
      properties: {
        ...dateProps,
        include_orders: { type: "boolean", description: "Include the per-order rows (default true)." },
      },
    },
    run: async (db, args) => {
      const r = range(args);
      const orders = await fetchAll<any>((a, b) =>
        db.from("orders")
          .select("id, order_number, created_at, status, deleted_at, shipping_cost, shipping_city, customer_name, deliveries(status, delivery_companies(name)), expenses(amount, category, created_at)")
          .gte("created_at", r.fromIso).lt("created_at", r.toIso).order("created_at").range(a, b));
      const days = new Map<string, any>();
      const rows: any[] = [];
      for (const o of orders) {
        const courierPaid = (o.expenses || []).filter((e: any) => e.category === "shipping").reduce((s: number, e: any) => s + Number(e.amount || 0), 0);
        const charged = Number(o.shipping_cost || 0);
        if (!charged && !courierPaid) continue;
        const date = israelDay(o.created_at);
        const d = days.get(date) || { date, orders: 0, shipping_charged: 0, courier_paid: 0 };
        d.orders += 1; d.shipping_charged += charged; d.courier_paid += courierPaid;
        days.set(date, d);
        rows.push({
          date, order_number: o.order_number, status: statusGroup(o), customer: o.customer_name, city: o.shipping_city,
          courier: o.deliveries?.[0]?.delivery_companies?.name || null, delivery_status: o.deliveries?.[0]?.status || null,
          shipping_charged: money(charged), courier_paid: money(courierPaid), difference: money(charged - courierPaid),
        });
      }
      const unlinked = await fetchAll<any>((a, b) =>
        db.from("expenses").select("amount, description, created_at").eq("category", "shipping").is("order_id", null)
          .gte("created_at", r.fromIso).lt("created_at", r.toIso).order("created_at").range(a, b));
      const byDay = [...days.values()].sort((a, b) => a.date.localeCompare(b.date))
        .map((d) => ({ ...d, shipping_charged: money(d.shipping_charged), courier_paid: money(d.courier_paid), difference: money(d.shipping_charged - d.courier_paid) }));
      const tc = byDay.reduce((s, d) => s + d.shipping_charged, 0), tp = byDay.reduce((s, d) => s + d.courier_paid, 0);
      return {
        from: r.from, to: r.to, currency: "ILS",
        totals: { orders: rows.length, shipping_charged: money(tc), courier_paid_linked: money(tp), difference: money(tc - tp),
          courier_paid_unlinked: money(unlinked.reduce((s, e) => s + Number(e.amount || 0), 0)) },
        by_day: byDay,
        orders: args.include_orders === false ? undefined : rows,
        unlinked_shipping_expenses: unlinked.map((e) => ({ date: israelDay(e.created_at), amount: e.amount, description: e.description })),
      };
    },
  },
];
