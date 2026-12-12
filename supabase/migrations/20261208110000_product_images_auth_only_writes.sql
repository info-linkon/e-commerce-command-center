-- product-images: only signed-in CRM users may upload or overwrite files.
--
-- The bucket had two policies open to the `public` role (anon included):
-- "Anyone can upload to product-images" (INSERT) and "Anyone can update
-- product-images" (UPDATE). With the anon key that ships in the site bundle,
-- anyone could upload files or overwrite existing product images.
--
-- Every writer is either a CRM page (signed in → covered by the existing
-- "Authenticated users can upload/update product images" policies) or an edge
-- function using the service role (bypasses RLS). Public read stays as is.

drop policy if exists "Anyone can upload to product-images" on storage.objects;
drop policy if exists "Anyone can update product-images" on storage.objects;
