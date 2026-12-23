-- Keep the first eligible featured app in the storefront's release order.
UPDATE apps SET featured=0
WHERE featured=1 AND id IS NOT (
  SELECT a.id FROM apps a JOIN releases r ON r.app_id=a.id
  WHERE a.featured=1 AND a.published=1 AND a.banner IS NOT NULL AND a.banner<>''
  ORDER BY r.id DESC LIMIT 1
);

CREATE UNIQUE INDEX one_featured ON apps(featured) WHERE featured=1;
