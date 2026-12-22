// Batch 7: mirror of static/sitemap.xml. Only the landing page is
// indexable — the static app is hash-routed (#/cafs, #/feed, ...) and
// crawlers strip fragments, so hash routes cannot be sitemap entries.
// Canonical public origin: https://cuteyea.com (Dec 21 2026).
export default function sitemap() {
  const envSite = (process.env.NEXT_PUBLIC_SITE_URL || '').replace(/\/+$/, '');
const site = /^https:\/\//.test(envSite) && !/^https:\/\/cute-affections(-web)?\.onrender\.com$/.test(envSite)
  ? envSite : 'https://cuteyea.com';
  return [{ url: `${site}/`, changeFrequency: 'weekly', priority: 1 }];
}
