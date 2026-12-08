import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { FileImage, RefreshCw, CheckCircle2, AlertCircle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { imageBaseName } from "@/lib/image-names";

const BUCKET = "product-images";
const MARKER = `/object/public/${BUCKET}/`;

/** Storage path inside the bucket, or null for external / non-bucket URLs. */
function bucketPath(url?: string | null): string | null {
  if (!url) return null;
  const i = url.indexOf(MARKER);
  if (i < 0) return null;
  return decodeURIComponent(url.slice(i + MARKER.length).split("?")[0]);
}

/** Already renamed by this tool / uploaded with a descriptive name. */
const isNamed = (path: string) => path.startsWith("products/");

function ext(path: string) {
  const e = (path.split(".").pop() || "").toLowerCase();
  return /^[a-z0-9]{2,5}$/.test(e) ? e : "jpg";
}

type Job = {
  kind: "product" | "variation" | "bundle_variation";
  id: string;
  label: string;
  base: string;
  /** product: main + gallery; variations: single image */
  main: string | null;
  gallery: { src: string }[];
};

/**
 * One-time rename of existing product images to descriptive names
 * ("products/<slug>-<n>-<id>.webp"). Files are COPIED inside storage (the old
 * files stay, so old links keep working) and the product / variation rows are
 * updated to the new URLs.
 */
export default function ImageRenamer() {
  const [scanning, setScanning] = useState(false);
  const [running, setRunning] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [imageCount, setImageCount] = useState(0);
  const [done, setDone] = useState(0);
  const [errors, setErrors] = useState<string[]>([]);
  const [finished, setFinished] = useState(false);

  const needs = (url?: string | null) => {
    const p = bucketPath(url);
    return !!p && !isNamed(p);
  };

  const scan = async () => {
    setScanning(true);
    setFinished(false);
    setErrors([]);
    try {
      const [{ data: products, error: pe }, { data: vars, error: ve }, { data: bvars, error: be }] = await Promise.all([
        supabase.from("products").select("id, name, name_ar, slug, image_url, gallery_images"),
        supabase.from("product_variations").select("id, name, image_url, products(name, slug)").not("image_url", "is", null),
        supabase.from("bundle_variations").select("id, name, image_url, bundles(products(name, slug))").not("image_url", "is", null),
      ]);
      if (pe || ve || be) throw pe || ve || be;

      const found: Job[] = [];
      let count = 0;
      for (const p of products || []) {
        const gallery = (Array.isArray(p.gallery_images) ? p.gallery_images : []) as { src: string }[];
        const n = (needs(p.image_url) ? 1 : 0) + gallery.filter((g) => needs(g?.src)).length;
        if (!n) continue;
        count += n;
        found.push({ kind: "product", id: p.id, label: p.name || p.name_ar || p.id, base: imageBaseName(p.slug, p.name), main: p.image_url, gallery });
      }
      for (const v of (vars || []) as any[]) {
        if (!needs(v.image_url)) continue;
        count++;
        found.push({ kind: "variation", id: v.id, label: `${v.products?.name || ""} — ${v.name}`, base: `${imageBaseName(v.products?.slug, v.products?.name)}-${imageBaseName(null, v.name)}`, main: v.image_url, gallery: [] });
      }
      for (const v of (bvars || []) as any[]) {
        if (!needs(v.image_url)) continue;
        count++;
        const prod = v.bundles?.products;
        found.push({ kind: "bundle_variation", id: v.id, label: `${prod?.name || ""} — ${v.name}`, base: `${imageBaseName(prod?.slug, prod?.name)}-${imageBaseName(null, v.name)}`, main: v.image_url, gallery: [] });
      }
      setJobs(found);
      setImageCount(count);
      if (!count) toast.success("כל התמונות כבר עם שמות לפי המוצר 🎉");
      else toast.info(`נמצאו ${count} תמונות ב-${found.length} מוצרים/וריאציות`);
    } catch (err: any) {
      toast.error(`שגיאה בסריקה: ${err?.message || ""}`);
    }
    setScanning(false);
  };

  const run = async () => {
    setRunning(true);
    setDone(0);
    const errs: string[] = [];
    const copied = new Map<string, string>(); // old path → new public URL (same file used twice)
    let progress = 0;

    const rename = async (url: string | null | undefined, base: string, index: number): Promise<string | null | undefined> => {
      const from = bucketPath(url);
      if (!from || isNamed(from)) return url;
      if (copied.has(from)) return copied.get(from);
      const to = `products/${base.slice(0, 70)}${index ? `-${index}` : ""}-${crypto.randomUUID().slice(0, 4)}.${ext(from)}`;
      const { error } = await supabase.storage.from(BUCKET).copy(from, to);
      if (error) throw new Error(`${from}: ${error.message}`);
      const newUrl = supabase.storage.from(BUCKET).getPublicUrl(to).data.publicUrl;
      copied.set(from, newUrl);
      progress++;
      setDone(progress);
      return newUrl;
    };

    for (const job of jobs) {
      try {
        if (job.kind === "product") {
          const main = await rename(job.main, job.base, 1);
          const gallery = [];
          for (const [i, g] of job.gallery.entries()) gallery.push({ ...g, src: (await rename(g?.src, job.base, i + 2)) || g?.src });
          const { error } = await supabase.from("products").update({ image_url: main ?? null, gallery_images: gallery }).eq("id", job.id);
          if (error) throw error;
        } else {
          const url = await rename(job.main, job.base, 0);
          const table = job.kind === "variation" ? "product_variations" : "bundle_variations";
          const { error } = await supabase.from(table).update({ image_url: url ?? null }).eq("id", job.id);
          if (error) throw error;
        }
      } catch (err: any) {
        errs.push(`${job.label}: ${err?.message || "שגיאה"}`);
      }
    }

    setErrors(errs);
    setRunning(false);
    setFinished(true);
    if (!errs.length) toast.success(`שמות ${progress} תמונות עודכנו לפי שם המוצר 🎉`);
    else toast.warning(`עודכנו ${progress} תמונות, ${errs.length} שגיאות`);
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <FileImage className="h-5 w-5 text-primary" />
          שמות תמונות לפי שם המוצר (SEO)
        </CardTitle>
        <CardDescription>
          תמונות חדשות נשמרות אוטומטית בשם המוצר. הכלי הזה מעדכן את התמונות הקיימות: מעתיק כל תמונה לשם כמו
          <span dir="ltr" className="font-mono mx-1">bamboo-fiber-folding-table-1.webp</span>
          ומעדכן את המוצר. הקבצים הישנים נשארים, כך שקישורים ישנים ממשיכים לעבוד.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-3 flex-wrap">
          <Button onClick={scan} disabled={scanning || running} variant="outline" size="sm">
            {scanning ? <Loader2 className="h-4 w-4 animate-spin ml-1" /> : <RefreshCw className="h-4 w-4 ml-1" />}
            {scanning ? "סורק..." : "סרוק תמונות"}
          </Button>
          {imageCount > 0 && !finished && <Badge variant="secondary">{imageCount} תמונות לשינוי שם</Badge>}
          {finished && !errors.length && (
            <Badge className="bg-green-500/10 text-green-600 border-green-500/20">
              <CheckCircle2 className="h-3 w-3 ml-1" /> הושלם
            </Badge>
          )}
        </div>

        {imageCount > 0 && !finished && (
          <Button onClick={run} disabled={running} size="sm">
            {running ? <Loader2 className="h-4 w-4 animate-spin ml-1" /> : <FileImage className="h-4 w-4 ml-1" />}
            {running ? `מעדכן... ${done}/${imageCount}` : `עדכן שמות ל-${imageCount} תמונות`}
          </Button>
        )}

        {(running || finished) && imageCount > 0 && (
          <div className="space-y-1">
            <Progress value={Math.round((done / imageCount) * 100)} />
            <p className="text-xs text-muted-foreground">{done} / {imageCount}</p>
          </div>
        )}

        {errors.length > 0 && (
          <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 space-y-1 max-h-48 overflow-auto">
            <p className="text-sm font-medium text-destructive flex items-center gap-1"><AlertCircle className="h-4 w-4" /> שגיאות ({errors.length})</p>
            {errors.map((e, i) => <p key={i} className="text-xs text-muted-foreground">{e}</p>)}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
