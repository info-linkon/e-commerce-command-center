import { describe, it, expect } from "vitest";
import { buildFulfillmentUpdate, isPickupOrder, PICKUP_CITY } from "@/lib/order-fulfillment";

describe("isPickupOrder", () => {
  it("detects the pickup city, the legacy notes prefix, and address-less free orders", () => {
    expect(isPickupOrder({ total: 100, shipping_city: PICKUP_CITY })).toBe(true);
    expect(isPickupOrder({ total: 100, notes: "🏪 איסוף עצמי - מחר" })).toBe(true);
    expect(isPickupOrder({ total: 100, shipping_cost: 0 })).toBe(true);
    expect(isPickupOrder({ total: 100, shipping_city: "חיפה", shipping_address: "הרצל 1", shipping_cost: 30 })).toBe(false);
  });
});

describe("buildFulfillmentUpdate", () => {
  it("delivery → pickup removes the address and the shipping cost from the total", () => {
    const u = buildFulfillmentUpdate(
      { total: 230, shipping_cost: 30, shipping_city: "חיפה", shipping_address: "הרצל 1", notes: "להתקשר" },
      { mode: "pickup" },
    );
    expect(u).toEqual({ shipping_city: PICKUP_CITY, shipping_address: null, shipping_cost: 0, notes: "להתקשר", total: 200 });
  });

  it("pickup → delivery adds the shipping cost and strips the pickup notes marker", () => {
    const u = buildFulfillmentUpdate(
      { total: 200, shipping_cost: 0, shipping_city: PICKUP_CITY, notes: "🏪 איסוף עצמי - בבוקר" },
      { mode: "delivery", city: " נצרת ", address: " הגליל 5 ", shippingCost: 35 },
    );
    expect(u).toEqual({ shipping_city: "נצרת", shipping_address: "הגליל 5", shipping_cost: 35, notes: "בבוקר", total: 235 });
  });

  it("requires a city and an address for delivery", () => {
    expect(() => buildFulfillmentUpdate({ total: 10 }, { mode: "delivery", city: "", address: "x", shippingCost: 0 })).toThrow();
    expect(() => buildFulfillmentUpdate({ total: 10 }, { mode: "delivery", city: "עכו", address: " ", shippingCost: 0 })).toThrow();
  });

  it("never goes below zero", () => {
    expect(buildFulfillmentUpdate({ total: 10, shipping_cost: 30 }, { mode: "pickup" }).total).toBe(0);
  });
});
