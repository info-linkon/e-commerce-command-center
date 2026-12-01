// Meta (Facebook / Instagram) read-only tools for the MCP server.
//
// Secrets (edge function env, never in code / git, never returned):
//   META_ACCESS_TOKEN   – System User token with read-only scopes
//   META_AD_ACCOUNT_ID  – optional, default act_1742167256407364
// Responses are cached ~15 min in public.mcp_cache (key never contains the token).
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { range, israelDay, addDays, weekStart, dayBoundary, round2, clamp, type Tool } from "./shared.ts";

const GRAPH = "https://graph.facebook.com/v21.0";
const CACHE_TTL_MS = 15 * 60 * 1000;
const AD_ACCOUNT = () => {
  const id = (Deno.env.get("META_AD_ACCOUNT_ID") || "act_1742167256407364").trim();
  return id.startsWith("act_") ? id : `act_${id}`;
};

class MetaError extends Error {}

/** Remove any token from text we might return. */
function scrub(text: string): string {
  const t = Deno.env.get("META_ACCESS_TOKEN") || "";
  let out = t ? text.split(t).join("<token>") : text;
  out = out.replace(/access_token=[^&\s"]+/g, "access_token=<token>").replace(/EAA[A-Za-z0-9]{20,}/g, "<token>");
  return out;
}

function explain(err: any): string {
  const code = err?.code, sub = err?.error_subcode;
  if (code === 190) return "Meta access token is invalid, expired or revoked (code 190). A new System User token must be saved in the server secret META_ACCESS_TOKEN.";
  if (code === 200 && sub === 5258005) return "Meta blocked API access for this app/token (code 200, subcode 5258005 'API access blocked'). Check the app (Elwejha Ads) status in Meta for Developers / Business Settings — e.g. app restricted, not in Live mode, or the system user lacks access.";
  if (code === 10 || code === 200 || code === 100 && /permission/i.test(err?.message || "")) return `Meta permission error (code ${code}): ${err?.message}`;
  if (code === 4 || code === 17 || code === 32 || code === 613 || code === 80004) return `Meta rate limit reached (code ${code}). Try again in a few minutes.`;
  return `Meta API error (code ${code ?? "?"}${sub ? `/${sub}` : ""}): ${err?.message || "unknown error"}`;
}

async function cacheGet(db: SupabaseClient, key: string) {
  const { data } = await db.from("mcp_cache").select("value, expires_at").eq("key", key).maybeSingle();
  if (data && new Date(data.expires_at).getTime() > Date.now()) return data.value;
  return undefined;
}
async function cacheSet(db: SupabaseClient, key: string, value: unknown) {
  await db.from("mcp_cache").upsert({ key, value, expires_at: new Date(Date.now() + CACHE_TTL_MS).toISOString() });
}

/** GET a Graph path (cached). `token` overrides the system token (page tokens) and is never part of the cache key. */
async function graph(db: SupabaseClient, path: string, params: Record<string, unknown> = {}, opts: { token?: string; noCache?: boolean } = {}): Promise<any> {
  const token = opts.token || Deno.env.get("META_ACCESS_TOKEN");
  if (!token) throw new MetaError("Meta is not connected: the server secret META_ACCESS_TOKEN is not set.");
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) qs.set(k, typeof v === "string" ? v : JSON.stringify(v));
  const key = `meta:${path}?${qs.toString()}`;
  if (!opts.noCache) {
    const hit = await cacheGet(db, key);
    if (hit !== undefined) return hit;
  }
  qs.set("access_token", token);
  let res: Response;
  try {
    res = await fetch(`${GRAPH}/${path}?${qs.toString()}`);
  } catch (e) {
    throw new MetaError(scrub(`Could not reach Meta API: ${e instanceof Error ? e.message : e}`));
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.error) throw new MetaError(scrub(explain(body?.error || { message: `HTTP ${res.status}` })));
  if (!opts.noCache) await cacheSet(db, key, body);
  return body;
}

/** Follow paging.next (up to maxPages). */
async function graphAll(db: SupabaseClient, path: string, params: Record<string, unknown>, opts: { token?: string; maxPages?: number } = {}): Promise<any[]> {
  const out: any[] = [];
  let after: string | undefined;
  for (let i = 0; i < (opts.maxPages || 20); i++) {
    const page = await graph(db, path, { ...params, ...(after ? { after } : {}) }, { token: opts.token });
    out.push(...(page.data || []));
    after = page.paging?.cursors?.after;
    if (!page.paging?.next || !after) break;
  }
  return out;
}

// ---------- metrics ----------

const PURCHASE_TYPES = ["purchase", "offsite_conversion.fb_pixel_purchase", "omni_purchase", "onsite_web_purchase"];
const INSIGHT_FIELDS = "spend,impressions,reach,frequency,inline_link_clicks,inline_link_click_ctr,ctr,cpm,actions,action_values,date_start,date_stop";

function pickAction(list: any[] | undefined): number {
  if (!Array.isArray(list)) return 0;
  for (const t of PURCHASE_TYPES) {
    const a = list.find((x) => x.action_type === t);
    if (a) return Number(a.value || 0);
  }
  return 0;
}

function metrics(row: any) {
  const spend = Number(row.spend || 0);
  const purchases = pickAction(row.actions);
  const value = pickAction(row.action_values);
  return {
    spend: round2(spend),
    impressions: Number(row.impressions || 0),
    reach: Number(row.reach || 0),
    frequency: row.frequency !== undefined ? round2(Number(row.frequency)) : undefined,
    link_clicks: Number(row.inline_link_clicks || 0),
    link_ctr_pct: row.inline_link_click_ctr !== undefined ? round2(Number(row.inline_link_click_ctr)) : null,
    ctr_all_pct: row.ctr !== undefined ? round2(Number(row.ctr)) : null,
    cpm: row.cpm !== undefined ? round2(Number(row.cpm)) : null,
    cpc_link: Number(row.inline_link_clicks || 0) > 0 ? round2(spend / Number(row.inline_link_clicks)) : null,
    purchases,
    purchase_value: round2(value),
    roas: spend > 0 ? round2(value / spend) : null,
    cost_per_purchase: purchases > 0 ? round2(spend / purchases) : null,
  };
}

/** Sunday-based weeks clipped to [from, to]. */
function weekRanges(from: string, to: string) {
  const out: { since: string; until: string }[] = [];
  let s = from;
  while (s <= to) {
    const wEnd = addDays(weekStart(s), 6);
    const until = wEnd < to ? wEnd : to;
    out.push({ since: s, until });
    s = addDays(until, 1);
  }
  return out;
}

async function accountInfo(db: SupabaseClient) {
  const a = await graph(db, AD_ACCOUNT(), { fields: "name,currency,timezone_name,account_status" });
  return { ad_account: a.name, currency: a.currency, account_timezone: a.timezone_name };
}

/** Insights split into time buckets. Weekly uses explicit Sunday weeks (time_ranges) so reach is correct per week. */
async function insights(db: SupabaseClient, level: string, fields: string, from: string, to: string, groupBy: string, extra: Record<string, unknown> = {}) {
  const base: Record<string, unknown> = { level, fields, limit: 500, ...extra };
  if (groupBy === "week") {
    const ranges = weekRanges(from, to);
    const out: any[] = [];
    for (let i = 0; i < ranges.length; i += 30) {
      out.push(...await graphAll(db, `${AD_ACCOUNT()}/insights`, { ...base, time_ranges: ranges.slice(i, i + 30) }));
    }
    return out;
  }
  const time: Record<string, unknown> = { time_range: { since: from, until: to } };
  if (groupBy === "day") time.time_increment = 1;
  if (groupBy === "month") time.time_increment = "monthly";
  return graphAll(db, `${AD_ACCOUNT()}/insights`, { ...base, ...time });
}

const groupByProp = { type: "string", enum: ["day", "week", "month", "none"] };
const dates = {
  from: { type: "string", description: "Start date YYYY-MM-DD. Default: 30 days before `to`." },
  to: { type: "string", description: "End date YYYY-MM-DD inclusive. Default: today." },
};
const NOTE = "Amounts in the ad account currency (ILS). Dates follow the ad account timezone.";

// ---------- page / instagram helpers ----------

async function pageAndIg(db: SupabaseClient) {
  const pages = await graphAll(db, "me/accounts", { fields: "id,name,access_token,instagram_business_account{id,username}" }, { maxPages: 2 });
  if (!pages.length) throw new MetaError("No Facebook Page is available to this token (/me/accounts is empty). Give the system user access to the Page.");
  const p = pages[0];
  return { pageId: p.id as string, pageName: p.name as string, pageToken: p.access_token as string | undefined, igId: p.instagram_business_account?.id as string | undefined, igUsername: p.instagram_business_account?.username as string | undefined };
}

/** Unix seconds for an Israel-time day boundary. */
function unix(day: string, end = false) {
  return Math.floor(new Date(dayBoundary(day, end)).getTime() / 1000);
}

function chunks(from: string, to: string, days: number) {
  const out: { since: string; until: string }[] = [];
  let s = from;
  while (s <= to) {
    const e = addDays(s, days - 1) < to ? addDays(s, days - 1) : to;
    out.push({ since: s, until: e });
    s = addDays(e, 1);
  }
  return out;
}

/** Fetch metrics one by one so a deprecated / unsupported metric doesn't fail the whole call. */
async function safeMetrics(db: SupabaseClient, path: string, metricsList: string[], params: Record<string, unknown>, token?: string) {
  const ok: Record<string, any> = {};
  const unavailable: Record<string, string> = {};
  for (const m of metricsList) {
    try {
      const r = await graph(db, path, { ...params, metric: m }, { token });
      ok[m] = r.data?.[0] ?? null;
    } catch (e) {
      unavailable[m] = e instanceof Error ? e.message : String(e);
    }
  }
  return { ok, unavailable };
}

function sumValues(metricObj: any): number | null {
  if (!metricObj) return null;
  if (metricObj.total_value?.value !== undefined) return Number(metricObj.total_value.value);
  if (Array.isArray(metricObj.values)) return metricObj.values.reduce((s: number, v: any) => s + (typeof v.value === "number" ? v.value : 0), 0);
  return null;
}

// ---------- tools ----------

export const META_TOOLS: Tool[] = [
  {
    name: "meta_spend",
    title: "Meta Ads — spend & results",
    description: `Ad account totals for a date range: spend, impressions, reach, link clicks, purchases, purchase value, ROAS, CPM, CTR. group_by day / week (Sun–Sat) / month / none. ${NOTE}`,
    inputSchema: { type: "object", properties: { ...dates, group_by: { ...groupByProp, description: "Default none." } } },
    run: async (db, args) => {
      const r = range(args);
      const g = args.group_by || "none";
      const [info, rows] = await Promise.all([accountInfo(db), insights(db, "account", INSIGHT_FIELDS, r.from, r.to, g)]);
      const periods = rows.map((x) => ({ from: x.date_start, to: x.date_stop, ...metrics(x) })).sort((a, b) => a.from.localeCompare(b.from));
      const total = g === "none" ? undefined : metrics((await insights(db, "account", INSIGHT_FIELDS, r.from, r.to, "none"))[0] || {});
      return { ...info, from: r.from, to: r.to, group_by: g, total: total ?? periods[0] ?? metrics({}), periods: g === "none" ? undefined : periods };
    },
  },
  {
    name: "meta_campaigns",
    title: "Meta Ads — campaigns",
    description: `Per campaign: name, status, objective, daily/lifetime budget, and spend, impressions, reach, frequency, link clicks, purchases, value, ROAS, CPM, CTR for the date range. Lists campaigns that spent in the range plus all active ones. ${NOTE}`,
    inputSchema: { type: "object", properties: { ...dates } },
    run: async (db, args) => {
      const r = range(args);
      const [info, rows, camps] = await Promise.all([
        accountInfo(db),
        insights(db, "campaign", `campaign_id,campaign_name,${INSIGHT_FIELDS}`, r.from, r.to, "none"),
        graphAll(db, `${AD_ACCOUNT()}/campaigns`, { fields: "id,name,status,effective_status,objective,daily_budget,lifetime_budget,start_time,stop_time,updated_time", limit: 200 }),
      ]);
      const byId = new Map(rows.map((x) => [x.campaign_id, x]));
      const out = camps
        .filter((c) => byId.has(c.id) || c.effective_status === "ACTIVE")
        .map((c) => ({
          id: c.id, name: c.name, status: c.status, effective_status: c.effective_status, objective: c.objective,
          daily_budget: c.daily_budget ? Number(c.daily_budget) / 100 : null,
          lifetime_budget: c.lifetime_budget ? Number(c.lifetime_budget) / 100 : null,
          start: c.start_time || null, stop: c.stop_time || null, updated_time: c.updated_time || null,
          ...metrics(byId.get(c.id) || {}),
        }))
        .sort((a, b) => b.spend - a.spend);
      return { ...info, from: r.from, to: r.to, campaigns: out };
    },
  },
  {
    name: "meta_ads",
    title: "Meta Ads — ads",
    description: `Per ad: name, ad set, campaign, status, last edit time (updated_time), spend, impressions, reach, frequency, link clicks, purchases, value, ROAS, CPM, CTR, and quality / engagement / conversion rankings (Meta only gives rankings to ads with 500+ impressions). Optional split by week. ${NOTE}`,
    inputSchema: {
      type: "object",
      properties: {
        ...dates,
        by_week: { type: "boolean", description: "Split each ad by week (Sun–Sat). Default false." },
        only_with_spend: { type: "boolean", description: "Default true." },
        limit: { type: "number", description: "Max ads (default 100, max 500)." },
      },
    },
    run: async (db, args) => {
      const r = range(args);
      const fields = `ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,quality_ranking,engagement_rate_ranking,conversion_rate_ranking,${INSIGHT_FIELDS}`;
      const [info, rows, ads] = await Promise.all([
        accountInfo(db),
        insights(db, "ad", fields, r.from, r.to, args.by_week ? "week" : "none"),
        graphAll(db, `${AD_ACCOUNT()}/ads`, { fields: "id,name,status,effective_status,updated_time,created_time,adset{name,daily_budget,lifetime_budget},campaign{name}", limit: 200 }, { maxPages: 10 }),
      ]);
      const meta = new Map(ads.map((a) => [a.id, a]));
      const rank = (v: any) => (v && v !== "UNKNOWN" ? v : null);
      let out = rows.map((x) => {
        const a = meta.get(x.ad_id) || {};
        return {
          ad_id: x.ad_id, ad: x.ad_name, ad_set: x.adset_name, campaign: x.campaign_name,
          status: a.status ?? null, effective_status: a.effective_status ?? null,
          updated_time: a.updated_time ?? null, created_time: a.created_time ?? null,
          ad_set_daily_budget: a.adset?.daily_budget ? Number(a.adset.daily_budget) / 100 : null,
          week: args.by_week ? { from: x.date_start, to: x.date_stop } : undefined,
          ...metrics(x),
          quality_ranking: rank(x.quality_ranking), engagement_rate_ranking: rank(x.engagement_rate_ranking), conversion_rate_ranking: rank(x.conversion_rate_ranking),
        };
      });
      if (args.only_with_spend === false) {
        const seen = new Set(out.map((o) => o.ad_id));
        for (const a of ads) if (!seen.has(a.id)) out.push({ ad_id: a.id, ad: a.name, ad_set: a.adset?.name, campaign: a.campaign?.name, status: a.status, effective_status: a.effective_status, updated_time: a.updated_time, created_time: a.created_time, ad_set_daily_budget: null, week: undefined, ...metrics({}), quality_ranking: null, engagement_rate_ranking: null, conversion_rate_ranking: null });
      }
      out.sort((a, b) => (a.week?.from || "").localeCompare(b.week?.from || "") || b.spend - a.spend);
      return { ...info, from: r.from, to: r.to, by_week: !!args.by_week, ads: out.slice(0, clamp(args.limit, 100, 500)) };
    },
  },
  {
    name: "meta_pixel_events",
    title: "Meta Pixel — events",
    description: "Daily counts of PageView, ViewContent, AddToCart, InitiateCheckout and Purchase received by the Meta Pixel, plus when the pixel last fired — to check the pixel is working. Days are Israel time.",
    inputSchema: { type: "object", properties: { ...dates } },
    run: async (db, args) => {
      const r = range({ ...args, from: args.from || addDays(args.to || israelDay(new Date().toISOString()), -13) });
      const px = await graphAll(db, `${AD_ACCOUNT()}/adspixels`, { fields: "id,name,last_fired_time,is_unavailable" }, { maxPages: 1 });
      if (!px.length) throw new MetaError("No Meta Pixel is connected to the ad account (or the token can't see it).");
      const pixel = px[0];
      const EVENTS = ["PageView", "ViewContent", "AddToCart", "InitiateCheckout", "Purchase"];
      const days = new Map<string, Record<string, number>>();
      for (const c of chunks(r.from, r.to, 7)) {
        const stats = await graph(db, `${pixel.id}/stats`, { aggregation: "event", start_time: unix(c.since), end_time: unix(c.until, true) });
        for (const bucket of stats.data || []) {
          const day = israelDay(new Date(typeof bucket.start_time === "number" ? bucket.start_time * 1000 : bucket.start_time).toISOString());
          const row = days.get(day) || Object.fromEntries(EVENTS.map((e) => [e, 0]));
          for (const ev of bucket.data || []) if (EVENTS.includes(ev.value)) row[ev.value] += Number(ev.count || 0);
          days.set(day, row);
        }
      }
      const rows = [...days.entries()].filter(([d]) => d >= r.from && d <= r.to).sort(([a], [b]) => a.localeCompare(b)).map(([date, v]) => ({ date, ...v }));
      const totals = Object.fromEntries(EVENTS.map((e) => [e, rows.reduce((s, x: any) => s + x[e], 0)]));
      return {
        pixel: { id: pixel.id, name: pixel.name, last_fired_time: pixel.last_fired_time || null, unavailable: !!pixel.is_unavailable },
        from: r.from, to: r.to, totals, days: rows,
      };
    },
  },
  {
    name: "facebook_page_insights",
    title: "Facebook Page — insights & posts",
    description: "Facebook Page: followers, reach and engagement for the date range (metrics Meta no longer supports are listed under unavailable_metrics), plus recent posts with reactions, comments and shares.",
    inputSchema: { type: "object", properties: { ...dates, posts_limit: { type: "number", description: "Default 20, max 50." } } },
    run: async (db, args) => {
      const r = range(args);
      const { pageId, pageName, pageToken } = await pageAndIg(db);
      const tok = pageToken || undefined;
      const page = await graph(db, pageId, { fields: "name,followers_count,fan_count,link" }, { token: tok });
      const METRICS = ["page_impressions_unique", "page_post_engagements", "page_daily_follows_unique", "page_views_total"];
      const totals: Record<string, number | null> = {};
      const unavailable: Record<string, string> = {};
      for (const c of chunks(r.from, r.to, 90)) {
        const res = await safeMetrics(db, `${pageId}/insights`, METRICS, { period: "day", since: c.since, until: addDays(c.until, 1) }, tok);
        for (const [m, v] of Object.entries(res.ok)) totals[m] = (totals[m] ?? 0) + (sumValues(v) ?? 0);
        Object.assign(unavailable, res.unavailable);
      }
      const posts = await graphAll(db, `${pageId}/posts`, {
        fields: "id,message,created_time,permalink_url,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)",
        since: unix(r.from), until: unix(r.to, true), limit: 50,
      }, { token: tok, maxPages: 2 });
      return {
        page: { id: pageId, name: page.name || pageName, followers: page.followers_count ?? null, likes: page.fan_count ?? null, link: page.link ?? null },
        from: r.from, to: r.to,
        reach: totals.page_impressions_unique ?? null,
        post_engagements: totals.page_post_engagements ?? null,
        new_follows: totals.page_daily_follows_unique ?? null,
        page_views: totals.page_views_total ?? null,
        unavailable_metrics: Object.keys(unavailable).length ? unavailable : undefined,
        posts: posts.slice(0, clamp(args.posts_limit, 20, 50)).map((p) => ({
          date: p.created_time, text: (p.message || "").slice(0, 200), link: p.permalink_url,
          reactions: p.reactions?.summary?.total_count ?? 0, comments: p.comments?.summary?.total_count ?? 0, shares: p.shares?.count ?? 0,
        })),
      };
    },
  },
  {
    name: "instagram_insights",
    title: "Instagram — insights & posts",
    description: "Instagram business account: followers, reach, profile views and engagement for the date range, plus recent posts and reels with reach, likes, comments, saves, shares and views.",
    inputSchema: { type: "object", properties: { ...dates, media_limit: { type: "number", description: "Default 20, max 50." } } },
    run: async (db, args) => {
      const r = range(args);
      const { igId, igUsername } = await pageAndIg(db);
      if (!igId) throw new MetaError("No Instagram business account is linked to the Facebook Page available to this token.");
      const acct = await graph(db, igId, { fields: "username,followers_count,follows_count,media_count" });
      const METRICS = ["reach", "profile_views", "accounts_engaged", "total_interactions", "views"];
      const totals: Record<string, number> = {};
      const unavailable: Record<string, string> = {};
      for (const c of chunks(r.from, r.to, 30)) {
        const res = await safeMetrics(db, `${igId}/insights`, METRICS, { period: "day", metric_type: "total_value", since: unix(c.since), until: unix(c.until, true) });
        for (const [m, v] of Object.entries(res.ok)) totals[m] = (totals[m] ?? 0) + (sumValues(v) ?? 0);
        Object.assign(unavailable, res.unavailable);
      }
      const media = await graphAll(db, `${igId}/media`, { fields: "id,caption,media_type,media_product_type,timestamp,permalink,like_count,comments_count", limit: 50 }, { maxPages: 4 });
      const inRange = media.filter((m) => { const d = israelDay(m.timestamp); return d >= r.from && d <= r.to; }).slice(0, clamp(args.media_limit, 20, 50));
      const items = [];
      for (const m of inRange) {
        const res = await safeMetrics(db, `${m.id}/insights`, ["reach", "saved", "shares", "views"], {});
        const v = (k: string) => res.ok[k]?.values?.[0]?.value ?? res.ok[k]?.total_value?.value ?? null;
        items.push({
          date: m.timestamp, type: m.media_product_type === "REELS" ? "reel" : (m.media_type || "").toLowerCase(),
          caption: (m.caption || "").slice(0, 200), link: m.permalink,
          likes: m.like_count ?? null, comments: m.comments_count ?? null,
          reach: v("reach"), saves: v("saved"), shares: v("shares"), views: v("views"),
        });
      }
      return {
        account: { id: igId, username: acct.username || igUsername, followers: acct.followers_count ?? null, following: acct.follows_count ?? null, posts: acct.media_count ?? null },
        from: r.from, to: r.to,
        reach: totals.reach ?? null, profile_views: totals.profile_views ?? null, accounts_engaged: totals.accounts_engaged ?? null,
        total_interactions: totals.total_interactions ?? null, views: totals.views ?? null,
        unavailable_metrics: Object.keys(unavailable).length ? unavailable : undefined,
        media: items,
      };
    },
  },
];

export { MetaError };
