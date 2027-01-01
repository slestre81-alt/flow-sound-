import plan from './witcherPlan.json';
import type { CandidateAudio, FinalSoundAsset } from './types';

export const targets = plan.targets;
export type Target = (typeof targets)[number];
export function slotOf(t: Target, f: FinalSoundAsset) {
  return (
    f.gameCode === 'witcher3' &&
    (f.eventId ?? f.category) === t.eventId &&
    f.slotIndex === t.variantIndex
  );
}

function normalized(value: string) {
  return (
    ' ' +
    value
      .toLocaleLowerCase('tr')
      .replaceAll('ı', 'i')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim() +
    ' '
  );
}

export const ideasOf = (t: Target) => [
  { title: t.title, terms: t.terms, query: t.exactQuery },
  ...t.alternatives,
];
export const label = (t: Target) =>
  t.eventId === 'start'
    ? 'Başlangıç 0' + t.variantIndex
    : t.eventId === 'end'
      ? 'Bitiş 0' + t.variantIndex
      : t.label;
const names = new WeakMap<CandidateAudio, { raw: string; value: string }>();
function identity(c: CandidateAudio) {
  const raw = [c.originalFilename, c.sourceTitle, c.gameEventName].join(' ');
  const cached = names.get(c);
  if (cached?.raw === raw) return cached.value;
  const value = normalized(raw);
  names.set(c, { raw, value });
  return value;
}
const forbidden = [
  'standalone gwent',
  'homecoming',
  'thronebreaker',
  'witcher 2',
  'witcher 1',
  'netflix',
  'mod',
  'remix',
  'ost',
  'soundtrack',
  'music',
  'flow fx',
  'fanmade',
  'voice line',
  'song',
];
const terms = new Map<string, string>();
function contains(name: string, phrase: string) {
  if (!terms.has(phrase)) terms.set(phrase, normalized(phrase));
  return name.includes(terms.get(phrase)!);
}

export function sourceProblem(c: CandidateAudio) {
  if (
    c.gameCode !== 'witcher3' ||
    c.isSeriesOtherGame ||
    c.isRejected ||
    c.status === 'error' ||
    c.status.startsWith('rejected') ||
    !['user_upload', 'original_game'].includes(c.originType) ||
    (c.isReference && !c.promotedForFinal) ||
    (!c.isUserUploaded && c.catalogCategory === 'ost_motif') ||
    c.vocalStatus === 'vocal' ||
    c.sourceClass === 'C' ||
    forbidden.some((v) => contains(identity(c), v))
  )
    return 'Kaynak oyun efekti olarak uygun değil.';
  if (
    c.isMetadataOnly ||
    c.isPreview ||
    c.cacheStatus === 'cached_partial' ||
    !(c.isUserUploaded || c.cacheStatus === 'cached_full' || (c.storedFilename && !c.audioDownloadUrl))
  )
    return 'Tam ses dosyası eksik.';
  return '';
}

// A specific phrase like "track new quest" takes precedence over "new quest".
const phrases = new Map(
  targets.map((t) => [
    t.key,
    ideasOf(t)
      .flatMap((idea, index) =>
        [...idea.terms, idea.title].map((term) => ({ index, term, token: normalized(term) })),
      )
      .sort((a, b) => b.token.length - a.token.length),
  ]),
);
export function identify(t: Target, c: CandidateAudio) {
  const name = identity(c);
  return phrases.get(t.key)?.find((hit) => name.includes(hit.token));
}
export function matchTerm(t: Target, c: CandidateAudio) {
  if (sourceProblem(c) || t.exclude.some((v) => contains(identity(c), v))) return '';
  return identify(t, c)?.term ?? '';
}

// Compare the temporal shape independently of level. A high correlation is
// grounds to listen again, not proof that the two sources are identical.
export function similarity(a: number[], b: number[]) {
  if (a.length < 8 || a.length !== b.length) return 0;
  const mean = (x: number[]) => x.reduce((s, v) => s + v, 0) / x.length;
  const ma = mean(a),
    mb = mean(b);
  let ab = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] - ma,
      y = b[i] - mb;
    aa += x * x;
    bb += y * y;
    ab += x * y;
  }
  return aa * bb > 1e-14 ? ab / Math.sqrt(aa * bb) : 0;
}

export function technicalProblem(t: Target, c: CandidateAudio) {
  const source = sourceProblem(c);
  if (source) return source;
  const veto = t.exclude.find((v) => contains(identity(c), v));
  if (veto) return 'Hedefin dışladığı ifade · ' + veto;
  const d = c.dsp,
    sec = d?.durationSec;
  if (
    !c.sha256 ||
    !Number.isFinite(sec) ||
    !Number.isFinite(d.peakLinear) ||
    d.hasNaN ||
    d.isSilent ||
    d.peakLinear <= 0
  )
    return 'Ses verisi doğrulanamadı.';
  if (sec < t.hardSec[0] || sec > t.hardSec[1])
    return 'Süre sınırı dışında · ' + t.hardSec.join('–') + ' sn';
  const span = d.activeEndSec - d.activeStartSec;
  if (!Number.isFinite(span) || span <= 0 || span + 0.02 < t.hardSec[0])
    return 'Etkin ses bölümü çok kısa.';
  if (d.clippedSampleCount) return 'Kaynakta kırpılma var.';
  return '';
}

