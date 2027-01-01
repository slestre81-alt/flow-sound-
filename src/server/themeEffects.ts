import {processMasterPcm,verifyWavFile,writePcm16Wav} from './audioDsp';
import {computeEffectiveClassBalance} from '../shared/rules';
import {EVENT_IMPORTANCE_MASTERING} from '../shared/taxonomy';
import type {GameCode, SoundEventSpec, FinalSoundAsset} from '../shared/types';

// Modal impact + filtered friction + early room reflections. No sampled recordings.
const materials = {
  witcher3: {name:'Dövme çelik ve deri',body:331, modes:[1,2.73,4.63,7.18], air:.25,ring:4.7,room:.046,drift:-.035},
  rdr2: {name:'Ceviz ağacı ve mekanik mandal',body:226,modes:[1,1.59,3.23,5.46],air:.52,ring:10,room:.031,drift:-.19},
  cyberpunk:{name:'Optik röle ve veri taraması',body:472,modes:[1,1.98,3.06,4.85],air:.1,ring:6,room:.017,drift:.56},
  gta6:{name:'Telefon titreşimi ve cam dokunuşu',body:374,modes:[1,2.02,2.98,5.1],air:.13,ring:7,room:.026,drift:.27},
  eldenring:{name:'Bronz, taş ve geniş yankı',body:185,modes:[1,2.34,3.79,5.52,8.31],air:.17,ring:3.2,room:.087,drift:-.025},
  ds2:{name:'Su damlası ve tarayıcı darbesi',body:279,modes:[1,2.16,3.95,6.1],air:.34,ring:5,room:.064,drift:.84}
};
const rate=48000;
type Variant=1|2|3;
export async function renderEffect(game:GameCode,spec:SoundEventSpec,slot:Variant,path:string,offset?:number, variation=0):Promise<FinalSoundAsset>{
  if(game==='paper') throw Error('Geçersiz tema');
  const m=materials[game], event=spec.id, duration=spec.idealSec;
  const filename=game+'_'+event+'_'+String(slot).padStart(2,'0')+'.wav';
  let seed=17+variation;
  for(const c of filename)seed=(Math.imul(seed,31)+c.charCodeAt(0))>>>0;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const descending=/end$|pause|cancel|close|off$|exit|reset|error|delete|break_start/.test(event);
  const small=spec.importance==='micro';
  const wide=duration>=1.4;
  const body=m.body*(small?2.26:wide?.85:1.36)*(descending?.81:1.05)*(.92+random()*.16)*(1+.065*(slot-2));
  const count=Math.round(rate*duration), mono=new Float32Array(count);
  const taps=/error|alert|warning/.test(event)?[0,.31]:
    /toggle|check|select|save|tab/.test(event)?[0,.15]:
    wide?[0,.064+random()*.055,.24+random()*.09]:[0];
  const dir=descending?-1:1;
  const tilt=.7+random()*.48;
  for(const [tap,at] of taps.entries()){
    const begin=Math.floor(at*count);
    const strength=tap===0?1:event==='error'?.9:tap===1?.44:.23;
    let slow=0,fast=0;
    const phases=m.modes.map(()=>0);
    for(let i=begin;i<count;i++){
      const t=(i-begin)/rate, x=t/duration;
      const noise=random()*2-1;
      slow+=.065*(noise-slow);
      fast+=(game==='rdr2'?.33:.48)*(noise-fast);
      const gesture=game==='ds2'?Math.exp(-x*14):Math.exp(-x*8);
      const glide=1+dir*m.drift*(.5-gesture);
      const modulation=game==='cyberpunk'?1+.12*Math.sin(2*Math.PI*53*t)*gesture:1;
      let impact=0;
      for(let j=0;j<m.modes.length;j++){
        phases[j]+=2*Math.PI*body*m.modes[j]*glide*modulation/rate;
        impact+=Math.sin(phases[j])*Math.exp(-x*(m.ring+2*j))/(1+j*tilt);
      }
      const brush=(fast-slow)*Math.exp(-x*28)*2.4 + slow*(wide?1.9:.9)*Math.exp(-x*4);
      const surface=game==='gta6'?.21*Math.sin(2*Math.PI*117*t)*gesture:
        game==='rdr2'?.26*Math.sin(2*Math.PI*88*t)*Math.exp(-x*6):
        game==='witcher3'?.12*Math.sin(phases[1]*1.013)*Math.exp(-x*4):0;
      mono[i]+=strength*(impact+surface+brush*m.air)*Math.min(1,t/.002);
    }
  }
  const samples=new Float32Array(count*2);
  for(let channel=0;channel<2;channel++){
    const delay=Math.round(rate*Math.min(duration*.12,m.room)*(1+channel*.16));
    for(let i=0;i<count;i++){
      const rel=i/count;
      const fade=Math.min(1,(1-rel)*3.4)**2;
      const echo=i>delay?samples[(i-delay)*2+channel]:0;
      samples[i*2+channel]=(mono[i]+echo*(small?.1:game==='eldenring'?.47:.29))*fade;
    }
  }
  const category=event==='end'?'end':'start';
  const balance=computeEffectiveClassBalance(spec.importance,offset);
  const cls=EVENT_IMPORTANCE_MASTERING[spec.importance];
  const fadeInMs=small?1:3,fadeOutMs=Math.min(cls.maxFadeOutMs,Math.round(duration*160));
  const mastered=processMasterPcm(samples,rate,2,category,{eventClass:spec.importance,relativeGainDb:balance.embeddedGainDb,targetPerceptualLufs:cls.targetPerceptualLufs+balance.effectiveClassBalanceDb,fadeInMs,fadeOutMs});
  await writePcm16Wav(path,mastered,rate,2);
  const {report,waveformPeaks,sha256}=await verifyWavFile(path,{minDurationSec:spec.hardMinSec});
  if(!report.passed)throw Error(filename+' '+report.issues.join(', '));
  const id='FX-'+game+'-'+event+'-'+slot+(variation?'-v'+variation:'');
  return {id,fxVariation:variation,masteredAt:new Date().toISOString(),candidateId:id,gameCode:game,category,eventId:event,eventClass:spec.importance,slotIndex:slot,
    relativeGainDb:balance.embeddedGainDb,effectiveClassBalanceDb:balance.effectiveClassBalanceDb,requestedClassBalanceDb:balance.requestedClassBalanceDb,
    outputFilename:filename,relativeZipPath:game+'/'+filename,sha256,verification:report,waveformPeaks,
    sourceName:'Flow FX · Yerel sentez',sourceTitle:m.name+' · '+spec.labelTr,sourceAuthor:'Flow FX',sourceUrl:'urn:flow:fx:'+id,
    originType:'licensed_alternative',sourceClass:'E',licenseVerified:false,licenseInfo:'Özgün işlemsel efekt. Oyun kaydı veya OST içermez.',personalUseOnly:true,officialVerified:false,
    originalFile:filename,sourceFormat:'PCM',trimStartSec:0,trimEndSec:duration,appliedFadeInMs:fadeInMs,appliedFadeOutMs:fadeOutMs,
    snappedToTransient:false,autoCurated:false,objectFamily:m.name,selectionRationale:'Eksik olay için yerel sentez',isLocked:false,
    neonAnalysis:{batchId:'local-fx',score:0,confidence:0,aestheticReason:m.name,alternativeCandidates:[],importedAt:new Date().toISOString(),referenceMatchStatus:'UNVERIFIED_IDENTITY'}};
}
