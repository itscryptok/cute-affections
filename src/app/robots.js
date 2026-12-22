// Batch 7: mirror of static/robots.txt for the API-origin Next pages.
// Private surfaces stay disallowed; the sitemap advertised is the public
// static site's. Hash routes are never crawler URLs (fragments stripped).
export default function robots() {
  const envSite = (process.env.NEXT_PUBLIC_SITE_URL || '').replace(/\/+$/, '');
const site = /^https:\/\//.test(envSite) && !/^https:\/\/cute-affections(-web)?\.onrender\.com$/.test(envSite)
  ? envSite : 'https://cuteyea.com';
  return {
    rules: { userAgent: '*', allow: '/', disallow: ['/admin', '/messages', '/api/'] },
    sitemap: `${site}/sitemap.xml`,
  };
}
