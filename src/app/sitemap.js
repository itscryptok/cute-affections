// Batch 7: mirror of static/sitemap.xml. Only the landing page is
// indexable — the static app is hash-routed (#/cafs, #/feed, ...) and
// crawlers strip fragments, so hash routes cannot be sitemap entries.
// The canonical public origin is NEXT_PUBLIC_SITE_URL (the static site);
// when a real domain is connected, update it there + static files.
export default function sitemap() {
  const site = (process.env.NEXT_PUBLIC_SITE_URL || 'https://cute-affections.onrender.com').replace(/\/+$/, '');
  return [{ url: `${site}/`, changeFrequency: 'weekly', priority: 1 }];
}
