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

test('Witcher pilot keeps a multi-hit clip intact, never fills missing targets',async()=>{
 const {writePcm16Wav,masterSegmentToWav}=await import('./audioDsp');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'flow-pilot-'));
 try{
   const store=new PipelineStore(dir);
   await assert.rejects(store.completeEffects('witcher3','COMPLETE'),/sentez/);
   const sr=48000;
   const buf=Float32Array.from({length:sr*2.2},(_,i)=>{
      const t=i/sr;
      return .16*Math.sin(t*8000)*Math.sin(7*t)**4*(1-t/2.2);
   });
   const source=path.join(dir,'test.wav');
   await writePcm16Wav(source,buf,sr,1);
   const output=await masterSegmentToWav(source,path.join(dir,'master.wav'),{
     eventId:'start',category:'start',preserveChannels:1,proposedStartSec:0,
     proposedEndSec:2.2,preserveWholeClip:true
   });
   assert.equal(output.snappedStartSec,0);
   assert.equal(output.verification.measuredDurationSec,2.2);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('Reviewed alternative can move and replace in one action. A failed save restores both masters',async()=>{
 const {slotToken}=await import('../shared/witcherPilot');
 const {writePcm16Wav}=await import('./audioDsp');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'flow-move-'));
 try{
   const store=new PipelineStore(dir);
   const game='witcher3';
   const files=await Promise.all(['pause_menu_enter','sign_wheel_release'].map(async(name,i)=>{
     const originalname=name+'.wav';
     const file=path.join(dir,originalname);
     const samples=Float32Array.from({length:31200},(_,j)=>.12*Math.sin(j*(.2+i*.05))*Math.sin(Math.PI*j/31200));
     await writePcm16Wav(file,samples,48000,1);
     return {originalname,buffer:await fs.readFile(file),mimetype:'audio/wav'};
   }));
   const {ingested}=await store.ingestUploadedFiles(game,files,{originType:'original_game',licenseInfo:'local test',categoryHint:'auto'});
   assert.equal(ingested.length,2);
   const put=async(i:number,id:'pause'|'resume',replace='',moveFrom='')=>
     (await store.assignCandidateSliceToEvent(game,ingested[i].id,{
       eventId:id,variantIndex:1,pilotKey:'witcher3_'+id+'_01',skipReels:true,
       consent:{distinct:true,manual:true,replace,moveFrom}
     })).asset;
   const src=await put(0,'pause');
   const dest=await put(1,'resume');
   const masters=[src,dest].map(f=>store.getMasteredFilePath(game,f.outputFilename));
   const read=()=>Promise.all(masters.map(f=>fs.readFile(f)));
   const before=await read();
   await assert.rejects(put(0,'resume',slotToken(dest),'stale'));
   const move=()=>put(0,'resume',slotToken(dest),slotToken(src));
   const persist=store['persist'];
   store['persist']=async()=>{throw new Error('test write failed')};
   try {await assert.rejects(move(),/test write failed/);}
   finally {store['persist']=persist;}
   assert.deepEqual(await read(),before);
   assert.equal(store.getState().themes.witcher3.finals.length,2);
   const moved=await move();
   assert.equal(moved.candidateId,src.candidateId);
   await assert.rejects(fs.access(masters[0]));
   const reopened=new PipelineStore(dir);
   await reopened.init();
   const ws=reopened.getState().themes.witcher3;
   assert.equal(ws.finals.length,1);
   assert.equal(ws.finals[0].pilotReview?.key,'witcher3_resume_01');
   assert.equal(ws.candidates.length,2);
   assert.equal((await reopened.exportZip(game,'COMPLETE',true)).verification.sha256VerifiedCount,1);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
