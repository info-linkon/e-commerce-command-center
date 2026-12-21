// Names, slugs and SKUs for a duplicated product / bundle. Slugs are unique
// (case-insensitive) and SKUs are meant to be, so a copy always gets new ones.

const suffix = (seed?: string) => seed ?? Math.random().toString(36).slice(2, 6);

export function copySlug(slug: string | null | undefined, seed?: string): string | null {
  if (!slug) return null;
  const base = slug.replace(/-copy(-[a-z0-9]+)?$/i, "");
  return `${base}-copy-${suffix(seed)}`;
}

export function copySku(sku: string | null | undefined, seed?: string): string | null {
  if (!sku) return null;
  const base = sku.replace(/-COPY(-[A-Z0-9]+)?$/i, "");
  return `${base}-COPY-${suffix(seed).toUpperCase()}`;
}

export function copyName(name: string | null | undefined, marker = "(עותק)"): string | null {
  if (!name) return name ?? null;
  return name.includes(marker) ? name : `${name} ${marker}`;
}
