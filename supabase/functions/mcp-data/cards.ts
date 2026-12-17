// Card (HYP) payment attempts and their failure reasons, from payment_events.
import { dateProps, range, israelDay, fetchAll, round2, TZ, type Tool } from "./shared.ts";

// Standard Israeli card-processing (Shva) refusal codes that HYP passes through.
// Codes not listed here are HYP's own; their meaning is left empty rather than guessed.
const CCODE_MEANING: Record<string, string> = {
  "1": "כרטיס חסום",
  "2": "כרטיס גנוב",
  "3": "יש להתקשר לחברת האשראי",
  "4": "סירוב של חברת האשראי",
  "5": "כרטיס מזויף",
  "6": "ת.ז. או CVV שגויים",
  "33": "כרטיס לא תקין",
  "36": "כרטיס פג תוקף",
};

const FAIL_TYPES = ["hyp_callback_declined", "hyp_amount_mismatch"];

function parseCCode(message: string | null, metadata: any): string | null {
  const fromMeta = metadata?.CCode ?? metadata?.input_CCode;
  if (fromMeta !== undefined && fromMeta !== null && String(fromMeta) !== "") return String(fromMeta);
  const m = (message || "").match(/CCode=([0-9]+)/);
  return m ? m[1] : null;
}

function reasonOf(eventType: string, message: string | null, metadata: any) {
  if (eventType === "hyp_amount_mismatch") {
    return { code: null, reason: "סכום החיוב שונה מסכום ההזמנה", detail: message };
  }
  if (eventType.startsWith("hyp_verify_")) {
    const code = parseCCode(message, metadata);
    return { code, reason: "אימות העסקה מול HYP נכשל", detail: message };
  }
  const code = parseCCode(message, metadata);
  const errMsg = (message || "").match(/errMsg=(.*)$/)?.[1]?.trim() || null;
  return {
    code,
    reason: (code && CCODE_MEANING[code]) || (code ? `קוד HYP ${code} (פירוט לא ידוע)` : "לא ידוע"),
    detail: errMsg || null,
  };
}

export const CARD_TOOLS: Tool[] = [
  {
    name: "card_payment_failures",
    title: "Card payment failures",
    description:
      "Failed credit-card (HYP) payment attempts with the failure reason: the HYP/Shva result code (CCode), its meaning where known (e.g. 4 = refused by the card company, 6 = wrong ID/CVV, 36 = expired card), the amount, the order and whether the customer paid successfully later. Also a summary by reason and the success rate of card attempts in the range.",
    inputSchema: {
      type: "object",
      properties: {
        ...dateProps,
        order_number: { type: "number", description: "Only attempts for this order." },
        code: { type: "string", description: "Only failures with this CCode, e.g. \"3001\"." },
      },
    },
    run: async (db, args) => {
      const r = range(args);
      let orderId: string | null = null;
      if (args.order_number) {
        const { data: o } = await db.from("orders").select("id").eq("order_number", Number(args.order_number)).maybeSingle();
        if (!o) return { error: `Order ${args.order_number} not found` };
        orderId = (o as any).id;
      }

      const events = await fetchAll<any>((a, b) => {
        let q = db.from("payment_events")
          .select("event_type, success, message, metadata, created_at, order_id, orders(order_number, status, total, payment_method, customer_name)")
          .or("event_type.in.(hyp_callback_declined,hyp_amount_mismatch),event_type.like.hyp_verify_*")
          .gte("created_at", r.fromIso).lt("created_at", r.toIso)
          .order("created_at", { ascending: false });
        if (orderId) q = q.eq("order_id", orderId);
        return q.range(a, b);
      });

      const isFailure = (e: any) => FAIL_TYPES.includes(e.event_type) || (e.event_type.startsWith("hyp_verify_") && e.success === false);
      const isSuccess = (e: any) => e.event_type.startsWith("hyp_verify_") && e.success === true && e.message === "payment_recorded";
      const paidOrders = new Set(events.filter(isSuccess).map((e) => e.order_id));

      // An order may have been paid after this range — check those separately.
      const failed = events.filter(isFailure);
      const unpaidIds = [...new Set(failed.map((e) => e.order_id).filter((id) => id && !paidOrders.has(id)))];
      if (unpaidIds.length) {
        const { data: later } = await db.from("payment_events").select("order_id")
          .in("order_id", unpaidIds).like("event_type", "hyp_verify_%").eq("success", true).eq("message", "payment_recorded");
        for (const l of later || []) paidOrders.add((l as any).order_id);
      }

      let rows = failed.map((e) => {
        const why = reasonOf(e.event_type, e.message, e.metadata);
        const o = e.orders || {};
        return {
          time: israelDay(e.created_at) + " " + new Date(e.created_at).toLocaleTimeString("he-IL", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }),
          order_number: o.order_number ?? null,
          customer_name: o.customer_name ?? null,
          attempted_amount: e.metadata?.Amount != null ? Number(e.metadata.Amount) : null,
          order_total: o.total != null ? Number(o.total) : null,
          code: why.code,
          reason: why.reason,
          detail: why.detail,
          paid_later: paidOrders.has(e.order_id),
          order_status: o.status ?? null,
        };
      });
      if (args.code) rows = rows.filter((x) => x.code === String(args.code));

      const byReason = new Map<string, { code: string | null; reason: string; count: number; amount: number }>();
      for (const x of rows) {
        const k = `${x.code}|${x.reason}`;
        const cur = byReason.get(k) || { code: x.code, reason: x.reason, count: 0, amount: 0 };
        cur.count++;
        cur.amount += x.attempted_amount || 0;
        byReason.set(k, cur);
      }
      const successes = events.filter(isSuccess).length;
      const attempts = successes + failed.length;

      return {
        from: r.from, to: r.to, currency: "ILS",
        successful_payments: successes,
        failed_attempts: rows.length,
        success_rate_pct: attempts ? round2((successes / attempts) * 100) : null,
        failed_orders_never_paid: new Set(rows.filter((x) => !x.paid_later).map((x) => x.order_number)).size,
        by_reason: [...byReason.values()].sort((a, b) => b.count - a.count).map((x) => ({ ...x, amount: round2(x.amount) })),
        failures: rows.slice(0, 300),
        note: "Codes 1–36 are standard card-company (Shva) refusals. Other codes are HYP's own; their meaning is in HYP's error-code table and is not guessed here.",
      };
    },
  },
];