export const slotToken = (f?: FinalSoundAsset) =>
  f ? [f.outputFilename, f.candidateId, f.sha256, f.masteredAt].join('/') : '';
export const assigned = (f: FinalSoundAsset) =>
  !!f.sha256 &&
  f.pilotReview?.masterSha === f.sha256 &&
  f.pilotReview.key === 'witcher3_' + (f.eventId ?? f.category) + '_0' + f.slotIndex;

export type Consent = { manual?: boolean; moveFrom?: string; replace?: string; distinct?: boolean };
export function screen(
  t: Target,
  c: CandidateAudio,
  finals: FinalSoundAsset[],
  pool: CandidateAudio[],
  approval: Consent = {},
) {
  const issue = technicalProblem(t, c);
  if (issue) return issue;
  if (!identify(t, c) && approval.manual !== true)
    return 'Ad eşleşmedi. Hedefe uygunluğunu ayrıca onayla.';
  const prior = finals.find((f) => slotOf(t, f));
  if (prior?.isLocked) return 'Kilitli seçim korunuyor.';
  if (prior?.candidateId === c.id) return 'Bu hedefe zaten atandı.';
  if (slotToken(prior) !== (approval.replace ?? '')) return 'Hedef değişti veya değiştirme onayı eksik.';
  const usages = finals.filter((f) => f.candidateId === c.id);
  if (usages.length > 1) return 'Bu ses birden çok klasik seçimde kullanılıyor. Önce katalogda düzenle.';
  if (usages[0]?.isLocked) return 'Kilitli bir kayıt taşınamaz.';
  if (slotToken(usages[0]) !== (approval.moveFrom ?? ''))
    return 'Taşınacak kayıt değişti veya taşıma onayı eksik.';
  for (const f of finals) {
    if (f === usages[0]) continue;
    if (pool.find((x) => x.id === f.candidateId)?.sha256 === c.sha256 || f.sha256 === c.sha256)
      return 'Aynı kayıt kullanılıyor · ' + f.outputFilename;
  }
  return '';
}

export function similar(a: CandidateAudio, b: CandidateAudio) {
  const r = a.dsp.durationSec / b.dsp.durationSec;
  return r > 0.72 && r < 1.39 && similarity(a.dsp.waveformPeaks ?? [], b.dsp.waveformPeaks ?? []) >= 0.9;
}
export function nearMatch(
  t: Target,
  c: CandidateAudio,
  finals: FinalSoundAsset[],
  pool: CandidateAudio[],
) {
  return finals.find((f) => {
    if (f.candidateId === c.id) return false;
    const prev = pool.find((p) => p.id === f.candidateId);
    return prev && similar(c, prev);
  });
}

export function preferred(t: Target, c: CandidateAudio) {
  return c.dsp.durationSec >= t.preferredSec[0] && c.dsp.durationSec <= t.preferredSec[1];
}

export function rankOptions(t: Target, pool: CandidateAudio[], finals: FinalSoundAsset[]) {
  const used = new Set(finals.map((f) => f.candidateId));
  const seen = new Set<string>();
  const choices = pool.flatMap((c) => {
    const hit = identify(t, c);
    if (!hit) return [];
    const block = technicalProblem(t, c);
    if (!block && seen.has(c.sha256!)) return [];
    if (!block) seen.add(c.sha256!);
    return [{ ...hit, c, block, used: used.has(c.id), preferred: !block && preferred(t, c) }];
  });
  return choices.sort(
    (a, b) =>
      Number(!!a.block) - Number(!!b.block) ||
      Number(a.used) - Number(b.used) ||
      Number(b.preferred) - Number(a.preferred) ||
      Number(!!a.c.dsp.tailCutDetected) - Number(!!b.c.dsp.tailCutDetected) ||
      Math.abs(a.c.dsp.durationSec - t.targetSec) - Math.abs(b.c.dsp.durationSec - t.targetSec) ||
      a.c.id.localeCompare(b.c.id),
  );
}

// Diversify by action before considering further takes of the same action.
export function shortlist(t: Target, candidates: CandidateAudio[], limit = 3) {
  const picks: CandidateAudio[] = [];
  const actions = new Set<number>();
  for (const distinct of [true, false]) {
    for (const c of candidates) {
      const index = identify(t, c)?.index ?? -1;
      if (
        (distinct && actions.has(index)) ||
        technicalProblem(t, c) ||
        picks.some((p) => p.sha256 === c.sha256 || similar(p, c))
      )
        continue;
      picks.push(c);
      actions.add(index);
      if (picks.length === limit) return picks;
    }
  }
  return picks;
}
