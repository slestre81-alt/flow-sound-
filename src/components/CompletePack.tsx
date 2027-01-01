import {useState} from 'react';
import {Download,Loader2} from 'lucide-react';
import {getScopeEvents} from '../shared/taxonomy';
import {GAME_THEME_MAP} from '../shared/themes';
import type {CurationScope,GameCode,FinalSoundAsset} from '../shared/types';

type Props={game:GameCode; finals:FinalSoundAsset[];refresh:()=>Promise<unknown>; disabled:boolean};
export function CompletePack({game,finals,refresh,disabled}:Props){
 const [research,setResearch]=useState(true);
 const [references,setReferences]=useState<string[]>([]);
 const [busy,setBusy]=useState(false);
 const [note,setNote]=useState('');
 const [scope,setScope]=useState<CurationScope>('COMPLETE');
 const slots=getScopeEvents(scope,true).flatMap(e=>Array.from({length:e.variantCount},(_,i)=>e.id+':'+(i+1)));
 const present=finals.filter(f=>slots.includes((f.eventId??f.category)+':'+f.slotIndex));
 const generated=present.filter(f=>f.neonAnalysis?.batchId==='local-fx').length;
 async function build(){
  if(busy)return;
  setBusy(true);setReferences([]);
  setNote(research?'Oyun kaynakları taranıyor. Bağlantı hızına göre birkaç dakika sürebilir.':'Kayıtlar eşleştiriliyor ve boş sesler üretiliyor…');
  try{
    const response=await fetch('/api/themes/'+game+'/complete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({scope,research})});
    const data=await response.json();
    if(!response.ok)throw Error(data.error);
    setReferences(data.references??[]);await refresh();
    setNote([research?data.events+' olay adı, '+data.discovered+' yeni ses adayı.':'',data.selected+' aday yerleştirildi. '+data.generated+' efekt üretildi.',data.warnings?.length?data.warnings.length+' uyarı · '+data.warnings[0]:''].join(' '));
  }catch(e){setNote(e instanceof Error?e.message:'İşlem tamamlanamadı.');}
  finally{setBusy(false);}
 }
 return <section aria-label="Paket üretimi" className="rounded-xl border border-[#53432d] bg-[#15171d] p-4 text-xs">
  <div className="flex flex-wrap items-center justify-between gap-3">
   <div><h2 className="text-sm font-semibold text-white">{GAME_THEME_MAP[game].name} · Ses paketi</h2>
   <p className="mt-1 text-[#c5cedb]">{present.length}/{slots.length} hazır · {generated} yerel sentez · {slots.length-present.length} eksik</p></div>
   <div className="flex flex-wrap gap-2">
    <select aria-label="Üretim kapsamı" className="rounded border border-[#434b5c] bg-[#10131a] p-2" value={scope} disabled={busy} onChange={e=>setScope(e.target.value as CurationScope)}>
    {(['ESSENTIAL','PREMIUM','COMPLETE'] as const).map((s,i)=><option key={s} value={s}>{['Temel','Pilot','Tam'][i]} · {getScopeEvents(s,true).reduce((n,e)=>n+e.variantCount,0)} WAV</option>)}</select>
    <button disabled={busy||disabled} onClick={build} className="inline-flex items-center gap-2 rounded-md bg-[#e3ad55] px-4 py-2 font-semibold text-[#12151a] disabled:opacity-60">
    {busy&&<Loader2 className="h-4 w-4 animate-spin"/>}{busy?'Hazırlanıyor…':research?'Ara ve paketi tamamla':'Eksikleri üret'}</button>
    {!busy&&present.length===slots.length&&<a className="inline-flex items-center gap-1 rounded border border-[#76bfa8] px-3 py-2 text-[#9de3c9]" href={'/api/export/zip?gameCode='+game+'&scope='+scope}><Download size={15}/>Tema ZIP’ini indir</a>}
   </div>
  </div>
  <div className="mt-3 h-1 overflow-hidden rounded bg-[#303440]"><div className="h-full bg-[#e3ad55]" style={{width:100*present.length/slots.length+'%'}}/></div>
  <label className="mt-3 inline-flex items-center gap-2"><input type="checkbox" disabled={busy} checked={research} onChange={e=>setResearch(e.target.checked)}/>Önce bu oyunun kaynaklarını internette tara</label>
  <p className="mt-1 text-[#b3bed0]">Mevcut seçimler korunur. Uygun kayıt bulunmayan yerlere temaya özel özgün efekt eklenir. Oyun müziğini kesmek için kendi dosyanı yükle.</p>
  {references.length>0&&<details className="mt-2"><summary className="cursor-pointer text-[#b3cfef]">Müzik referansları · yalnızca katalog bilgisi ({references.length})</summary>{references.map(name=><div key={name} className="mt-1 break-words">{name.replaceAll('_',' ')}</div>)}</details>}
  <p role="status" className="mt-1 text-[#f5ce8b]">{note}</p>
 </section>
}
