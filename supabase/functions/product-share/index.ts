import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const url = new URL(req.url);
    // Path: /product-share/<product> or /product-share/category/<category>
    // (number or slug). ?lang=he for links under /he/.
    const segments = url.pathname.split("/").filter(Boolean);
    const productKey = decodeURIComponent(segments[segments.length - 1] || "");
    const isCategory = segments[segments.length - 2] === "category";
    const isHe = url.searchParams.get("lang") === "he";
    const langPrefix = isHe ? "/he" : "";

    if (!productKey) {
      return new Response("Missing product key", { status: 400 });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    if (isCategory) {
      return await categoryPage(supabase, productKey, isHe, langPrefix);
    }

    const isNumeric = /^\d+$/.test(productKey);
    let query = supabase
      .from("products")
      .select("name, name_ar, image_url, short_description, short_description_ar, sale_price, compare_at_price, product_number, slug")
      .eq("is_published", true);

    query = isNumeric
      ? query.eq("product_number", parseInt(productKey, 10))
      : query.ilike("slug", productKey);

    const { data: product, error } = await query.maybeSingle();

    if (error || !product) {
      // Redirect to homepage if product not found
      return Response.redirect("https://elwejha.co.il", 302);
    }

    const siteUrl = "https://elwejha.co.il";
    // Same auto-swap rule as the storefront: the lower of sale/compare is
    // the price the customer actually pays.
    const salePrice = Number((product as any).sale_price) || 0;
    const comparePrice = Number((product as any).compare_at_price) || 0;
    const effectivePrice =
      comparePrice > 0 && (salePrice <= 0 || comparePrice < salePrice) ? comparePrice : salePrice;
    const productUrl = `${siteUrl}${langPrefix}/product/${(product as any).slug || product.product_number}`;
    const title = product.name_ar
      ? `${product.name_ar} | ${product.name}`
      : product.name;
    const rawDesc = product.short_description_ar || product.short_description || "";
    const cleanDesc = stripHtml(rawDesc);
    const description = (cleanDesc.length > 200 ? cleanDesc.slice(0, 197) + "…" : cleanDesc) || `${title} - ₪${effectivePrice}`;
    const imageUrl = product.image_url || `${siteUrl}/og-image.png`;

    const html = `<!DOCTYPE html>
<html lang="${isHe ? "he" : "ar"}" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} | ELWEJHA</title>
  <meta name="description" content="${escapeHtml(description)}" />

  <!-- Open Graph -->
  <meta property="og:type" content="product" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:image" content="${escapeHtml(imageUrl)}" />
  <meta property="og:url" content="${escapeHtml(productUrl)}" />
  <meta property="og:site_name" content="ELWEJHA - الوجهة" />
  <meta property="product:price:amount" content="${effectivePrice}" />
  <meta property="product:price:currency" content="ILS" />

  <!-- Twitter -->
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  <meta name="twitter:image" content="${escapeHtml(imageUrl)}" />

  <!-- Redirect real users to the SPA product page -->
  <meta http-equiv="refresh" content="0;url=${escapeHtml(productUrl)}" />
  <link rel="canonical" href="${escapeHtml(productUrl)}" />
</head>
<body>
  <p>Redirecting to <a href="${escapeHtml(productUrl)}">${escapeHtml(title)}</a>...</p>
  <script>window.location.replace("${productUrl}");</script>
</body>
</html>`;

    return new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
        ...corsHeaders,
      },
    });
  } catch (err) {
    console.error("product-share error:", err);
    return Response.redirect("https://elwejha.co.il", 302);
  }
});

const SITE_URL = "https://elwejha.co.il";

/** OG page for a category link: its name, image and description. */
async function categoryPage(supabase: any, key: string, isHe: boolean, langPrefix: string): Promise<Response> {
  let q = supabase
    .from("categories")
    .select("name, name_he, slug, category_number, image_url, meta_title, meta_title_he, meta_description, meta_description_he");
  q = /^\d+$/.test(key) ? q.eq("category_number", parseInt(key, 10)) : q.ilike("slug", key);
  const { data: c, error } = await q.maybeSingle();
  if (error || !c) return Response.redirect(SITE_URL, 302);

  // categories.name holds the Arabic name, name_he the Hebrew one.
  const brand = isHe ? "אלוג'הא" : "الوجهة";
  const name = String((isHe ? c.name_he || c.name : c.name || c.name_he) || "").trim();
  const metaTitle = String((isHe ? c.meta_title_he || c.meta_title : c.meta_title || c.meta_title_he) || "").trim();
  const title = metaTitle || `${name} | ${brand}`;
  const rawDesc = String((isHe ? c.meta_description_he || c.meta_description : c.meta_description || c.meta_description_he) || "");
  const cleanDesc = stripHtml(rawDesc);
  const description =
    (cleanDesc.length > 200 ? cleanDesc.slice(0, 197) + "…" : cleanDesc) ||
    (isHe ? `${name} — קנו אונליין ב${brand}` : `${name} — تسوّق أونلاين من ${brand}`);
  const pageUrl = `${SITE_URL}${langPrefix}/category/${c.slug || c.category_number}`;
  const imageUrl = c.image_url || `${SITE_URL}/og-image.png`;

  const html = `<!DOCTYPE html>
<html lang="${isHe ? "he" : "ar"}" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />

  <!-- Open Graph -->
  <meta property="og:type" content="website" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:image" content="${escapeHtml(imageUrl)}" />
  <meta property="og:url" content="${escapeHtml(pageUrl)}" />
  <meta property="og:site_name" content="ELWEJHA - الوجهة" />

  <!-- Twitter -->
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  <meta name="twitter:image" content="${escapeHtml(imageUrl)}" />

  <!-- Redirect real users to the SPA category page -->
  <meta http-equiv="refresh" content="0;url=${escapeHtml(pageUrl)}" />
  <link rel="canonical" href="${escapeHtml(pageUrl)}" />
</head>
<body>
  <p>Redirecting to <a href="${escapeHtml(pageUrl)}">${escapeHtml(title)}</a>...</p>
  <script>window.location.replace(${JSON.stringify(pageUrl)});</script>
</body>
</html>`;

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      ...corsHeaders,
    },
  });
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
