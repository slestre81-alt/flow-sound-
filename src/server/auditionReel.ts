import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { GAME_THEME_MAP } from '../shared/themes';
import { inferSourceAuthenticityClass } from '../shared/rules';
import {
  buildPass1NeonPrompt,
  buildPass2ReviewPrompt,
  buildStressReelReviewPrompt,
} from '../shared/neonProtocol';
import type {
  AuditionReelBatch,
  AuditionReelEntry,
  CandidateAudio,
  CurationScope,
  FinalSoundAsset,
  GameCode,
  SoundEventId,
} from '../shared/types';
import {
  decodeToFloat32Pcm,
  encodeWavToCompactMp3,
  writePcm16Wav,
} from './audioDsp';
import { evaluateAntiSlop } from './researchEngine';

const REEL_SAMPLE_RATE = 24000;
const SILENCE_GAP_SEC = 1.0;
const MAX_BATCH_DURATION_SEC = 160; // Keeps each Playground MP3 comfortably under ~2.2 MB
const MAX_ITEMS_PER_BATCH = 18;

interface PendingReelClip {
  entryTemplate: Omit<AuditionReelEntry, 'reelStartSec' | 'reelEndSec'>;
  filePath: string;
  offsetSec: number;
  durationSec: number;
  preserveGain?: boolean;
  gapAfterSec?: number;
}

/**
 * Normalizes a mono analysis clip softly to -3 dBFS peak purely for comfortable listening in the
 * audition reel (does NOT touch the original master file).
 */
function normalizeReelClip(samples: Float32Array): Float32Array {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (Number.isFinite(a) && a > peak) peak = a;
  }
  const out = new Float32Array(samples.length);
  const gain = peak > 1e-5 ? 0.7 / peak : 1;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    out[i] = Number.isFinite(v) ? Math.max(-0.95, Math.min(0.95, v * gain)) : 0;
  }
  return out;
}

