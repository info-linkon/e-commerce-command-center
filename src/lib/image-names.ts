// Descriptive storage names for product images (SEO): "products/<slug>-<suffix>.<ext>"
// instead of a random UUID. The slug comes from the product's URL slug (Latin,
// e.g. "bamboo-fiber-folding-table") or, when missing, from its name.
import { normalizeSlug } from "@/lib/slug";

/** URL/file-safe base: slug → name → "product"; at most 60 chars. */
export function imageBaseName(slug?: string | null, name?: string | null): string {
  const base = normalizeSlug(slug || "") || normalizeSlug(name || "") || "product";
  return base.slice(0, 60).replace(/-+$/, "") || "product";
}

function fileExt(fileName: string, fallback = "jpg"): string {
  const ext = (fileName.split(".").pop() || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return ext && ext.length <= 5 && ext !== fileName.toLowerCase() ? ext : fallback;
}

function shortId(len = 4): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, len);
}

/** Storage path for a new product image, e.g. "products/bamboo-table-3-a1b2.webp". */
export function productImagePath(opts: { slug?: string | null; name?: string | null; fileName: string; index?: number; suffix?: string }): string {
  const base = imageBaseName(opts.slug, opts.name);
  const parts = [base, opts.suffix ? normalizeSlug(opts.suffix) : "", opts.index ? String(opts.index) : "", shortId()].filter(Boolean);
  return `products/${parts.join("-")}.${fileExt(opts.fileName)}`;
}
