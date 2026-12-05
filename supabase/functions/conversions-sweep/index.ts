// Reports paid website CARD orders to TikTok / Meta / GA4 from the server.
//
// Why: cash orders are reported from web-create-order. Card orders are paid on
// HYP, and the HYP payment flow is deliberately left untouched, so they were
// only reported by the browser pixel on the confirmation page — lost when the
// customer closes the tab, uses an ad blocker, or the TikTok / Instagram in-app
// browser doesn't return. This sweep (pg_cron, every 30 min) finds paid card
// orders from the last 7 days with no `server_conversion` yet and sends them via
// the shared sendServerPurchase (same event ids as the browser pixel → the
// platforms dedupe; once per order).
//
// Auth: x-cron-token header (Vault secret conversions_cron_token) or the service role.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendServerPurchase } from "../_shared/server-conversions.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const MAX_AGE_DAYS = 7; // Meta / TikTok accept events up to 7 days old
const MIN_AGE_MINUTES = 3; // let the HYP confirmation + browser pixel happen first

Deno.serve(async (req) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  const bearer = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const cronToken = req.headers.get("x-cron-token");
  let allowed = bearer === serviceKey;
  if (!allowed && cronToken) {
    const { data } = await supabase.rpc("verify_conversions_cron_token", { p_token: cronToken });
    allowed = !!data;
  }
  if (!allowed) return json({ error: "Unauthorized" }, 401);

  const since = new Date(Date.now() - MAX_AGE_DAYS * 86400_000).toISOString();
  const { data: orders, error } = await supabase
    .from("orders")
    .select("id, order_number, created_at, updated_at, payments(created_at, reference)")
    .eq("source", "website")
    .not("hyp_transaction_id", "is", null)
    .is("deleted_at", null)
    .not("status", "in", "(cancelled,unfulfilled,external_unfulfilled)")
    .gte("created_at", since)
    .order("created_at")
    .limit(200);
  if (error) return json({ error: error.message }, 500);

  const ids = (orders || []).map((o) => o.id);
  const reported = new Set<string>();
  if (ids.length) {
    const { data: ev } = await supabase
      .from("payment_events")
      .select("order_id")
      .eq("event_type", "server_conversion")
      .in("order_id", ids);
    for (const e of ev || []) reported.add(e.order_id);
  }

  const results: { order_number: number; paid_at: string }[] = [];
  for (const o of orders || []) {
    if (reported.has(o.id)) continue;
    // Payment time = the HYP payment row (fallback: last order update).
    const hypPay = (o.payments || [])
      .filter((p: { reference: string | null }) => String(p.reference || "").startsWith("HYP"))
      .map((p: { created_at: string }) => p.created_at)
      .sort()[0];
    const paidAt = hypPay || o.updated_at || o.created_at;
    if (Date.now() - new Date(paidAt).getTime() < MIN_AGE_MINUTES * 60_000) continue;
    await sendServerPurchase(supabase, o.id, {
      trigger: "conversions-sweep(card)",
      eventTime: Math.floor(new Date(paidAt).getTime() / 1000),
    });
    results.push({ order_number: o.order_number, paid_at: paidAt });
  }

  return json({ checked: orders?.length || 0, sent: results.length, orders: results });
});