async function renderReelClipsToMp3(
  clips: PendingReelClip[],
  outputMp3Path: string,
  defaultSilenceGapSec: number,
  signal?: AbortSignal
): Promise<{
  entries: AuditionReelEntry[];
  totalReelDurationSec: number;
  fileSizeBytes: number;
}> {
  const decodedBuffers: Float32Array[] = [];
  const entries: AuditionReelEntry[] = [];
  let currentSampleOffset = 0;

  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const fullMono = await decodeToFloat32Pcm(clip.filePath, REEL_SAMPLE_RATE, 1, signal);
    const startSample = Math.min(
      fullMono.length,
      Math.max(0, Math.round(clip.offsetSec * REEL_SAMPLE_RATE))
    );
    const endSample = Math.min(
      fullMono.length,
      Math.max(startSample + 1, Math.round((clip.offsetSec + clip.durationSec) * REEL_SAMPLE_RATE))
    );
    const rawSlice = fullMono.subarray(startSample, endSample);
    const segmentPcm = clip.preserveGain ? new Float32Array(rawSlice) : normalizeReelClip(rawSlice);

    const reelStartSec = Math.round((currentSampleOffset / REEL_SAMPLE_RATE) * 1000) / 1000;
    const actualSegDurSec = segmentPcm.length / REEL_SAMPLE_RATE;
    const reelEndSec =
      Math.round(((currentSampleOffset + segmentPcm.length) / REEL_SAMPLE_RATE) * 1000) / 1000;

    entries.push({
      ...clip.entryTemplate,
      sourceSegmentDurationSec: Math.round(actualSegDurSec * 1000) / 1000,
      reelStartSec,
      reelEndSec,
    });

    decodedBuffers.push(segmentPcm);
    currentSampleOffset += segmentPcm.length;

    if (i < clips.length - 1) {
      const gapSec = clip.gapAfterSec ?? defaultSilenceGapSec;
      const silenceFrames = Math.max(1, Math.round(REEL_SAMPLE_RATE * gapSec));
      decodedBuffers.push(new Float32Array(silenceFrames));
      currentSampleOffset += silenceFrames;
    }
  }

  const combined = new Float32Array(currentSampleOffset);
  let cursor = 0;
  for (const chunk of decodedBuffers) {
    combined.set(chunk, cursor);
    cursor += chunk.length;
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-reel-'));
  try {
    const tempWav = path.join(tmpDir, 'reel_temp.wav');
    await writePcm16Wav(tempWav, combined, REEL_SAMPLE_RATE, 1);
    const fileSizeBytes = await encodeWavToCompactMp3(tempWav, outputMp3Path, signal);
    const totalReelDurationSec = Math.round((currentSampleOffset / REEL_SAMPLE_RATE) * 1000) / 1000;
    return { entries, totalReelDurationSec, fileSizeBytes };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Builds the Verified Reference Reel (reference_reel.mp3 + reference_manifest.json)
 * from candidates marked `isReference: true` so Gemini Playground compares candidates against real game audio.
 */
export async function buildReferenceAuditionReel(
  gameCode: GameCode,
  candidates: CandidateAudio[],
  resolveCandidatePath: (cand: CandidateAudio) => string,
  reelsDir: string,
  signal?: AbortSignal
): Promise<AuditionReelBatch | null> {
  const refs = candidates.filter((c) => c.isReference && c.status !== 'error' && !c.dsp.isSilent);
  if (refs.length === 0) return null;

  const theme = GAME_THEME_MAP[gameCode];
  const clips: PendingReelClip[] = refs.slice(0, 16).map((cand, idx) => {
    const refId = cand.referenceId || `REF${String(idx + 1).padStart(3, '0')}`;
    const dur = Math.min(cand.dsp.durationSec, 10);
    const offsetSec =
      cand.dsp.durationSec > 12
        ? Math.round(
            Math.max(
              0,
              Math.min(cand.dsp.activeStartSec, Math.max(0, cand.dsp.durationSec - dur))
            ) * 1000
          ) / 1000
        : 0;
    return {
      entryTemplate: {
        candidateId: refId,
        baseCandidateId: cand.id,
        segmentIndex: 0,
        title: cand.sourceTitle,
        originType: cand.originType,
        sourceClass: cand.sourceClass ?? 'A',
        isReference: true,
        personalUseOnly: cand.personalUseOnly,
        sourceFormat: cand.sourceFormat,
        isPreview: cand.isPreview,
        gameEventName: cand.gameEventName,
        licenseInfo: cand.licenseInfo,
        licenseVerified: cand.licenseVerified,
        categoryHint: cand.targetCategoryHint,
        eventHint: cand.targetEventHint,
        sourceOffsetSec: offsetSec,
        sourceSegmentDurationSec: dur,
        originalTotalDurationSec: cand.dsp.durationSec,
        activeStartSec: cand.dsp.activeStartSec,
        activeEndSec: cand.dsp.activeEndSec,
        peakDbfs: cand.dsp.peakDbfs,
      },
      filePath: resolveCandidatePath(cand),
      offsetSec,
      durationSec: dur,
    };
  });

  await fs.mkdir(reelsDir, { recursive: true });
  const batchId = `${theme.idPrefix}-REF`;
  const reelFilename = 'reference_reel.mp3';
  const manifestFilename = 'reference_manifest.json';
  const promptFilename = 'reference_notes.txt';

  const rendered = await renderReelClipsToMp3(
    clips,
    path.join(reelsDir, reelFilename),
    SILENCE_GAP_SEC,
    signal
  );

  const batch: AuditionReelBatch = {
    batchId,
    pass: 'reference',
    gameCode,
    reelFilename,
    manifestFilename,
    promptFilename,
    silenceGapSec: SILENCE_GAP_SEC,
    totalReelDurationSec: rendered.totalReelDurationSec,
    fileSizeBytes: rendered.fileSizeBytes,
    entries: rendered.entries,
    promptText: `${theme.name} Doğrulanmış Referans Paketi (${rendered.entries.length} referans). Gemini Playground’da audition_reel.mp3 ile birlikte yükleyin (Code Execution KAPALI, Google Search Grounding KAPALI olmalı — yalnızca eklenen sesleri dinle, web'den veri getirme).`,
    createdAt: new Date().toISOString(),
  };

  await fs.writeFile(
    path.join(reelsDir, manifestFilename),
    JSON.stringify(
      {
        batchId: batch.batchId,
        pass: 'reference',
        gameCode: batch.gameCode,
        silenceGapSec: batch.silenceGapSec,
        totalReelDurationSec: batch.totalReelDurationSec,
        entries: batch.entries,
        createdAt: batch.createdAt,
      },
      null,
      2
    ),
    'utf-8'
  );

  return batch;
}

function isCandidateReviewed(cand: CandidateAudio): boolean {
  return (
    cand.status === 'selected_pass1' ||
    cand.status === 'approved_pass2' ||
    cand.status === 'rejected_pass1' ||
    cand.status === 'rejected_pass2'
  );
}

function buildPendingClipsForCandidates(
  candidates: CandidateAudio[],
  resolveCandidatePath: (cand: CandidateAudio) => string
): PendingReelClip[] {
  const clips: PendingReelClip[] = [];
  for (const cand of candidates) {
    const filePath = resolveCandidatePath(cand);
    const segs =
      cand.segments.length > 0
        ? cand.segments
        : [{ index: 0, offsetSec: 0, durationSec: cand.dsp.durationSec }];

    for (const seg of segs) {
      const entryId = segs.length > 1 ? `${cand.id}_S${seg.index + 1}` : cand.id;
      clips.push({
        entryTemplate: {
          candidateId: entryId,
          baseCandidateId: cand.id,
          segmentIndex: seg.index,
          title: cand.sourceTitle,
          originType: cand.originType,
          sourceClass: cand.sourceClass,
          isReference: cand.isReference,
          promotedForFinal: cand.promotedForFinal,
          personalUseOnly: cand.personalUseOnly,
          sourceFormat: cand.sourceFormat,
          isPreview: cand.isPreview,
          gameEventName: cand.gameEventName,
          licenseInfo: cand.licenseInfo,
          licenseVerified: cand.licenseVerified,
          categoryHint: cand.targetCategoryHint,
          eventHint: cand.targetEventHint,
          sourceOffsetSec: seg.offsetSec,
          sourceSegmentDurationSec: seg.durationSec,
          originalTotalDurationSec: cand.dsp.durationSec,
          activeStartSec: cand.dsp.activeStartSec,
          activeEndSec: cand.dsp.activeEndSec,
          peakDbfs: cand.dsp.peakDbfs,
        },
        filePath,
        offsetSec: seg.offsetSec,
        durationSec: seg.durationSec,
      });
    }
  }
  return clips;
}

function chunkPendingClips(clips: PendingReelClip[]): PendingReelClip[][] {
  const groups: PendingReelClip[][] = [];
  let currentGroup: PendingReelClip[] = [];
  let currentDur = 0;

  for (const clip of clips) {
    if (
      currentGroup.length > 0 &&
      (currentGroup.length >= MAX_ITEMS_PER_BATCH ||
        currentDur + clip.durationSec + SILENCE_GAP_SEC > MAX_BATCH_DURATION_SEC)
    ) {
      groups.push(currentGroup);
      currentGroup = [];
      currentDur = 0;
    }
    currentGroup.push(clip);
    currentDur += clip.durationSec + SILENCE_GAP_SEC;
  }
  if (currentGroup.length > 0) {
    groups.push(currentGroup);
  }
  return groups;
}

/**
 * Automatically builds Pass 1 Audition Reel batch(es) from all valid candidates for a theme.
 * When a theme already has reviewed candidates AND still has unreviewed candidates, prepends
 * dedicated `{PREFIX}-NEW` batch(es) containing ONLY the unreviewed candidates (newest harvest first)
 * so new candidates are never buried inside previously analyzed `B01..BN` batches.
 */
export async function buildPass1AuditionReels(
  gameCode: GameCode,
  candidates: CandidateAudio[],
  resolveCandidatePath: (cand: CandidateAudio) => string,
  reelsDir: string,
  signal?: AbortSignal,
  options: {
    scope?: CurationScope;
    referenceReel?: AuditionReelBatch | null;
  } = {}
): Promise<AuditionReelBatch[]> {
  const theme = GAME_THEME_MAP[gameCode];
  const scope = options.scope ?? 'PREMIUM';
  const referenceReel = options.referenceReel ?? null;
  const validCandidates = candidates.filter((c) => {
    if (c.status === 'error' || c.dsp.isSilent) return false;
    const resolvedClass = inferSourceAuthenticityClass(c.originType, c.sourceClass, c.sourceName);
    // Class C (soundtrack / full song) must NEVER enter Pass-1 audition reels or Neon prompts
    if (resolvedClass === 'C') return false;
    // Reference candidates stay strictly in reference_reel.mp3 unless explicitly promoted (Class A/B only)
    if (c.isReference) {
      return Boolean(c.promotedForFinal) && (resolvedClass === 'A' || resolvedClass === 'B');
    }
    // Anti-slop blocked candidates must NEVER enter Pass-1 audition reels or Neon prompts
    // (Clean Class E candidates DO enter so Pass-1 can evaluate them against reference_reel for E -> D promotion)
    if (
      (c.rejectionReason && /^ANTI-SLOP/i.test(c.rejectionReason)) ||
      evaluateAntiSlop(c.sourceTitle, '', gameCode).blocked
    ) {
      return false;
    }
    return true;
  });
  if (validCandidates.length === 0) {
    return [];
  }

  await fs.mkdir(reelsDir, { recursive: true });
  const batches: AuditionReelBatch[] = [];

  const renderGroupBatch = async (
    group: PendingReelClip[],
    batchId: string,
    useSingleDefaultNames: boolean,
    isUnreviewedOnly: boolean
  ): Promise<AuditionReelBatch> => {
    const reelFilename = useSingleDefaultNames
      ? 'audition_reel.mp3'
      : `audition_reel_${batchId}.mp3`;
    const manifestFilename = useSingleDefaultNames
      ? 'audition_manifest.json'
      : `audition_manifest_${batchId}.json`;
    const promptFilename = useSingleDefaultNames
      ? 'neon_analysis_prompt.txt'
      : `neon_analysis_prompt_${batchId}.txt`;

    const reelPath = path.join(reelsDir, reelFilename);
    const rendered = await renderReelClipsToMp3(group, reelPath, SILENCE_GAP_SEC, signal);

    const promptText = buildPass1NeonPrompt(
      gameCode,
      batchId,
      rendered.entries,
      SILENCE_GAP_SEC,
      {
        scope,
        referenceEntries: referenceReel?.entries ?? [],
      }
    );

    const batch: AuditionReelBatch = {
      batchId,
      pass: 1,
      gameCode,
      scope,
      isUnreviewedOnly: isUnreviewedOnly || undefined,
      reelFilename,
      manifestFilename,
      promptFilename,
      referenceReelFilename: referenceReel?.reelFilename,
      referenceManifestFilename: referenceReel?.manifestFilename,
      referenceEntriesCount: referenceReel?.entries.length ?? 0,
      silenceGapSec: SILENCE_GAP_SEC,
      totalReelDurationSec: rendered.totalReelDurationSec,
      fileSizeBytes: rendered.fileSizeBytes,
      entries: rendered.entries,
      promptText,
      createdAt: new Date().toISOString(),
    };

    await fs.writeFile(
      path.join(reelsDir, manifestFilename),
      JSON.stringify(
        {
          batchId: batch.batchId,
          gameCode: batch.gameCode,
          scope: batch.scope,
          pass: 1,
          isUnreviewedOnly: Boolean(isUnreviewedOnly),
          referenceReelIncluded: Boolean(referenceReel),
          referenceCount: referenceReel?.entries.length ?? 0,
          silenceGapSec: batch.silenceGapSec,
          totalReelDurationSec: batch.totalReelDurationSec,
          entries: batch.entries,
          createdAt: batch.createdAt,
        },
        null,
        2
      ),
      'utf-8'
    );
    await fs.writeFile(path.join(reelsDir, promptFilename), promptText, 'utf-8');
    return batch;
  };

  // 1. Prepend dedicated unreviewed-only `-NEW` batch(es) when the theme already has reviewed items
  const hasReviewed = validCandidates.some(isCandidateReviewed);
  const unreviewedCandidates = validCandidates.filter((c) => !isCandidateReviewed(c));

  if (hasReviewed && unreviewedCandidates.length > 0) {
    // Group newest harvest sessions first (10-minute buckets desc), keeping IDs ascending within each harvest
    const sortedUnreviewed = unreviewedCandidates.slice().sort((a, b) => {
      const bucketA = Math.floor((Date.parse(a.createdAt || '0') || 0) / 600_000);
      const bucketB = Math.floor((Date.parse(b.createdAt || '0') || 0) / 600_000);
      if (bucketA !== bucketB) return bucketB - bucketA;
      return a.id.localeCompare(b.id, undefined, { numeric: true });
    });

    const unreviewedClips = buildPendingClipsForCandidates(sortedUnreviewed, resolveCandidatePath);
    const unreviewedGroups = chunkPendingClips(unreviewedClips);

    for (let uIdx = 0; uIdx < unreviewedGroups.length; uIdx++) {
      const batchId =
        unreviewedGroups.length === 1
          ? `${theme.idPrefix}-NEW`
          : `${theme.idPrefix}-NEW-${String(uIdx + 1).padStart(2, '0')}`;
      const batch = await renderGroupBatch(unreviewedGroups[uIdx], batchId, false, true);
      batches.push(batch);
    }
  }

  // 2. Build full archive batches B01..BN so historical batchIds remain stable
  const allPendingClips = buildPendingClipsForCandidates(validCandidates, resolveCandidatePath);
  const groups = chunkPendingClips(allPendingClips);

  for (let bIdx = 0; bIdx < groups.length; bIdx++) {
    const batchNum = String(bIdx + 1).padStart(2, '0');
    const batchId = `${theme.idPrefix}-B${batchNum}`;
    const useDefault = groups.length === 1 && batches.length === 0;
    const batch = await renderGroupBatch(groups[bIdx], batchId, useDefault, false);
    batches.push(batch);
  }

  return batches;
}

/**
 * Builds the Pass 2 Final Audition Reel from ONLY the mastered final WAV files.
 * Preserves actual mastered relative loudness (micro vs signature) so Pass 2 audits real hierarchy!
 */
export async function buildPass2FinalAuditionReel(
  gameCode: GameCode,
  finals: FinalSoundAsset[],
  resolveMasteredPath: (asset: FinalSoundAsset) => string,
  reelsDir: string,
  signal?: AbortSignal
): Promise<AuditionReelBatch | null> {
  if (finals.length === 0) return null;

  const theme = GAME_THEME_MAP[gameCode];
  const sortedFinals = finals
    .slice()
    .sort((a, b) => a.outputFilename.localeCompare(b.outputFilename));

  const clips: PendingReelClip[] = sortedFinals.map((asset) => ({
    entryTemplate: {
      candidateId: asset.id,
      baseCandidateId: asset.candidateId,
      segmentIndex: 0,
      title: asset.outputFilename,
      originType: asset.originType,
      sourceClass: asset.sourceClass,
      personalUseOnly: asset.personalUseOnly,
      sourceFormat: asset.sourceFormat,
      isPreview: asset.isPreview,
      licenseInfo: asset.licenseInfo,
      licenseVerified: asset.licenseVerified,
      categoryHint: asset.category,
      eventHint: asset.eventId ?? asset.category,
      sourceOffsetSec: 0,
      sourceSegmentDurationSec: asset.verification.measuredDurationSec,
      originalTotalDurationSec: asset.verification.measuredDurationSec,
      activeStartSec: 0,
      activeEndSec: asset.verification.measuredDurationSec,
      peakDbfs: asset.verification.peakDbfs,
    },
    filePath: resolveMasteredPath(asset),
    offsetSec: 0,
    durationSec: asset.verification.measuredDurationSec,
    preserveGain: true, // Preserve real event-class relative loudness hierarchy!
  }));

  await fs.mkdir(reelsDir, { recursive: true });
  const batchId = `${theme.idPrefix}-P2`;
  const reelFilename = 'pass2_audition_reel.mp3';
  const manifestFilename = 'pass2_audition_manifest.json';
  const promptFilename = 'pass2_review_prompt.txt';

  const rendered = await renderReelClipsToMp3(
    clips,
    path.join(reelsDir, reelFilename),
    SILENCE_GAP_SEC,
    signal
  );

  const promptText = buildPass2ReviewPrompt(
    gameCode,
    batchId,
    sortedFinals,
    rendered.entries,
    SILENCE_GAP_SEC
  );

  const batch: AuditionReelBatch = {
    batchId,
    pass: 2,
    gameCode,
    reelFilename,
    manifestFilename,
    promptFilename,
    silenceGapSec: SILENCE_GAP_SEC,
    totalReelDurationSec: rendered.totalReelDurationSec,
    fileSizeBytes: rendered.fileSizeBytes,
    entries: rendered.entries,
    promptText,
    createdAt: new Date().toISOString(),
  };

  await fs.writeFile(
    path.join(reelsDir, manifestFilename),
    JSON.stringify(
      {
        batchId: batch.batchId,
        gameCode: batch.gameCode,
        pass: 2,
        silenceGapSec: batch.silenceGapSec,
        totalReelDurationSec: batch.totalReelDurationSec,
        entries: batch.entries,
        createdAt: batch.createdAt,
      },
      null,
      2
    ),
    'utf-8'
  );
  await fs.writeFile(path.join(reelsDir, promptFilename), promptText, 'utf-8');

  return batch;
}

/**
 * Builds an Interaction Stress Reel simulating real repeated Flow usage
 * (e.g., 10x select/click, 5x tab, toggle on/off, slider steps, open/close, save, theme switch, start, end)
 * while preserving exact mastered relative loudness so Gemini Playground can audit fatigue & hierarchy.
 */
export async function buildInteractionStressReel(
  gameCode: GameCode,
  finals: FinalSoundAsset[],
  resolveMasteredPath: (asset: FinalSoundAsset) => string,
  reelsDir: string,
  signal?: AbortSignal
): Promise<AuditionReelBatch | null> {
  if (finals.length === 0) return null;

  const theme = GAME_THEME_MAP[gameCode];
  const byEvent = new Map<SoundEventId, FinalSoundAsset>();
  for (const f of finals) {
    const ev = f.eventId ?? f.category;
    if (!byEvent.has(ev)) {
      byEvent.set(ev, f);
    }
  }

  const pick = (preferred: SoundEventId[]): FinalSoundAsset | undefined => {
    for (const id of preferred) {
      const found = byEvent.get(id);
      if (found) return found;
    }
    return undefined;
  };

  const sequencePlan: Array<{
    label: string;
    asset?: FinalSoundAsset;
    repeat: number;
    gapSec: number;
  }> = [
    { label: '10× Seçim / Tıklama Tekrarı', asset: pick(['ui_select', 'ui_click', 'start']), repeat: 10, gapSec: 0.24 },
    { label: '5× Sekme Geçişi', asset: pick(['ui_tab', 'ui_click']), repeat: 5, gapSec: 0.28 },
    { label: 'Anahtar Aç/Kapat (2×)', asset: pick(['ui_toggle_on']), repeat: 2, gapSec: 0.35 },
    { label: 'Anahtar Kapat (2×)', asset: pick(['ui_toggle_off']), repeat: 2, gapSec: 0.35 },
    { label: '5× Kaydırıcı Adımı', asset: pick(['ui_slider']), repeat: 5, gapSec: 0.14 },
    { label: 'Panel Açılış & Kapanış', asset: pick(['ui_open']), repeat: 1, gapSec: 0.4 },
    { label: 'Panel Kapanış', asset: pick(['ui_close']), repeat: 1, gapSec: 0.45 },
    { label: 'Kaydetme Onayı', asset: pick(['ui_save']), repeat: 1, gapSec: 0.5 },
    { label: 'Tema Değişimi İmzası', asset: pick(['theme_switch']), repeat: 1, gapSec: 0.7 },
    { label: 'Odak Başlangıcı (Start)', asset: pick(['start']), repeat: 1, gapSec: 0.85 },
    { label: 'Odak Tamamlandı (End)', asset: pick(['end']), repeat: 1, gapSec: 0.8 },
  ];

  const clips: PendingReelClip[] = [];
  const timelineSummary: string[] = [];

  for (const step of sequencePlan) {
    if (!step.asset) continue;
    const ev = step.asset.eventId ?? step.asset.category;
    timelineSummary.push(
      `${step.label} → ${step.asset.outputFilename} (${ev}, ${step.repeat}×, aralık ${step.gapSec}s, seviye ${step.asset.relativeGainDb ?? 0} dB)`
    );
    for (let r = 0; r < step.repeat; r++) {
      clips.push({
        entryTemplate: {
          candidateId: `${step.asset.id}_R${r + 1}`,
          baseCandidateId: step.asset.candidateId,
          segmentIndex: r,
          title: `${step.label} (${step.asset.outputFilename})`,
          originType: step.asset.originType,
          sourceClass: step.asset.sourceClass,
          personalUseOnly: step.asset.personalUseOnly,
          sourceFormat: step.asset.sourceFormat,
          isPreview: step.asset.isPreview,
          licenseInfo: step.asset.licenseInfo,
          licenseVerified: step.asset.licenseVerified,
          categoryHint: step.asset.category,
          eventHint: ev,
          sourceOffsetSec: 0,
          sourceSegmentDurationSec: step.asset.verification.measuredDurationSec,
          originalTotalDurationSec: step.asset.verification.measuredDurationSec,
          activeStartSec: 0,
          activeEndSec: step.asset.verification.measuredDurationSec,
          peakDbfs: step.asset.verification.peakDbfs,
        },
        filePath: resolveMasteredPath(step.asset),
        offsetSec: 0,
        durationSec: step.asset.verification.measuredDurationSec,
        preserveGain: true,
        gapAfterSec: r === step.repeat - 1 ? 0.65 : step.gapSec,
      });
    }
  }

  if (clips.length === 0) return null;

  await fs.mkdir(reelsDir, { recursive: true });
  const batchId = `${theme.idPrefix}-STRESS`;
  const reelFilename = 'interaction_stress_reel.mp3';
  const manifestFilename = 'stress_manifest.json';
  const promptFilename = 'stress_review_prompt.txt';

  const rendered = await renderReelClipsToMp3(
    clips,
    path.join(reelsDir, reelFilename),
    0.35,
    signal
  );

  const promptText = buildStressReelReviewPrompt(gameCode, batchId, timelineSummary);

  const batch: AuditionReelBatch = {
    batchId,
    pass: 'stress',
    gameCode,
    reelFilename,
    manifestFilename,
    promptFilename,
    silenceGapSec: 0.35,
    totalReelDurationSec: rendered.totalReelDurationSec,
    fileSizeBytes: rendered.fileSizeBytes,
    entries: rendered.entries,
    promptText,
    createdAt: new Date().toISOString(),
  };

  await fs.writeFile(
    path.join(reelsDir, manifestFilename),
    JSON.stringify(
      {
        batchId: batch.batchId,
        pass: 'stress',
        gameCode: batch.gameCode,
        timelineSummary,
        totalReelDurationSec: batch.totalReelDurationSec,
        entriesCount: batch.entries.length,
        createdAt: batch.createdAt,
      },
      null,
      2
    ),
    'utf-8'
  );
  await fs.writeFile(path.join(reelsDir, promptFilename), promptText, 'utf-8');

  return batch;
}

/**
 * Packages the files needed for Gemini Playground into a single one-click ZIP:
 * - Pass 1: audition_reel.mp3 + audition_manifest.json + neon_analysis_prompt.txt (+ reference_reel.mp3 & reference_manifest.json if verified references exist!)
 * - Pass 2: pass2_audition_reel.mp3 + pass2_manifest.json + pass2_review_prompt.txt
 * - Stress: interaction_stress_reel.mp3 + stress_manifest.json + stress_review_prompt.txt
 */
export async function buildAuditionBundleZip(
  batch: AuditionReelBatch,
  reelsDir: string
): Promise<Buffer> {
  const zip = new AdmZip();
  const mp3Data = await fs.readFile(path.join(reelsDir, batch.reelFilename));
  const manifestJson = JSON.stringify(
    {
      batchId: batch.batchId,
      pass: batch.pass,
      gameCode: batch.gameCode,
      scope: batch.scope,
      silenceGapSec: batch.silenceGapSec,
      totalReelDurationSec: batch.totalReelDurationSec,
      entries: batch.entries,
      createdAt: batch.createdAt,
    },
    null,
    2
  );

  const zipMp3Name =
    batch.pass === 1
      ? 'audition_reel.mp3'
      : batch.pass === 2
      ? 'pass2_audition_reel.mp3'
      : batch.pass === 'stress'
      ? 'interaction_stress_reel.mp3'
      : 'reference_reel.mp3';
  const zipManifestName =
    batch.pass === 1
      ? 'audition_manifest.json'
      : batch.pass === 2
      ? 'pass2_manifest.json'
      : batch.pass === 'stress'
      ? 'stress_manifest.json'
      : 'reference_manifest.json';
  const zipPromptName =
    batch.pass === 1
      ? 'neon_analysis_prompt.txt'
      : batch.pass === 2
      ? 'pass2_review_prompt.txt'
      : batch.pass === 'stress'
      ? 'stress_review_prompt.txt'
      : 'reference_notes.txt';

  zip.addFile(zipMp3Name, mp3Data);
  zip.addFile(zipManifestName, Buffer.from(manifestJson, 'utf-8'));
  zip.addFile(zipPromptName, Buffer.from(batch.promptText, 'utf-8'));

  // Automatically bundle reference_reel.mp3 & reference_manifest.json alongside Pass 1 Candidate Reel!
  if (batch.pass === 1 && batch.referenceReelFilename) {
    const refMp3Path = path.join(reelsDir, batch.referenceReelFilename);
    const refMp3 = await fs.readFile(refMp3Path).catch(() => null);
    if (refMp3) {
      zip.addFile('reference_reel.mp3', refMp3);
    }
    if (batch.referenceManifestFilename) {
      const refManPath = path.join(reelsDir, batch.referenceManifestFilename);
      const refMan = await fs.readFile(refManPath).catch(() => null);
      if (refMan) {
        zip.addFile('reference_manifest.json', refMan);
      }
    }
  }

  return zip.toBuffer();
}
