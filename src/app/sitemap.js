export default function sitemap(){ const site=process.env.NEXT_PUBLIC_SITE_URL||'http://localhost:3000';
  return ['','/feed','/cafs','/rules','/terms','/privacy','/refund','/signup'].map(p=>({url:`${site}${p}`,lastModified:new Date()})); }
