import { describe, it, expect } from "vitest";
import { copyName, copySku, copySlug } from "@/lib/copy-names";

describe("copy names", () => {
  it("gives a copy a new slug and SKU, without stacking suffixes", () => {
    expect(copySlug("camp-kit", "ab12")).toBe("camp-kit-copy-ab12");
    expect(copySlug("camp-kit-copy-ab12", "zz99")).toBe("camp-kit-copy-zz99");
    expect(copySlug(null)).toBeNull();
    expect(copySku("BKG-3CH", "ab12")).toBe("BKG-3CH-COPY-AB12");
    expect(copySku("BKG-3CH-COPY-AB12", "cd34")).toBe("BKG-3CH-COPY-CD34");
    expect(copySku("")).toBeNull();
  });
  it("marks the name once", () => {
    expect(copyName("מארז קמפינג")).toBe("מארז קמפינג (עותק)");
    expect(copyName("מארז קמפינג (עותק)")).toBe("מארז קמפינג (עותק)");
    expect(copyName("باكيج", "(نسخة)")).toBe("باكيج (نسخة)");
    expect(copyName(null)).toBeNull();
  });
});
