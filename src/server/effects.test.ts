import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {PipelineStore} from './pipelineStore';
import {GAME_THEMES} from '../shared/themes';
test('Six supported games, preserved selections, local variation and verified ZIP',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'flow-test-'));
 try{
 const store=new PipelineStore(dir);
 assert.deepEqual(GAME_THEMES.map(x=>x.code).sort(),['cyberpunk','ds2','eldenring','gta6','rdr2','witcher3']);
 await assert.rejects(store.completeEffects('paper','ESSENTIAL'));
 const game='rdr2';
 assert.equal((await store.completeEffects(game,'ESSENTIAL')).generated,10);
 const before=store.getState().themes[game].finals.find(f=>f.eventId==='pause')!;
 assert.equal((await store.completeEffects(game,'ESSENTIAL')).generated,0);
 await store.toggleFinalSlotLock(game,'pause',1,true);
 await assert.rejects(store.rerollEventSlot(game,'pause',1));
 await store.toggleFinalSlotLock(game,'pause',1,false);
 const after=await store.rerollEventSlot(game,'pause',1);
 assert.notEqual(after.asset.sha256,before.sha256);
 const zip=await store.exportZip(game,'ESSENTIAL');
 assert.equal(zip.verification.valid,true);
 assert.equal(zip.verification.sha256VerifiedCount,10);
 assert.deepEqual(zip.manifest.missingEventIdsByTheme[game],[]);
 }finally{await fs.rm(dir,{recursive:true,force:true})}
});
