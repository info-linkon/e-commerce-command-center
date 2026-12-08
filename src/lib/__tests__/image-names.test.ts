import { describe, it, expect } from "vitest";
import { imageBaseName, productImagePath } from "@/lib/image-names";

describe("product image names", () => {
  it("uses the slug first, then the name", () => {
    expect(imageBaseName("bamboo-fiber-folding-table", "שולחן")).toBe("bamboo-fiber-folding-table");
    expect(imageBaseName("", "Baby Banter 2 - TG")).toBe("baby-banter-2-tg");
    expect(imageBaseName(null, "طاولة بامبو")).toBe("طاولة-بامبو");
    expect(imageBaseName(null, null)).toBe("product");
  });

  it("builds a descriptive path with extension and unique suffix", () => {
    const p = productImagePath({ slug: "mifwah", fileName: "IMG_1234.JPG", index: 2 });
    expect(p).toMatch(/^products\/mifwah-2-[0-9a-f]{4}\.jpg$/);
    expect(productImagePath({ slug: "mifwah", fileName: "noext" })).toMatch(/\.jpg$/);
    expect(productImagePath({ slug: "kettle", fileName: "a.webp", suffix: "Black 1L" })).toMatch(/^products\/kettle-black-1l-[0-9a-f]{4}\.webp$/);
  });

  it("caps very long names", () => {
    const p = productImagePath({ slug: "a".repeat(200), fileName: "x.png" });
    expect(p.length).toBeLessThan(90);
  });
});
