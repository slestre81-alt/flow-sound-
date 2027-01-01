import {PipelineStore} from './src/server/pipelineStore';
import {GAME_THEMES} from './src/shared/themes';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'flow-fx-'));
try {
 const store=new PipelineStore(dir);
 for(const t of GAME_THEMES){
  console.log(t.code,await store.completeEffects(t.code,'COMPLETE'));
 }
 await fs.mkdir('packs',{recursive:true});
 for(const theme of GAME_THEMES){
   const result=await store.exportZip(theme.code,'COMPLETE');
   if(!result.verification.valid||result.verification.sha256VerifiedCount!==48)throw Error(result.verification.issues.join('; '));
   await fs.writeFile('packs/'+theme.code+'.zip',result.buffer);
 }
} finally {await fs.rm(dir,{recursive:true,force:true})}
