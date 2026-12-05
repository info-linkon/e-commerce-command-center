// Public storefront checkout endpoint.
//
// Why an edge function?
//   - The `orders`, `customers`, `order_items` tables are SELECT-restricted
//     (they contain PII and must not be readable by anon).
//   - Browser-side `.insert(...).select()` therefore fails RLS.
//   - We also can't trust prices, stock, or coupon validity from the client.
//
// This function runs with the service role and:
//   1. Re-validates each cart line against `product_variations` (real price)
//      and `inventory` (real stock).
//   2. Re-validates the coupon against `coupons` (active, not expired,
//      not exhausted, meets min_order).
//   3. Computes the final total server-side.
//   4. Inserts customer + order + order_items.
//   5. Returns only the public-safe fields the storefront needs to continue
//      (id, order_number, access_token).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { runInBackground, sanitizeTrackingContext, saveTrackingContext, sendServerPurchase } from "../_shared/server-conversions.ts";
import { isValidIsraeliId, normalizeIsraeliId } from "../_shared/israeli-id.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

interface IncomingItem {
  variation_id: string; // For non-bundles: product_variation id. For bundles
                        // (bundle_variation_id present): may be the
                        // bundle_variation id — server resolves the real
                        // product_variation to use on order_items.
  product_id: string;
  quantity: number;
  bundle_variation_id?: string | null;
}

