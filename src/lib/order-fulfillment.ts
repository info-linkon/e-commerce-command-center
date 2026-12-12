// Self-pickup ↔ delivery switching for an existing order.
//
// A pickup order has no dedicated column: the web checkout and the POS store
// shipping_city = "איסוף עצמי" (and older web orders prefix the notes with
// "🏪 איסוף עצמי"). Orders with no address and no shipping cost are treated as
// pickup too.

export const PICKUP_CITY = "איסוף עצמי";
const PICKUP_NOTE_PREFIX = /^🏪\s*איסוף עצמי\s*[-–·:]?\s*/u;

export interface FulfillmentOrderFields {
  total: number | string | null;
  shipping_cost?: number | string | null;
  shipping_city?: string | null;
  shipping_address?: string | null;
  notes?: string | null;
}

export function isPickupOrder(o: FulfillmentOrderFields): boolean {
  return (
    o.shipping_city === PICKUP_CITY ||
    (o.notes || "").startsWith("🏪 איסוף עצמי") ||
    (Number(o.shipping_cost || 0) === 0 && !o.shipping_address && !o.shipping_city)
  );
}

export type FulfillmentTarget =
  | { mode: "pickup" }
  | { mode: "delivery"; city: string; address: string; shippingCost: number };

export interface FulfillmentUpdate {
  shipping_city: string;
  shipping_address: string | null;
  shipping_cost: number;
  notes: string | null;
  total: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The order fields to write when switching. The total moves by the change in
 * shipping cost only (items and discount stay as they are).
 */
export function buildFulfillmentUpdate(order: FulfillmentOrderFields, target: FulfillmentTarget): FulfillmentUpdate {
  const oldShipping = Math.max(0, Number(order.shipping_cost) || 0);
  const notes = (order.notes || "").replace(PICKUP_NOTE_PREFIX, "").trim() || null;

  if (target.mode === "pickup") {
    return {
      shipping_city: PICKUP_CITY,
      shipping_address: null,
      shipping_cost: 0,
      notes,
      total: round2(Math.max(0, (Number(order.total) || 0) - oldShipping)),
    };
  }

  const city = target.city.trim();
  const address = target.address.trim();
  if (!city || city === PICKUP_CITY) throw new Error("יש להזין עיר למשלוח");
  if (!address) throw new Error("יש להזין כתובת למשלוח");
  const newShipping = round2(Math.max(0, Number(target.shippingCost) || 0));
  return {
    shipping_city: city,
    shipping_address: address,
    shipping_cost: newShipping,
    notes,
    total: round2(Math.max(0, (Number(order.total) || 0) - oldShipping + newShipping)),
  };
}
