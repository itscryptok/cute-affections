import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
const db = new PrismaClient();
const hash = await bcrypt.hash(process.env.SEED_DEMO_PASSWORD || 'change-me-demo', 10);
const adminHash = await bcrypt.hash(process.env.SEED_ADMIN_PASSWORD || 'change-me-admin', 10);
async function user(data){ return db.user.upsert({where:{email:data.email},update:{},create:data}); }
const admin = await user({email:'admin@cuteaffections.local',passwordHash:adminHash,handle:'admin',displayName:'Cute Affections Admin',role:'ADMIN',isAdult:true,emailVerifiedAt:new Date(),bio:'Platform admin. We monitor messages for safety.'});
const cafData=[
 ['maya_warm','Maya','Warm chat buddy with genuinely kind words. I remember the small details and cheer your small wins.',3000,'America/Chicago','English','warm,encouraging,gentle','Open'],
 ['june_sunny','June','Sunny check-ins and jokes, honest encouragement, zero judgement. Spontaneous chats. Platonic companions.',null,'America/New_York','English,Spanish','funny,sunny,upbeat','Open'],
 ['ruth_calm','Ruth','Calm evening reflections and steady friendship for busy people and parents.',null,'America/Los_Angeles','English','calm,reflective,steady','Limited'],
 ['tola_kind','Tola','Kind words that soothe and comfort. Career, family, faith and everyday life — diary it here.',null,'America/Chicago','English,Yoruba','kind,faith-friendly,encouraging','Open'],
 ['grace_notes','Grace','Weekly reflections, gratitude prompts, and surprise check-ins to brighten ordinary days.',null,'Europe/London','English,French','gentle,gratitude,poetic','Open'],
 ['sam_steady','Sam','Steady platonic friendship for men and women who miss being asked: how are you, really?',null,'America/Denver','English','steady,practical,encouraging','Waitlist'],
 ['priya_morning','Priya','Morning chai and gentle conversation about work, family and the small joys in between.',null,'Asia/Kolkata','English,Hindi','gentle,thoughtful,morning','Open'],
 ['noah_listens','Noah','A good listener for long days. Thoughtful life stories, light humour, no pressure.',null,'America/Toronto','English,French','listener,thoughtful,humour','Open'],
 ['elena_sol','Elena','Warm, sunny companionship and kind words to brighten an ordinary afternoon.',null,'Europe/Madrid','Spanish,English','warm,sunny,kind','Open'],
 ['david_kind','David','Encouragement and genuinely kind words — career talk, family talk, and a joke when you need one.',null,'Africa/Lagos','English','encouraging,steady,funny','Open'],
];
// Dec 20 2026: these 10 are placeholder Sample CAFs — honestly labeled,
// excluded from matching/online/subscribe/tip, protected from demo/QA
// cleanup, auto-hidden at 50 total accounts (src/lib/placeholder.js).
const cafs=[];
for(const [handle,displayName,bio,priceCents,timezone,languages,styleTags,availability] of cafData){
  cafs.push(await db.user.upsert({where:{email:`${handle}@demo.local`},update:{placeholder:true,priceCents:null,availableForRandom:false},create:{email:`${handle}@demo.local`,passwordHash:hash,handle,displayName,bio,priceCents:null,timezone,languages,styleTags,availability,
    role:'CAF',isAdult:true,placeholder:true,emailVerifiedAt:new Date()}}));
}
const clients=[];
for(const [handle,displayName] of [['kind_heart','Kind Heart'],['quiet_evenings','Quiet Evenings'],['hopeful_dad','Hopeful Dad']]){
  clients.push(await user({email:`${handle}@demo.local`,passwordHash:hash,handle,displayName,role:'CLIENT',isAdult:true,emailVerifiedAt:new Date(),
    bio:'Here for kind, platonic conversation and everyday life elsewhere around the world.'}));
}
const posts=[
 [cafs[0],'Good morning. Someone out there is proud of how hard you are trying at home. Small steady steps count.'],
 [cafs[1],'Surprise check-in: drink water, stretch, send someone close to you one kind message today. That is the whole assignment.'],
 [cafs[3],'You have one life to live — live it to the fullest, kindly and noticed.'],
 [clients[0],'Joined because affection went quiet at home, not because I want to leave. Grateful this exists.'],
 [cafs[2],'Evening reflection: name one kind thing someone did for you this week that you can thank them for.'],
 [cafs[4],'Gratitude prompt: one ordinary moment today that made you smile. Diary it, I will remember it with you.'],
];
for(const [author,body] of posts){
  const ex=await db.post.findFirst({where:{authorId:author.id,body}});
  if(!ex) await db.post.create({data:{authorId:author.id,body}});
}
for(const c of clients) for(const caf of cafs.slice(0,3))
  await db.follow.upsert({where:{followerId_followingId:{followerId:c.id,followingId:caf.id}},create:{followerId:c.id,followingId:caf.id},update:{}});
const sub=await db.subscription.upsert({where:{clientId_cafId:{clientId:clients[0].id,cafId:cafs[0].id}},
  create:{clientId:clients[0].id,cafId:cafs[0].id,status:'ACTIVE',priceCents:cafs[0].priceCents || 3000,
    platformCutCents:Math.round((cafs[0].priceCents || 3000)*0.3),whopSubscriptionId:'mock_seed_sub'},update:{status:'ACTIVE'}});
const seedMsgs=[[clients[0],cafs[0],'Diary day one: work was long, home was quiet. I just wanted someone to ask how I am.'],
 [cafs[0],clients[0],'I am asking now: how are you, really? I remembered — quiet evenings are the hard part. One small steady step tonight.']];
for(const [s,r,body] of seedMsgs){ const ex=await db.message.findFirst({where:{senderId:s.id,receiverId:r.id,body}});
  if(!ex) await db.message.create({data:{senderId:s.id,receiverId:r.id,body}}); }
console.log('Seeded admin,',cafs.length,'CAFs,',clients.length,'CAFs (clients), posts, 1 active subscription');
await db.$disconnect();