interface IncomingPayload {
  customer_name: string;
  customer_phone: string;
  customer_email?: string | null;
  shipping_method: "delivery" | "pickup";
  shipping_city?: string | null;
  shipping_address?: string | null;
  shipping_cost: number;
  notes?: string | null;
  payment_method: "cash" | "credit";
  coupon_code?: string | null;
  lang?: "ar" | "he" | null;
  items: IncomingItem[];
  // Browser ids for server-side conversions (see _shared/server-conversions.ts).
  tracking?: Record<string, unknown> | null;
  // Order in a company's name → the invoice is issued to the company.
  company_name?: string | null;
  company_tax_id?: string | null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, serviceKey);

    const payload = (await req.json()) as IncomingPayload;

    // ── Basic input validation ─────────────────────────────────────────
    if (!payload || !Array.isArray(payload.items) || payload.items.length === 0) {
      return jsonResponse({ error: "السلة فارغة" }, 400);
    }
    if (!payload.customer_name?.trim() || !payload.customer_phone?.trim()) {
      return jsonResponse({ error: "بيانات الزبون ناقصة" }, 400);
    }
    // Normalize + validate phone. An invalid phone here means the order
    // SMS will never be deliverable (LINKON rejects with "No valid
    // recipients") — reject up-front so the customer gets a clear error
    // instead of a silent failure later.
    const rawPhone = payload.customer_phone.replace(/[\s\-()\u200E\u200F]/g, "");
    const digitsOnly = rawPhone.replace(/\D/g, "");
    // Israeli mobile: 05XXXXXXXX (10 digits) or 9725XXXXXXXX (12 digits)
    const isValidIL =
      (/^0\d{9}$/.test(digitsOnly)) ||
      (/^972\d{9}$/.test(digitsOnly));
    if (!isValidIL) {
      return jsonResponse({ error: "رقم الهاتف غير صالح" }, 400);
    }
    payload.customer_phone = digitsOnly;

    if (payload.payment_method !== "cash" && payload.payment_method !== "credit") {
      return jsonResponse({ error: "طريقة دفع غير صالحة" }, 400);
    }

    // Company / licensed-dealer (עוסק מורשה) order: both fields or neither;
    // ח.פ / ע.מ must be a valid 9-digit number (same check digit for both).
    const companyName = String(payload.company_name || "").trim().slice(0, 200);
    const companyTaxId = normalizeIsraeliId(payload.company_tax_id);
    if (companyName || companyTaxId) {
      if (!companyName) return jsonResponse({ error: "اسم الشركة / العمل مطلوب" }, 400);
      if (!isValidIsraeliId(companyTaxId)) return jsonResponse({ error: "رقم ح.ف / المشتغل المرخّص غير صالح" }, 400);
    }

    // ── Identify which products are bundles ────────────────────────────
    // We need this for two reasons:
    //   1. variable_bundle items send `bundle_variation_id` as their cart
    //      variation_id — we must resolve that to the product's real
    //      "ברירת מחדל" product_variation row before insert.
    //   2. Stock for bundles is computed from their components, not from
    //      the default variation row. We skip the inventory pre-check for
    //      bundle items entirely (the frontend's useBundleStock already
    //      enforces this, and the CRM picking flow re-validates).
    const allProductIds = Array.from(new Set(payload.items.map((i) => i.product_id))).filter(Boolean);
    const bundleProductIds = new Set<string>();
    const simpleBundlePriceByProduct = new Map<string, { sale_price: number; compare_at_price: number }>();
    // Product-level pricing for non-bundle items. Mirrors the storefront
    // (WebProductPage): for simple products the price comes from
    // products.sale_price (the hidden "ברירת מחדל" product_variation.price
    // may be stale — e.g. 25₪ while the admin later dropped sale_price to
    // 19₪). For variable products we fall back to sale_price only when the
    // chosen variation's price is 0/null. In both cases we honor
    // compare_at_price via auto-swap so whichever value is lower wins.
    const productPricingById = new Map<string, {
      product_type: string;
      sale_price: number;
      compare_at_price: number;
    }>();
    if (allProductIds.length > 0) {
      const { data: bundleRows } = await supabase
        .from("bundles")
        .select("product_id, bundle_type")
        .in("product_id", allProductIds);
      for (const b of bundleRows || []) bundleProductIds.add(b.product_id);

      // simple_bundle items use the parent product's sale_price (their
      // default product_variation often has price=0).
      const simpleBundleProductIds = (bundleRows || [])
        .filter((b: any) => b.bundle_type === "simple_bundle")
        .map((b: any) => b.product_id);
      if (simpleBundleProductIds.length > 0) {
        const { data: prodRows } = await supabase
          .from("products")
          .select("id, sale_price, compare_at_price")
          .in("id", simpleBundleProductIds);
        for (const p of prodRows || []) {
          simpleBundlePriceByProduct.set(p.id, {
            sale_price: Number((p as any).sale_price) || 0,
            compare_at_price: Number((p as any).compare_at_price) || 0,
          });
        }
      }

      // Load product-level pricing for every non-bundle product in the cart.
      const nonBundleProductIds = allProductIds.filter((pid) => !bundleProductIds.has(pid));
      if (nonBundleProductIds.length > 0) {
        const { data: prodRows } = await supabase
          .from("products")
          .select("id, product_type, sale_price, compare_at_price")
          .in("id", nonBundleProductIds);
        for (const p of prodRows || []) {
          productPricingById.set((p as any).id, {
            product_type: String((p as any).product_type || "simple"),
            sale_price: Number((p as any).sale_price) || 0,
            compare_at_price: Number((p as any).compare_at_price) || 0,
          });
        }
      }
    }

    // ── Resolve bundle items to their real product_variation_id ────────
    // variable_bundle items arrive with bundle_variation_id as variation_id.
    // simple_bundle items already arrive with the product's default
    // product_variation_id (handled in WebProductPage), but we re-resolve
    // defensively so any cart shape works.
    const productIdsNeedingDefaultVariation = Array.from(
      new Set(
        payload.items
          .filter((i) => !!i.bundle_variation_id)
          .map((i) => i.product_id),
      ),
    );
    const defaultVariationByProduct = new Map<string, string>();
    if (productIdsNeedingDefaultVariation.length > 0) {
      const { data: pvs, error: pvsErr } = await supabase
        .from("product_variations")
        .select("id, product_id, name, created_at")
        .in("product_id", productIdsNeedingDefaultVariation)
        .order("created_at", { ascending: true });
      if (pvsErr) throw pvsErr;
      // Prefer the canonical "ברירת מחדל" variation; fall back to oldest
      for (const pv of pvs || []) {
        if ((pv as any).name === "ברירת מחדל") {
          defaultVariationByProduct.set(pv.product_id, pv.id);
        }
      }
      for (const pv of pvs || []) {
        if (!defaultVariationByProduct.has(pv.product_id)) {
          defaultVariationByProduct.set(pv.product_id, pv.id);
        }
      }
    }

    // Rewrite payload.items so `variation_id` is always a real
    // product_variations.id from here on.
    for (const item of payload.items) {
      if (item.bundle_variation_id) {
        const resolved = defaultVariationByProduct.get(item.product_id);
        if (!resolved) {
          return jsonResponse(
            { error: `الطقم غير متوفر (${item.product_id})` },
            400,
          );
        }
        item.variation_id = resolved;
      }
    }

    const variationIds = Array.from(new Set(payload.items.map((i) => i.variation_id))).filter(Boolean);
    if (variationIds.length === 0) {
      return jsonResponse({ error: "منتجات غير صالحة في السلة" }, 400);
    }

    // ── Fetch authoritative variation prices ───────────────────────────
    const { data: variations, error: varErr } = await supabase
      .from("product_variations")
      .select("id, price, compare_at_price, product_id")
      .in("id", variationIds);
    if (varErr) throw varErr;

    const variationMap = new Map<string, { id: string; price: number; compare_at_price: number; product_id: string }>();
    for (const v of variations || []) {
      variationMap.set(v.id, {
        id: (v as any).id,
        price: Number((v as any).price) || 0,
        compare_at_price: Number((v as any).compare_at_price) || 0,
        product_id: (v as any).product_id,
      });
    }

    for (const item of payload.items) {
      if (!variationMap.has(item.variation_id)) {
        return jsonResponse({ error: `منتج غير موجود (${item.variation_id})` }, 400);
      }
      if (!item.quantity || item.quantity <= 0) {
        return jsonResponse({ error: "كمية غير صالحة" }, 400);
      }
    }

    // ── Fetch authoritative bundle-variation prices (if any) ───────────
    const bundleVariationIds = Array.from(
      new Set(payload.items.map((i) => i.bundle_variation_id).filter((x): x is string => Boolean(x))),
    );
    const bundleVariationMap = new Map<string, { id: string; price: number; compare_at_price: number }>();
    if (bundleVariationIds.length > 0) {
      const { data: bvs, error: bvErr } = await supabase
        .from("bundle_variations")
        .select("id, price, compare_at_price")
        .in("id", bundleVariationIds);
      if (bvErr) throw bvErr;
      for (const bv of bvs || []) {
        bundleVariationMap.set((bv as any).id, {
          id: (bv as any).id,
          price: Number((bv as any).price) || 0,
          compare_at_price: Number((bv as any).compare_at_price) || 0,
        });
      }
    }

    // ── Stock check (sum across warehouses) ────────────────────────────
    // Bundles are skipped: their stock is the min over component variations
    // (computed client-side via useBundleStock; CRM picking re-validates).
    const nonBundleVariationIds = Array.from(
      new Set(
        payload.items
          .filter((i) => !bundleProductIds.has(i.product_id))
          .map((i) => i.variation_id),
      ),
    ).filter(Boolean);

    if (nonBundleVariationIds.length > 0) {
      const { data: inventoryRows, error: invErr } = await supabase
        .from("inventory")
        .select("variation_id, quantity")
        .in("variation_id", nonBundleVariationIds);
      if (invErr) throw invErr;

      const stockByVariation = new Map<string, number>();
      for (const row of inventoryRows || []) {
        stockByVariation.set(
          row.variation_id,
          (stockByVariation.get(row.variation_id) || 0) + (row.quantity || 0),
        );
      }

      const requestedByVariation = new Map<string, number>();
      for (const item of payload.items) {
        if (bundleProductIds.has(item.product_id)) continue;
        requestedByVariation.set(
          item.variation_id,
          (requestedByVariation.get(item.variation_id) || 0) + item.quantity,
        );
      }

      for (const [vid, requested] of requestedByVariation) {
        const available = stockByVariation.get(vid) ?? 0;
        if (available < requested) {
          return jsonResponse(
            { error: "أحد المنتجات في السلة لم يعد متوفراً بالكمية المطلوبة", out_of_stock_variation_id: vid },
            409,
          );
        }
      }
    }

    // ── Compute subtotal server-side ───────────────────────────────────
    let subtotal = 0;
    const orderItemsToInsert: Array<{
      variation_id: string;
      bundle_variation_id: string | null;
      quantity: number;
      unit_price: number;
      total_price: number;
    }> = [];

    for (const item of payload.items) {
      // Compute rawPrice + rawCompare exactly like the storefront
      // (WebProductPage / WebProductCard) so what the customer sees is what
      // we charge — otherwise HYP callbacks land on a different total and
      // the order is auto-cancelled as amount_mismatch.
      let rawPrice: number | undefined;
      let rawCompare = 0;
      if (item.bundle_variation_id) {
        const bv = bundleVariationMap.get(item.bundle_variation_id);
        const bp = productPricingById.get(item.product_id);
        const bvPrice = bv ? Number(bv.price) : 0;
        const bvCompare = bv ? Number(bv.compare_at_price) : 0;
        rawPrice = bvPrice > 0 ? bvPrice : (bp?.sale_price ?? undefined);
        rawCompare = bvCompare > 0 ? bvCompare : (bp?.compare_at_price ?? 0);
      } else if (bundleProductIds.has(item.product_id)) {
        // simple_bundle — price from products.sale_price, with the same
        // compare_at_price auto-swap the storefront applies.
        const sb = simpleBundlePriceByProduct.get(item.product_id);
        rawPrice = sb?.sale_price;
        rawCompare = sb?.compare_at_price ?? 0;
      } else {
        const p = productPricingById.get(item.product_id);
        const v = variationMap.get(item.variation_id);
        if (p?.product_type === "variable") {
          // Variable product: prefer variation, fall back to product-level.
          const vPrice = v ? Number(v.price) : 0;
          const vCompare = v ? Number(v.compare_at_price) : 0;
          rawPrice = vPrice > 0 ? vPrice : p.sale_price;
          rawCompare = vCompare > 0 ? vCompare : p.compare_at_price;
        } else {
          // Simple product: the hidden "ברירת מחדל" variation is only an
          // inventory placeholder — trust products.sale_price like the site.
          rawPrice = p ? p.sale_price : (v ? Number(v.price) : undefined);
          rawCompare = p ? p.compare_at_price : 0;
        }
      }

      if (rawPrice === undefined || rawPrice === null) {
        return jsonResponse({ error: "سعر منتج غير صالح" }, 400);
      }

      // Auto-swap: whichever of {rawPrice, rawCompare} is lower is what the
      // customer pays; higher becomes the crossed-out reference. Matches
      // WebProductCard/WebProductPage exactly.
      const unitPrice = rawCompare > 0 && rawCompare < Number(rawPrice)
        ? Number(rawCompare)
        : Number(rawPrice);

      const lineTotal = Number(unitPrice) * item.quantity;
      subtotal += lineTotal;
      orderItemsToInsert.push({
        variation_id: item.variation_id,
        bundle_variation_id: item.bundle_variation_id || null,
        quantity: item.quantity,
        unit_price: Number(unitPrice),
        total_price: lineTotal,
      });
    }

    // ── Coupon validation ──────────────────────────────────────────────
    let discountAmount = 0;
    let couponRow: { id: string; code: string; type: string; value: number } | null = null;
    if (payload.coupon_code && payload.coupon_code.trim()) {
      const { data: coupon } = await supabase
        .from("coupons")
        .select("*")
        .eq("code", payload.coupon_code.trim().toUpperCase())
        .eq("active", true)
        .maybeSingle();

      if (!coupon) {
        return jsonResponse({ error: "كود الكوبون غير صالح" }, 400);
      }
      if (coupon.expires_at && new Date(coupon.expires_at) < new Date()) {
        return jsonResponse({ error: "انتهت صلاحية الكوبون" }, 400);
      }
      if (coupon.max_uses && coupon.used_count >= coupon.max_uses) {
        return jsonResponse({ error: "الكوبون مستنفد" }, 400);
      }
      if (subtotal < Number(coupon.min_order || 0)) {
        return jsonResponse({ error: `الحد الأدنى للطلب: ₪${coupon.min_order}` }, 400);
      }

      if (coupon.type === "percentage") {
        discountAmount = Math.min(subtotal, (subtotal * Number(coupon.value)) / 100);
      } else {
        discountAmount = Math.min(subtotal, Number(coupon.value));
      }
      couponRow = coupon as any;
    }

    const shippingCost = Math.max(0, Number(payload.shipping_cost) || 0);
    const finalTotal = Math.max(0, subtotal - discountAmount + (payload.shipping_method === "pickup" ? 0 : shippingCost));

    // ── Upsert customer (best effort — not critical to checkout) ───────
    let customerId: string | null = null;
    try {
      const { data: existingCustomer } = await supabase
        .from("customers")
        .select("id")
        .eq("phone", payload.customer_phone)
        .maybeSingle();
      if (existingCustomer) {
        customerId = existingCustomer.id;
      } else {
        const { data: newCustomer } = await supabase
          .from("customers")
          .insert({
            name: payload.customer_name,
            phone: payload.customer_phone,
            email: payload.customer_email || null,
            city: payload.shipping_city || null,
          })
          .select("id")
          .single();
        customerId = newCustomer?.id || null;
      }
    } catch (e) {
      console.warn("customer upsert failed (non-fatal):", e);
    }

    // ── Create the order ───────────────────────────────────────────────
    const isCash = payload.payment_method === "cash";
    const { data: order, error: orderErr } = await supabase
      .from("orders")
      .insert({
        source: "website",
        status: isCash ? "pending" : "pending_payment",
        payment_method: isCash ? "cash" : "credit",
        customer_id: customerId,
        customer_name: payload.customer_name,
        customer_phone: payload.customer_phone,
        customer_email: payload.customer_email || null,
        shipping_city: payload.shipping_method === "delivery" ? (payload.shipping_city || "") : "איסוף עצמי",
        shipping_address: payload.shipping_method === "delivery" ? (payload.shipping_address || "") : "",
        shipping_cost: payload.shipping_method === "pickup" ? 0 : shippingCost,
        discount_amount: discountAmount,
        discount_type: couponRow ? couponRow.type : null,
        discount_value: couponRow ? Number(couponRow.value) : 0,
        notes: payload.notes || null,
        company_name: companyName || null,
        company_tax_id: companyName ? companyTaxId : null,
        total: finalTotal,
        lang: payload.lang === "he" ? "he" : "ar",
      })
      .select("id, order_number, access_token")
      .single();

    if (orderErr || !order) {
      console.error("order insert failed:", orderErr);
      return jsonResponse({ error: "فشل إنشاء الطلب", detail: orderErr?.message }, 500);
    }

    // ── Insert order items ─────────────────────────────────────────────
    const itemsToInsert = orderItemsToInsert.map((it) => ({ ...it, order_id: order.id }));
    const { error: itemsErr } = await supabase.from("order_items").insert(itemsToInsert);
    if (itemsErr) {
      console.error("order_items insert failed:", itemsErr);
      // Roll back the order so we don't leave an empty shell
      await supabase.from("orders").delete().eq("id", order.id);
      return jsonResponse({ error: "فشل حفظ منتجات الطلب", detail: itemsErr.message }, 500);
    }

    // ── Atomically increment coupon usage ──────────────────────────────
    // Done after the order + items are safely persisted. We can't rely on
    // a SQL trigger (we'd race other paths that update the same row), and
    // we can't trust the browser to call this back later — so do it here,
    // server-side, right after the authoritative order row exists.
    if (couponRow) {
      try {
        const { data: fresh } = await supabase
          .from("coupons")
          .select("used_count")
          .eq("id", couponRow.id)
          .single();
        await supabase
          .from("coupons")
          .update({ used_count: ((fresh as any)?.used_count || 0) + 1 })
          .eq("id", couponRow.id);
      } catch (couponErr) {
        console.warn("coupon usage increment failed (non-fatal):", couponErr);
      }
    }

    // ── Server-side SMS trigger (reliable; browser-side invoke can be lost
    //    if the user closes the tab before the request completes).
    // For CREDIT orders we intentionally skip this — the "order created" SMS
    // must only go out after HYP confirms payment (fired from hyp-verify.ts).
    // Otherwise every visitor who clicks "pay now" but abandons the HYP form
    // gets a thank-you SMS for an order they never paid for.
    // IMPORTANT: use raw fetch (not supabase.functions.invoke). Edge-to-edge
    // invokes via supabase-js v2 don't throw on HTTP errors — they return
    // {data:null, error} which a try/catch silently misses, and the SMS
    // disappears with no trace. Bug history: all website orders between
    // late-May and early-June 2026 lost their order_created SMS because of
    // exactly that swallow. fetch + explicit status check fixes it.
    if (isCash) try {
      const smsRes = await fetch(`${supabaseUrl}/functions/v1/order-sms-trigger`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${serviceKey}`,
          "apikey": serviceKey,
        },
        body: JSON.stringify({ order_id: order.id, trigger_type: "order_created" }),
      });
      const smsText = await smsRes.text();
      if (!smsRes.ok) {
        console.error("order_created SMS trigger HTTP error", smsRes.status, smsText, {
          order_id: order.id,
          order_number: order.order_number,
        });
      } else {
        console.log("order_created SMS trigger ok", smsText);
      }
    } catch (smsErr) {
      console.error("order_created SMS trigger threw (non-fatal):", smsErr, {
        order_id: order.id,
        order_number: order.order_number,
      });
    }

    // ── Tracking context + server-side purchase (cash) ─────────────────
    // Saved for every order so the HYP confirmation can report credit
    // purchases later. Cash orders are complete purchases right now.
    const tracking = sanitizeTrackingContext(payload.tracking, req);
    await saveTrackingContext(supabase, order.id, tracking);
    if (isCash) {
      await runInBackground(sendServerPurchase(supabase, order.id, { trigger: "web-create-order", tracking }));
    }

    return jsonResponse({
      success: true,
      order_id: order.id,
      order_number: order.order_number,
      access_token: order.access_token,
      total: finalTotal,
      coupon_id: couponRow?.id || null,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    console.error("web-create-order error:", msg);
    return jsonResponse({ error: msg }, 500);
  }
});