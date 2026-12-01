// Shared helpers for the read-only MCP server.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

export const TZ = "Asia/Jerusalem";
// Same definition as the CRM sales reports: these never count as sales.
export const NON_SALE_STATUSES = ["cancelled", "unfulfilled", "external_unfulfilled"];
export const VAT_RATE = 0.18; // same as the CRM profitability report

// ---------- helpers ----------

/** Offset like "+02:00" for Asia/Jerusalem on a given date. */
export function tzOffset(date: Date): string {
  const part = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "longOffset" })
    .formatToParts(date)
    .find((p) => p.type === "timeZoneName")?.value || "GMT+02:00";
  const m = part.match(/GMT([+-]\d{2}):?(\d{2})?/);
  return m ? `${m[1]}:${m[2] || "00"}` : "+02:00";
}

/** "YYYY-MM-DD" (Israel time) → ISO timestamp at start of that day; endOfDay → start of next day. */
export function dayBoundary(day: string, endOfDay = false): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`Invalid date "${day}", expected YYYY-MM-DD`);
  const d = new Date(`${day}T12:00:00Z`);
  if (endOfDay) d.setUTCDate(d.getUTCDate() + 1);
  const ymd = d.toISOString().slice(0, 10);
  return new Date(`${ymd}T00:00:00${tzOffset(d)}`).toISOString();
}

export function israelDay(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

export function todayIsrael(): string {
  return israelDay(new Date().toISOString());
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function range(args: Record<string, unknown>, defaultDays = 30) {
  const to = (args.to as string) || todayIsrael();
  const from = (args.from as string) || addDays(to, -(defaultDays - 1));
  return { from, to, fromIso: dayBoundary(from), toIso: dayBoundary(to, true) };
}

export const clamp = (v: unknown, def: number, max: number) => Math.max(1, Math.min(max, Math.floor(Number(v) || def)));
export const round2 = (n: number) => Math.round(n * 100) / 100;

/** Fetch all rows of a query in pages (capped). */
export async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>, cap = 20000): Promise<T[]> {
  const out: T[] = [];
  const page = 1000;
  for (let i = 0; i < cap; i += page) {
    const { data, error } = await build(i, i + page - 1);
    if (error) throw new Error((error as { message?: string }).message || String(error));
    out.push(...(data || []));
    if (!data || data.length < page) break;
  }
  return out;
}

export const itemName = (i: any) =>
  i.product_variations?.products?.name ||
  i.bundle_variations?.name_he ||
  i.bundle_variations?.name ||
  i.product_variations?.name ||
  "";

export function weekStart(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay()); // weeks start on Sunday (Israel)
  return d.toISOString().slice(0, 10);
}


export type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (db: SupabaseClient, args: Record<string, any>) => Promise<unknown>;
};

export const dateProps = {
  from: { type: "string", description: "Start date YYYY-MM-DD (Israel time). Default: 30 days before `to`." },
  to: { type: "string", description: "End date YYYY-MM-DD inclusive (Israel time). Default: today." },
};

