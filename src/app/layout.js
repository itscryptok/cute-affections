import './globals.css';
import { currentUser } from '@/lib/auth';
import { Badge, Logout } from '@/components/ui';
import { AvailabilityToggle } from '@/components/random-ui';
const site = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';
export const metadata = {
  metadataBase: new URL(site),
  title: { default:'Cute Affections — Providing platonic companionship across the globe', template:'%s | Cute Affections' },
  description:'Cuteyea (Cute Affections) lets you connect with emotional support friends without the pressure of cheating on your partner or the stress of its outcome.',
  alternates:{ canonical:'/' },
  icons:{ icon:'/cover.jpg', apple:'/cover.jpg' },
  openGraph:{ title:'Cute Affections — Connect without cheating', description:'Cuteyea (Cute Affections) lets you connect with emotional support friends without the pressure of cheating on your partner or the stress of its outcome.', images:['/cover.jpg'], type:'website' },
  twitter:{ card:'summary_large_image', title:'Cute Affections — Connect without cheating', description:'Cuteyea (Cute Affections) lets you connect with emotional support friends without the pressure of cheating on your partner or the stress of its outcome.', images:['/cover.jpg'] },
};
export default async function RootLayout({children}){
  const u = await currentUser().catch(()=>null);
  const jsonLd = {'@context':'https://schema.org','@type':'WebSite',name:'Cute Affections',url:site,
    description:'Cuteyea (Cute Affections) lets you connect with emotional support friends without the pressure of cheating on your partner or the stress of its outcome.'};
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
    <footer>Connect without cheating. You have only one life to live, and you deserve to live it happily.<br/>
      <a href="/rules">Rules</a> · <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/refund">Refunds</a><br/>
      Platonic friendship only — not dating, romance, or therapy. In crisis call/text 988 (US) or emergency services.</footer>
  </body></html>;
}
