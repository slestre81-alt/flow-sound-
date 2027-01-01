import { useMemo, useState } from 'react';
import type { CandidateAudio, FinalSoundAsset, SoundEventId } from '../shared/types';
import {
  targets,
  slotOf,
  screen,
  nearMatch,
  identify,
  technicalProblem,
  ideasOf,
  label,
  assigned,
  slotToken,
  rankOptions,
  shortlist,
  sourceProblem,
  preferred,
} from '../shared/witcherPilot';
import type { Target } from '../shared/witcherPilot';

type Props = {
  pool: CandidateAudio[];
  finals: FinalSoundAsset[];
  disabled: boolean;
  refresh: () => Promise<unknown>;
  preview: (c: CandidateAudio) => string;
  upload: () => void;
  select: (id: SoundEventId) => void;
};
const btn =
  'rounded border border-[#56564b] bg-[#1b2029] px-3 py-2 text-[#e8d9b9] hover:border-amber-400 disabled:opacity-50';
const short = (t: Target) => t.key.replace(/^witcher3_/, '');
type Entry = { title: string; url: string };
function BlindCheck({
  entries,
  caption = 'Adları gizleyerek karşılaştır',
}: {
  entries: Entry[];
  caption?: string;
}) {
  const [order, setOrder] = useState<Entry[]>([]);
  const [show, setShow] = useState(false);
  function mix() {
    const next = [...entries];
    for (let i = next.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [next[i], next[j]] = [next[j], next[i]];
    }
    setOrder(next);
    setShow(false);
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button className={btn} type="button" onClick={mix}>
          {order.length ? 'Yeniden karıştır' : caption} · {entries.length} ses
        </button>
        {!!order.length && (
          <button type="button" className={btn} onClick={() => setShow(!show)}>
            {show ? 'Adları gizle' : 'Adları göster'}
          </button>
        )}
      </div>
      {!!order.length && (
        <>
          <p>
            Her seste hangi hareketi duydun? Yalnız ses seviyesi, hız veya perde değişmişse tek adayı
            tut. Kaynakların ses seviyeleri farklı olabilir.
          </p>
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-3">
            {order.map((entry, i) => (
              <div key={i + entry.url} className="min-w-0 rounded border border-[#394656] p-2">
                <strong>
                  {'ABC'[i]}
                  {show ? ' · ' + entry.title : ''}
                </strong>
                <audio
                  controls
                  className="mt-2 h-10 w-full"
                  aria-label={'Seçenek ' + 'ABC'[i]}
                  preload="metadata"
                  src={entry.url}
                />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

const masterUrl = (f: FinalSoundAsset) =>
  '/api/audio/mastered/witcher3/' + encodeURIComponent(f.outputFilename) + '?v=' + f.sha256;
const names = ['Ana fikir', 'Alternatif 1', 'Alternatif 2'];
const showTime = (n: number) => n.toLocaleString('tr-TR', { maximumFractionDigits: 3 }) + ' sn';

function Assignment({
  c,
  initial,
  finals,
  pool,
  disabled,
  url,
  save,
}: {
  c: CandidateAudio;
  initial: Target;
  finals: FinalSoundAsset[];
  pool: CandidateAudio[];
  disabled: boolean;
  url: string;
  save: (body: Record<string, unknown>, t: Target) => void;
}) {
  const [destination, setDestination] = useState(initial.key);
  const t = targets.find((row) => row.key === destination)!;
  const prior = finals.find((f) => slotOf(t, f));
  const origin = finals.find((f) => f.candidateId === c.id);
  const other = origin && origin !== prior ? origin : undefined;
  const [heard, setHeard] = useState(false);
  const [error, setError] = useState('');
  const close = nearMatch(t, c, finals, pool);
  const manual = !identify(t, c);
  const token = [t.key, slotToken(prior), slotToken(origin), slotToken(close)].join('|');
  const [confirmed, setConfirmed] = useState<Record<string, string>>({});
  const checked = (k: string) => confirmed[k] === token;
  const flags = { replace: slotToken(prior), moveFrom: slotToken(other), manual };
  const problem = screen(t, c, finals, pool, flags);
  const checks = [
    ...(manual
      ? [
          [
            'manual',
            'Dosya adı bu hedefle eşleşmiyor. Duyduğum hareketin yeni işlevi karşıladığını kontrol ettim.',
          ],
        ]
      : []),
    ...(other ? [['move', other.outputFilename + ' alanı boşalacak. Kaydı taşımak istiyorum.']] : []),
    ...(prior ? [['replace', prior.outputFilename + ' yerine bu kaydı kullanmak istiyorum.']] : []),
    ...(close
      ? [['distinct', 'Benzerlik uyarısını inceledim. İki kayıtta farklı bir hareket duyuyorum.']]
      : []),
    [
      'accept',
      'Kaydı dinledim. Witcher 3 kaynağını, kullanım hakkımı ve bu hedefin ölçütlerini doğruladım.',
    ],
  ];
  return (
    <div className="grid min-w-0 gap-3 rounded-lg border border-[#405060] bg-[#10151c] p-3">
      <div className="grid min-w-0 gap-3 lg:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <p className="text-[#a5bfd5]">
            Seçilen kayıt · {showTime(c.dsp.durationSec)} · {c.sourceName}
          </p>
          <p className="break-all font-semibold text-white">{c.originalFilename}</p>
          <audio
            controls
            aria-label="Aday kaydı dinle"
            className="h-10 w-full"
            src={url}
            preload="metadata"
            onError={() => {
              setHeard(false);
              setError('Kayıt çalınamadı. Kaynak dosyayı kontrol et.');
            }}
            onEnded={(e) => {
              const { played, duration } = e.currentTarget;
              const whole =
                played.length === 1 &&
                played.start(0) < Math.min(0.015, duration * 0.1) &&
                played.end(0) >= duration - Math.min(0.015, duration * 0.1);
              setHeard(whole);
              setError(whole ? '' : 'Kayıtta atlanan bölüm var. Baştan sona dinle.');
              if (!whole) setConfirmed({});
            }}
          />
          <p role="status" className={error ? 'text-orange-200' : 'text-[#9bd8cb]'}>
            {error || (heard ? 'Dinlendi' : 'Onay için seçilen kaydı burada baştan sona dinle.')}
          </p>
        </div>
        <div className="min-w-0 space-y-2">
          <label className="block text-[#a5bfd5]">
            Atanacak efekt
            <select
              className={btn + ' mt-1 w-full'}
              aria-label="Atanacak efekt"
              value={t.key}
              disabled={disabled}
              onChange={(e) => {
                setDestination(e.target.value);
                setConfirmed({});
              }}
            >
              {targets.map((x) => {
                const priorChoice = finals.find((f) => slotOf(x, f));
                const reason = technicalProblem(x, c);
                return (
                  <option key={x.key} value={x.key}>
                    {label(x)} ·{' '}
                    {priorChoice?.isLocked
                      ? 'Kilitli'
                      : reason
                        ? 'Uygun değil'
                        : priorChoice?.candidateId === c.id
                          ? 'Mevcut yer'
                          : !identify(x, c)
                            ? 'Elle kontrol'
                            : priorChoice
                              ? 'Dolu'
                              : 'Eşleşiyor'}
                  </option>
                );
              })}
            </select>
          </label>
          <p className="text-amber-200">
            {label(t)} · {t.hardSec.join('–')} sn ·{' '}
            {preferred(t, c)
              ? 'Tercih edilen sürede'
              : 'Tercih edilen aralık ' + t.preferredSec.join('–') + ' sn'}
          </p>
          <p>{t.listeningRule}</p>
          {t !== initial && prior && (
            <div>
              Hedefteki kayıt
              <audio
                controls
                aria-label="Hedefteki kayıt"
                className="h-9 w-full"
                src={masterUrl(prior)}
                preload="metadata"
              />
            </div>
          )}
        </div>
      </div>
      {problem ? (
        <p className="text-orange-200" role="status">
          {problem}
        </p>
      ) : (
        <>
          {close && (
            <div className="text-orange-200">
              Zaman içindeki ses seviyesi benziyor · {close.outputFilename}
              <audio
                controls
                className="mt-1 h-9 w-full max-w-md"
                src={masterUrl(close)}
                aria-label="Benzer kayıt"
                preload="metadata"
              />
            </div>
          )}
          {c.dsp.tailCutDetected && (
            <p className="text-orange-200">Kayıt aniden kesiliyor olabilir. Sonunu kontrol et.</p>
          )}
          <div className="space-y-2">
            {checks.map(([k, message]) => (
              <label key={k} className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  disabled={!heard || disabled}
                  checked={checked(k)}
                  onChange={(e) =>
                    setConfirmed({ ...confirmed, [k]: e.currentTarget.checked ? token : '' })
                  }
                />
                <span>{message}</span>
              </label>
            ))}
          </div>
          <button
            type="button"
            disabled={!heard || disabled || !checks.every(([k]) => checked(k))}
            className="justify-self-start rounded-md bg-amber-300 px-4 py-2 font-semibold text-[#13171f] hover:bg-amber-200 disabled:bg-[#3a4352] disabled:text-[#ccd4db]"
            onClick={() =>
              save(
                {
                  key: t.key,
                  candidateId: c.id,
                  sha: c.sha256,
                  attested: true,
                  distinct: checked('distinct'),
                  ...flags,
                },
                t,
              )
            }
          >
            {other ? 'Kaydı taşı' : prior ? 'Seçimi değiştir' : 'Bu hedefe ata'}
          </button>
        </>
      )}
    </div>
  );
}

export function WitcherPilot({ pool, finals, disabled, refresh, preview, upload, select }: Props) {
  const [key, setKey] = useState('start_01');
  const [pending, setPending] = useState(false);
  const [msg, setMsg] = useState('');
  const [choice, setChoice] = useState('');
  const [library, setLibrary] = useState(false);
  const [search, setSearch] = useState('');
  const [branch, setBranch] = useState(-1);
  const [epoch, setEpoch] = useState(0);
  const busy = disabled || pending;
  const clips = useMemo(() => pool.filter((c) => !sourceProblem(c)), [pool]);
  const blocks = useMemo(
    () =>
      targets.map((t) => {
        const options = rankOptions(t, clips, finals);
        const valid = options.filter((o) => !o.block);
        const prior = finals.find((f) => slotOf(t, f));
        return { t, options, valid, prior, available: valid.filter((o) => !o.used) };
      }),
    [clips, finals],
  );
  const { t, options, valid, prior, available } = blocks.find((b) => short(b.t) === key)!;
  const ideas = ideasOf(t);
  const allowed = valid.filter((o) => branch < 0 || o.index === branch);
  const current = clips.find((c) => c.id === prior?.candidateId);
  const list = library
    ? clips.filter((c) =>
        [c.id, c.originalFilename, c.sourceTitle]
          .join(' ')
          .toLowerCase()
          .includes(search.toLowerCase().trim()),
      )
    : allowed.map((o) => o.c);
  const c = list.find((item) => item.id === choice) ?? list[0];
  const count = finals.filter(assigned).length;
  const fullUrl = (clip: CandidateAudio) => {
    const url = preview(clip).replace('mode=preview', 'mode=full');
    return url + (url.includes('?') ? '&' : '?') + 'v=' + encodeURIComponent(clip.sha256 ?? '');
  };
  const picks = shortlist(t, [
    ...(c ? [c] : []),
    ...(current ? [current] : []),
    ...valid.map((o) => o.c),
  ]);
  const samples = picks.map((p) => ({ title: p.originalFilename, url: fullUrl(p) }));
  const group = blocks
    .filter((b) => b.t.eventId === t.eventId)
    .flatMap((b) => {
      if (b.prior && assigned(b.prior)) return [{ title: label(b.t), url: masterUrl(b.prior) }];
      const pick = b.available[0]?.c;
      return pick ? [{ title: label(b.t) + ' · ' + pick.originalFilename, url: fullUrl(pick) }] : [];
    });
  function clear() {
    setChoice('');
    setSearch('');
    setMsg('');
    setEpoch((n) => n + 1);
  }
  function go(next: Target) {
    clear();
    setLibrary(false);
    setBranch(-1);
    setKey(short(next));
    select(next.eventId as SoundEventId);
  }
  function choose(index: number) {
    clear();
    setBranch(index);
    setLibrary(false);
  }
  async function submit(body?: Record<string, unknown>, target?: Target) {
    if (busy) return;
    setPending(true);
    setMsg(body ? 'Kayıt işleniyor…' : 'Kayıtlı kaynaklar taranıyor…');
    try {
      const res = await fetch(body ? '/api/witcher3/review' : '/api/research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          body ?? { gameCode: 'witcher3', sourcePreference: 'original', maxPerCategory: 5 },
        ),
      });
      const result = await res.json();
      if (!res.ok) throw Error(result.error || 'İşlem başarısız.');
      await refresh();
      go(target ?? t);
      setMsg(
        body
          ? result.asset.outputFilename + ' kaydedildi.'
          : 'Tarama tamamlandı. Referanslar dahil ' + result.discoveredCount + ' yeni kayıt bulundu.',
      );
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'İşlem tamamlanamadı.');
    } finally {
      setPending(false);
    }
  }
  return (
    <section
      aria-label="Witcher 3 pilotu"
      onPlayCapture={(e) => {
        e.currentTarget.querySelectorAll('audio').forEach((a) => {
          if (a !== e.target) a.pause();
        });
      }}
      onKeyDown={(e) => e.stopPropagation()}
      className="min-w-0 space-y-4 rounded-xl border border-[#705739] bg-[#161a22] p-4 text-xs leading-relaxed text-[#d1d6df]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-amber-200">The Witcher 3 · Ses seçimi</h2>
          <p>
            {count}/48 onaylı · {blocks.filter((b) => b.available.length).length} hedefte yeni aday ·
            Otomatik sentez kapalı
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={btn} disabled={busy} onClick={() => submit()}>
            Kayıtlı kaynakları tara
          </button>
          <button className={btn} disabled={busy} onClick={upload}>
            Kayıt yükle
          </button>
          <a className={btn} href="/witcher3.html" target="_blank" rel="noopener">
            96 alternatifi incele
          </a>
          {count > 0 && (
            <a className={btn} href="/api/export/zip?gameCode=witcher3&scope=COMPLETE&pilot=1">
              Onaylı ZIP ({count})
            </a>
          )}
        </div>
      </div>
      <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-end gap-2">
        <button
          aria-label="Önceki efekt"
          className={btn}
          disabled={busy}
          onClick={() => go(targets[(targets.indexOf(t) + 47) % 48])}
        >
          ‹
        </button>
        <label className="min-w-0 text-[#b9c7d9]">
          İncelenen efekt · {targets.indexOf(t) + 1} / 48
          <select
            aria-label="48 ses hedefi"
            className={btn + ' mt-1 block w-full max-w-full text-sm'}
            disabled={busy}
            value={key}
            onChange={(e) => go(targets.find((x) => short(x) === e.target.value)!)}
          >
            {blocks.map((b) => (
              <option key={b.t.key} value={short(b.t)}>
                {label(b.t)} · {b.available.length} yeni aday{' '}
                {b.prior?.isLocked
                  ? '· Kilitli'
                  : b.prior && assigned(b.prior)
                    ? '· Onaylı'
                    : b.prior
                      ? '· Dolu'
                      : ''}
              </option>
            ))}
          </select>
        </label>
        <button
          aria-label="Sonraki efekt"
          className={btn}
          disabled={busy}
          onClick={() => go(targets[(targets.indexOf(t) + 1) % 48])}
        >
          ›
        </button>
      </div>
      {['start', 'end'].includes(t.eventId) && (
        <div className="flex flex-wrap gap-2">
          {targets.slice(0, 6).map((x) => (
            <button
              key={x.key}
              disabled={busy}
              className={btn + ' aria-pressed:border-amber-400 aria-pressed:text-amber-200'}
              onClick={() => go(x)}
              aria-pressed={x.key === t.key}
            >
              {label(x)}
            </button>
          ))}
        </div>
      )}
      <div>
        <h3 className="text-sm font-semibold text-amber-200">
          {label(t)} · {showTime(t.targetSec)}
        </h3>
        <p className="mt-1 text-sm text-[#e2e6ed]">{t.listeningRule}</p>
        <p>
          Tercih edilen süre {t.preferredSec.join('–')} sn · Kabul sınırı {t.hardSec.join('–')} sn
        </p>
      </div>
      <div className="space-y-2">
        <div className="grid min-w-0 grid-cols-1 gap-2 md:grid-cols-3">
          {ideas.map((idea, i) => {
            const n = valid.filter((o) => o.index === i).length;
            return (
              <button
                disabled={busy}
                key={idea.title}
                aria-pressed={!library && branch === i}
                type="button"
                onClick={() => choose(branch === i && !library ? -1 : i)}
                className="flex min-w-0 flex-col gap-1 rounded-lg border border-[#414a5b] bg-[#10151c] p-3 text-left hover:border-amber-200 aria-pressed:border-amber-400 aria-pressed:bg-[#30291d]"
              >
                <span className="flex w-full flex-wrap justify-between gap-1 text-[#c0cbdb]">
                  {names[i]}
                  <span className={n ? 'text-teal-200' : 'text-[#b5becb]'}>
                    {n ? n + ' kayıt' : 'Arama fikri'}
                  </span>
                </span>
                <strong className="text-sm text-white">{idea.title}</strong>
                <code className="mt-auto break-words pt-1 text-[#ccb78a]">{idea.terms[0]}</code>
              </button>
            );
          })}
        </div>
        <p className="text-[#b7c4d5]">
          Kartı seçerek kayıtları süz. Fikirler oyun içinde doğrulanmadı. Tüm adaylar aynı süre, kaynak
          ve ses kontrollerinden geçer.
        </p>
        <details>
          <summary className="cursor-pointer text-[#9bd8cb]">Arama ifadeleri ve eleme ölçütleri</summary>
          <div className="space-y-2 py-2">
            {ideas.map((idea, i) => (
              <p key={idea.title}>
                <strong>{names[i]}</strong> · {idea.terms.join(' / ')}
                <br />
                {idea.query}
              </p>
            ))}
            <p>
              Ele · {t.exclude.join(', ')}
              <br />
              {t.rationale}
            </p>
            <p>
              GPT · {t.gptInteraction}
              <br />
              PDF s. {t.pdfPage} · {t.pdfInteraction}
            </p>
          </div>
        </details>
      </div>
      {prior && (
        <div className="rounded-lg border border-[#355550] bg-[#122022] p-3">
          Mevcut kayıt · {prior.outputFilename} ·{' '}
          {prior.isLocked
            ? 'Kilitli'
            : prior.neonAnalysis.batchId === 'local-fx'
              ? 'Eski sentez'
              : prior.sourceTitle}
          <audio
            className="mt-1 h-9 w-full"
            controls
            preload="metadata"
            aria-label="Atanan ses"
            key={prior.sha256}
            src={masterUrl(prior)}
          />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          disabled={busy}
          aria-pressed={!library && branch === -1}
          className={btn + ' aria-pressed:border-amber-400'}
          onClick={() => choose(-1)}
        >
          Eşleşenler ({valid.length})
        </button>
        <button
          disabled={busy}
          aria-pressed={library}
          className={btn + ' aria-pressed:border-amber-400'}
          onClick={() => {
            clear();
            setLibrary(true);
            setBranch(-1);
          }}
        >
          Kayıt havuzu ({clips.length})
        </button>
      </div>
      {library && (
        <div className="space-y-2">
          <p>
            Adı eşleşmeyen ya da başka yere atanmış bir kaydı buradan seç. Aşağıdaki listeden dilediğin
            hedefi belirleyebilirsin.
          </p>
          <input
            type="search"
            placeholder="Dosya adı veya kayıt numarası"
            aria-label="Kayıt havuzunda ara"
            value={search}
            disabled={busy}
            onChange={(e) => {
              setChoice('');
              setSearch(e.target.value);
            }}
            className={btn + ' w-full'}
          />
        </div>
      )}
      {samples.length > 1 && !library && <BlindCheck key={JSON.stringify(samples)} entries={samples} />}
      {group.length > 1 && (
        <BlindCheck
          key={'group' + JSON.stringify(group)}
          entries={group}
          caption="Diğer varyantlarla karşılaştır"
        />
      )}
      {c ? (
        <div className="min-w-0 space-y-2">
          <select
            aria-label="Eşleşen kayıt"
            value={c.id}
            disabled={busy}
            className={btn + ' w-full max-w-full'}
            onChange={(e) => {
              setChoice(e.target.value);
              setMsg('');
            }}
          >
            {list.map((item) => {
              const used = finals.find((f) => f.candidateId === item.id);
              const hit = identify(t, item);
              return (
                <option key={item.id} value={item.id}>
                  {hit ? names[hit.index] : 'Havuz'} · {item.originalFilename} ·{' '}
                  {showTime(item.dsp.durationSec)}{' '}
                  {used ? '· ' + used.outputFilename : technicalProblem(t, item) ? '· Uygun değil' : ''}
                </option>
              );
            })}
          </select>
          <Assignment
            key={[t.key, c.id, c.sha256, epoch].join('/')}
            c={c}
            initial={t}
            finals={finals}
            pool={pool}
            disabled={busy}
            url={fullUrl(c)}
            save={submit}
          />
        </div>
      ) : (
        <p className="rounded-lg border border-dashed border-[#505968] p-3 text-[#c1cddd]">
          {library
            ? 'Uygun kaynak bulunamadı. Aramayı değiştir veya kayıt yükle.'
            : 'Bu seçimde henüz dinlenebilir aday yok. Kayıtlı kaynakları tara, kendi kaydını yükle veya kayıt havuzundan seç.'}
        </p>
      )}
      {options.some((o) => o.block) && (
        <details>
          <summary className="cursor-pointer text-orange-200">
            Elenen kayıtlar ({options.filter((o) => o.block).length})
          </summary>
          {options
            .filter((o) => o.block)
            .map((o) => (
              <p key={o.c.id} className="break-all">
                {o.c.originalFilename} · {o.block}
              </p>
            ))}
        </details>
      )}
      <p role="status" className="text-amber-200">
        {msg}
      </p>
      <p className="text-[#acb6c6]">
        Onaylı ZIP yalnızca burada dinleyip atadığın kayıtları içerir. Klasik katalog ve genel ZIP ayrı
        çalışır.
      </p>
    </section>
  );
}
