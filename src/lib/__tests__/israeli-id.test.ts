import { describe, it, expect } from "vitest";
import { isValidIsraeliId, normalizeIsraeliId } from "@/lib/israeli-id";

describe("israeli company number / id", () => {
  it("accepts valid numbers", () => {
    expect(isValidIsraeliId("516179157")).toBe(true); // ח.פ format 51xxxxxxx
    expect(isValidIsraeliId("000000018")).toBe(true);
    expect(isValidIsraeliId("123456782")).toBe(true);
  });
  it("accepts separators and RTL marks", () => {
    expect(isValidIsraeliId("51-617915-7")).toBe(true);
    expect(isValidIsraeliId("‏516 179 157")).toBe(true);
    expect(normalizeIsraeliId("51-617915-7")).toBe("516179157");
  });
  it("rejects wrong check digit, length or empty", () => {
    expect(isValidIsraeliId("516179158")).toBe(false);
    expect(isValidIsraeliId("12345678")).toBe(false); // padded → 012345678, bad check digit
    expect(isValidIsraeliId("1234")).toBe(false);
    expect(isValidIsraeliId("1234567890")).toBe(false);
    expect(isValidIsraeliId("000000000")).toBe(false);
    expect(isValidIsraeliId("")).toBe(false);
    expect(isValidIsraeliId(null)).toBe(false);
  });
});

describe("licensed dealer (עוסק מורשה)", () => {
  it("accepts a valid ע.מ (same 9-digit check digit as an ID / ח.פ)", () => {
    expect(isValidIsraeliId("039337423")).toBe(true);
    expect(isValidIsraeliId("39337423")).toBe(true); // leading zero omitted → padded
    expect(normalizeIsraeliId("39337423")).toBe("039337423");
  });
});
