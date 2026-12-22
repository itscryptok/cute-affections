import { db } from './db.js';
let ready=null;
export function ensureFavoriteTable(){
 if(!ready){ready=(async()=>{
  await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "Favorite" ("id" TEXT NOT NULL,"userId" TEXT NOT NULL,"cafId" TEXT NOT NULL,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,CONSTRAINT "Favorite_pkey" PRIMARY KEY ("id"))`);
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "Favorite_userId_cafId_key" ON "Favorite" ("userId","cafId")`);
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Favorite_userId_createdAt_idx" ON "Favorite" ("userId","createdAt")`);
 })().catch(e=>{ready=null;throw e;});}
 return ready;
}
export async function favoriteCafIds(userId){
 if(!userId) return new Set();
 await ensureFavoriteTable().catch(()=>{});
 const rows=await db.favorite.findMany({where:{userId},select:{cafId:true}}).catch(()=>[]);
 return new Set(rows.map(r=>r.cafId));
}
