import './globals.css';
import { currentUser } from '@/lib/auth';
import { Badge, Logout } from '@/components/ui';
import { AvailabilityToggle } from '@/components/random-ui';
// SEO mirror: the public site is the static frontend on the canonical
// domain https://cuteyea.com (Dec 21 2026); these Next pages on the API
// origin carry the same canonical / OG / JSON-LD pointing there. A stale
// NEXT_PUBLIC_SITE_URL on the old onrender static origin is normalized.
// Hash routes in the static app are unindexable, so the landing page is
// the one indexable URL.
const envSite = (process.env.NEXT_PUBLIC_SITE_URL || '').replace(/\/+$/, '');
const site = /^https:\/\//.test(envSite) && !/^https:\/\/cute-affections(-web)?\.onrender\.com$/.test(envSite)
  ? envSite : 'https://cuteyea.com';
const DESCRIPTION = 'Chat with one. Chat with all. Cuteyea connects you with people elsewhere around the world for spontaneous chats intended for platonic companionship — sharing humor, laughs, thoughtful life events and everyday experiences, without the expectation of a date or romantic involvement. It is not dating, therapy, or counselling.';
export const metadata = {
  metadataBase: new URL(site),
  title: { default:'cuteyea — Spontaneous chats — Platonic companions', template:'%s | cuteyea' },
  description:'Spontaneous chats — Platonic companions: ' + DESCRIPTION,
  alternates:{ canonical:'/' },
  icons:{ icon:'/icon-192.png', apple:'/icon-192.png' },
  openGraph:{ title:'cuteyea — Spontaneous chats — Platonic companions', description:DESCRIPTION, url:'/', siteName:'cuteyea', locale:'en_US', images:[{url:'/logo-full.jpg', width:800, height:800, alt:'cuteyea logo'}], type:'website' },
  twitter:{ card:'summary_large_image', title:'cuteyea — Spontaneous chats — Platonic companions', description:DESCRIPTION, images:['/logo-full.jpg'] },
};
export default async function RootLayout({children}){
  const u = await currentUser().catch(()=>null);
  const jsonLd = {'@context':'https://schema.org','@graph':[
    {'@type':'Organization','@id':site+'/#organization',name:'cuteyea',alternateName:'Cute Affections',url:site+'/',logo:site+'/icon-512.png',description:DESCRIPTION},
    {'@type':'WebSite','@id':site+'/#website',name:'cuteyea',alternateName:'Cute Affections',url:site+'/',description:DESCRIPTION,publisher:{'@id':site+'/#organization'}},
    {'@type':'WebPage','@id':site+'/#webpage',url:site+'/',name:'cuteyea — Spontaneous chats — Platonic companions',headline:'Spontaneous chats — Platonic companions',description:DESCRIPTION,isPartOf:{'@id':site+'/#website'},about:{'@id':site+'/#organization'},primaryImageOfPage:site+'/logo-full.jpg'},
  ]};
  return <html lang="en"><body>
    <script type="application/ld+json" dangerouslySetInnerHTML={{__html:JSON.stringify(jsonLd)}}/>
    <header><nav className="nav">
      <a className="logo" href="/">♥ Cute Affections</a>
      <a href="/chat">Random chat</a><a href="/feed">Feed</a><a href="/cafs">CAF</a><a href="/rules">Rules</a>
      <span className="spacer"/>
      {u ? <><AvailabilityToggle/><a href="/subscriptions">Subscriptions</a><a href="/messages">Messages</a>{u.role==='ADMIN' && <a href="/admin">Admin</a>}
        <a href={`/u/${u.handle}`}>@{u.handle}</a><Badge role={u.role}/><Logout/></>
        : <><a href="/login">Log in</a><a className="button" href="/signup">Sign up</a></>}
    </nav></header>
    <main>{children}</main>
    <footer>Spontaneous chats. Platonic companions. You have one life to live — live it to the fullest through friendly, platonic conversation with other people across the globe.<br/>
      <a href="/rules">Rules</a> · <a href="/terms">Terms of Service</a> · <a href="/privacy">Privacy</a> · <a href="/refund">Refunds</a><br/>
      Platonic friendship only — not dating, romance, or therapy. In crisis call/text 988 (US) or emergency services.</footer>
  </body></html>;
}
