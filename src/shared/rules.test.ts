import { resolveConfinedPath } from '../server/fileTools';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  MAX_MICRO_INTERACTION_OBJECTS,
  evaluateCandidateForAutoCurator,
  planThemeAutoCuration,
} from './autoCurator';
import {
  allocateNextCandidateId,
  allocateNextReferenceId,
  areOpposingEvents,
  classifyCandidateCatalogSection,
  classifySeriesGameMatch,
  computeEffectiveClassBalance,
  computeOverlappingWindows,
  computeV3WeightedScore,
  detectAudioMagicBytes,
  detectVocalStatus,
  evaluateAutoSelectEligibility,
  evaluateBackupStatus,
  evaluatePaperOrganicKeywords,
  findDuplicateFinalAssignments,
  evaluateDurationFit,
  evaluateDurationWindowStatus,
  evaluateEventDurationFit,
  extractMaxCandidateNumber,
  formatEventFilename,
  formatEventZipRelativePath,
  formatOutputFilename,
  formatZipRelativePath,
  getRelativeGainForEvent,
  inferSourceAuthenticityClass,
  isKenneyDigitalPack,
  isSoundtrackSliceAllowed,
  isStockOrGuitarStyleCandidate,
  isUnverifiedPersonalOriginalAllowed,
  resolveCandidateReliability,
  resolvePersonalUseOnly,
  resolveThemeSourceRole,
  sanitizeFilename,
  shouldPreferFullJingleForEvent,
  validateExternalAudioUrl,
  verifyOfficialOstProvenance,
} from './rules';
import {
  SIGNATURE_OST_EVENTS,
  SOUND_DICTIONARY,
  compareCandidatesForEvent,
  evaluateMatrixCandidateFit,
  evaluateNegativeOutcomeMismatch,
  evaluatePromoTrackMismatch,
  evaluateSemanticEventMismatch,
  getEventTargetThreshold,
  getQueryTermsForThemeScan,
  inferMatchingEventsForCandidate,
  scoreCandidateSuggestion,
} from './soundDictionary';
import { filterRegisteredRehydrationBlobs } from '../client/indexedDbStore';
import {
  buildExternalResearchPrompt,
  buildPass1NeonPrompt,
  buildPass2ReviewPrompt,
  buildStressReelReviewPrompt,
  extractJsonFromText,
  validatePass1NeonJson,
  validatePass2ReviewJson,
} from './neonProtocol';
import {
  CALM_ALLOWED_EVENT_IDS,
  CORE_SOUND_EVENTS,
  CURATION_SCOPES,
  DEFAULT_EXCLUSIVE_CORE_LOCK_MS,
  EXTENDED_SOUND_EVENTS,
  FLOW_PLAYBACK_PROFILES,
  SOUND_EVENT_ALIAS_MAP,
  SOUND_EVENT_GROUPS,
  SOUND_EVENT_MAP,
  getAllowedEventIdsForProfile,
  getScopeEvents,
  isValidSoundEventId,
  resolveManifestCategory,
} from './taxonomy';
import type { AuditionReelBatch, FinalSoundAsset } from './types';

test('allocateNextCandidateId & allocateNextReferenceId assign sequential prefixed IDs', () => {
  assert.equal(allocateNextCandidateId('cyberpunk', []), 'CP001');
  assert.equal(allocateNextCandidateId('cyberpunk', ['CP001', 'CP002']), 'CP003');
  assert.equal(allocateNextCandidateId('gta6', ['GT009']), 'GT010');
  assert.equal(allocateNextCandidateId('paper', []), 'PP001');
  assert.equal(allocateNextReferenceId([]), 'REF001');
  assert.equal(allocateNextReferenceId(['REF001', 'REF004']), 'REF005');
});

test('evaluateDurationFit & evaluateEventDurationFit treat ranges as design targets (never chopping upper tails) and enforce KAYNAK_KISA only on non-micro short sources', () => {
  const idealStart = evaluateDurationFit('start', 0.1, 2.2, 4.0);
  assert.equal(idealStart.withinPreferred, true);
  assert.equal(idealStart.deviationReason, undefined);
  assert.equal(idealStart.reviewStatus, 'OK');

  // Natural decay past 5.0s for `end` MUST NOT be chopped!
  const longDecayEnd = evaluateDurationFit(
    'end',
    0.0,
    5.6,
    6.2,
    'Armonik synth çözülmesi 5.6 saniyede doğal olarak sönümleniyor.'
  );
  assert.equal(longDecayEnd.clampedEndSec, 5.6);
  assert.equal(longDecayEnd.durationSec, 5.6);
  assert.equal(longDecayEnd.withinPreferred, false);
  assert.equal(longDecayEnd.withinHardBounds, true);
  assert.equal(longDecayEnd.sourceTooShort, undefined);
  assert.ok(longDecayEnd.deviationReason?.includes('Armonik synth çözülmesi'));

  // Micro events: 100-300 ms (slider/hover 40-120 ms), short micro is NEVER flagged KAYNAK_KISA
  const microClick = evaluateEventDurationFit('ui_click', 0.01, 0.16, 0.25);
  assert.equal(microClick.withinPreferred, true);
  assert.equal(microClick.withinHardBounds, true);

  const shortMicroClick = evaluateEventDurationFit('ui_click', 0.0, 0.06, 0.06);
  assert.equal(shortMicroClick.sourceTooShort, undefined);
  assert.equal(shortMicroClick.qualityTag, undefined);
  assert.equal(shortMicroClick.reviewStatus, 'OK');

  const microSlider = evaluateEventDurationFit('ui_slider', 0.0, 0.085, 0.2);
  assert.equal(microSlider.withinPreferred, true);

  // Non-micro short source (e.g. ui_select 134 ms < 200 ms) -> KAYNAK_KISA + NEEDS_REVIEW
  const shortInteraction = evaluateEventDurationFit('ui_select', 0.0, 0.134, 0.134);
  assert.equal(shortInteraction.sourceTooShort, true);
  assert.equal(shortInteraction.qualityTag, 'KAYNAK_KISA');
  assert.equal(shortInteraction.reviewStatus, 'NEEDS_REVIEW');
  assert.ok(shortInteraction.deviationReason?.includes('KAYNAK_KISA'));
});

test('computeOverlappingWindows splits long tracks while preserving original timeline offsets', () => {
  const windows = computeOverlappingWindows(26, 12, 2, 4);
  assert.equal(windows.length, 3);
  assert.deepEqual(
    windows.map((w) => w.offsetSec),
    [0, 10, 20]
  );
  assert.equal(windows[2].durationSec, 6);
});

test('validatePass1NeonJson enforces V3 schema, blocks sourceClass E, rejects wrong themeId, fabricated referenceIds, invalid eventId, and bad timestamps', () => {
  const batch: AuditionReelBatch = {
    batchId: 'CP-B01',
    pass: 1,
    gameCode: 'cyberpunk',
    scope: 'PREMIUM',
    reelFilename: 'audition_reel.mp3',
    manifestFilename: 'audition_manifest.json',
    promptFilename: 'neon_analysis_prompt.txt',
    silenceGapSec: 1.0,
    totalReelDurationSec: 6.5,
    fileSizeBytes: 50000,
    entries: [
      {
        candidateId: 'CP001',
        baseCandidateId: 'CP001',
        segmentIndex: 0,
        title: 'Kiroshi HUD Click',
        originType: 'licensed_alternative',
        sourceClass: 'D',
        licenseInfo: 'Creative Commons 0',
        licenseVerified: true,
        categoryHint: 'start',
        eventHint: 'ui_click',
        reelStartSec: 0,
        reelEndSec: 2.0,
        sourceOffsetSec: 0,
        sourceSegmentDurationSec: 2.0,
        originalTotalDurationSec: 2.0,
        activeStartSec: 0.05,
        activeEndSec: 1.5,
        peakDbfs: -3.2,
      },
      {
        candidateId: 'CP002',
        baseCandidateId: 'CP002',
        segmentIndex: 0,
        title: 'Analog Synth Resolve',
        originType: 'licensed_alternative',
        sourceClass: 'D',
        licenseInfo: 'Attribution',
        licenseVerified: true,
        categoryHint: 'end',
        eventHint: 'end',
        reelStartSec: 3.0,
        reelEndSec: 6.5,
        sourceOffsetSec: 0,
        sourceSegmentDurationSec: 3.5,
        originalTotalDurationSec: 3.5,
        activeStartSec: 0.1,
        activeEndSec: 3.0,
        peakDbfs: -4.1,
      },
    ],
    promptText: '',
    createdAt: new Date().toISOString(),
  };

  const durations = new Map<string, number>([
    ['CP001', 2.0],
    ['CP002', 3.5],
  ]);

  // 1. Invalid JSON syntax
  const badSyntax = validatePass1NeonJson('{broken json', 'cyberpunk', [batch], durations);
  assert.equal(badSyntax.valid, false);
  assert.ok(badSyntax.correctionPrompt?.includes('CP001'));

  // 2. Wrong themeId rejection
  const wrongTheme = validatePass1NeonJson(
    JSON.stringify({
      batchId: 'CP-B01',
      themeId: 'gta6',
      selections: [
        {
          candidateId: 'CP001',
          themeId: 'gta6',
          eventId: 'start',
          sourceStartSec: 0.05,
          sourceEndSec: 0.75,
          score: 88,
          confidence: 0.9,
          aestheticReason: 'Yanlış tema.',
        },
      ],
    }),
    'cyberpunk',
    [batch],
    durations
  );
  assert.equal(wrongTheme.valid, false);
  assert.ok(wrongTheme.issues.some((i) => i.field === 'themeId'));

  // 3. Hallucinated / fake candidate ID
  const fakeIdRes = validatePass1NeonJson(
    JSON.stringify({
      batchId: 'CP-B01',
      themeId: 'cyberpunk',
      selections: [
        {
          candidateId: 'CP999',
          themeId: 'cyberpunk',
          category: 'start',
          sourceStartSec: 0.1,
          sourceEndSec: 0.8,
          score: 90,
          confidence: 0.9,
          aestheticReason: 'Uydurma aday.',
          suggestedFadeInMs: 8,
          suggestedFadeOutMs: 60,
          alternativeCandidates: [],
        },
      ],
    }),
    'cyberpunk',
    [batch],
    durations
  );
  assert.equal(fakeIdRes.valid, false);
  assert.ok(fakeIdRes.issues.some((i) => i.message.includes('CP999')));
  assert.ok(fakeIdRes.correctionPrompt?.includes('CP001'));

  // 4. Invalid eventId rejection
  const badEventRes = validatePass1NeonJson(
    JSON.stringify({
      batchId: 'CP-B01',
      themeId: 'cyberpunk',
      selections: [
        {
          candidateId: 'CP001',
          themeId: 'cyberpunk',
          eventId: 'laser_gun_9000',
          sourceStartSec: 0.1,
          sourceEndSec: 0.6,
          score: 80,
          confidence: 0.8,
          aestheticReason: 'Geçersiz olay kimliği.',
        },
      ],
    }),
    'cyberpunk',
    [batch],
    durations
  );
  assert.equal(badEventRes.valid, false);
  assert.ok(badEventRes.issues.some((i) => i.field.includes('eventId')));

  // 5. Strict Quality Gate: sourceClass 'E' (generic atmospheric) MUST NOT be accepted into finals
  const classERes = validatePass1NeonJson(
    JSON.stringify({
      batchId: 'CP-B01',
      themeId: 'cyberpunk',
      selections: [
        {
          candidateId: 'CP001',
          themeId: 'cyberpunk',
          eventId: 'ui_select',
          sourceClass: 'E',
          decision: 'ACCEPT',
          sourceStartSec: 0.05,
          sourceEndSec: 0.25,
          score: 70,
          confidence: 0.75,
          aestheticReason: 'Jenerik sci-fi ses.',
        },
      ],
    }),
    'cyberpunk',
    [batch],
    durations
  );
  assert.equal(classERes.valid, false);
  assert.ok(classERes.issues.some((i) => i.field.includes('sourceClass')));

  // 6. Missing/fabricated referenceIds rejection when empty or non-matching
  const emptyRefSet = new Set<string>();
  const fakeRefWhenEmpty = validatePass1NeonJson(
    JSON.stringify({
      batchId: 'CP-B01',
      themeId: 'cyberpunk',
      selections: [
        {
          candidateId: 'CP001',
          themeId: 'cyberpunk',
          eventId: 'ui_select',
          sourceClass: 'D',
          referenceIds: ['REF999'],
          sourceStartSec: 0.05,
          sourceEndSec: 0.22,
          score: 85,
          confidence: 0.85,
          aestheticReason: 'Uydurma referans kimliği.',
        },
      ],
    }),
    'cyberpunk',
    [batch],
    durations,
    emptyRefSet
  );
  assert.equal(fakeRefWhenEmpty.valid, false);
  assert.ok(fakeRefWhenEmpty.issues.some((i) => i.field.includes('referenceIds')));

  const populatedRefSet = new Set<string>(['REF001']);
  const badRefId = validatePass1NeonJson(
    JSON.stringify({
      batchId: 'CP-B01',
      themeId: 'cyberpunk',
      selections: [
        {
          candidateId: 'CP001',
          themeId: 'cyberpunk',
          eventId: 'ui_select',
          sourceClass: 'D',
          referenceIds: ['REF002'],
          sourceStartSec: 0.05,
          sourceEndSec: 0.22,
          score: 85,
          confidence: 0.85,
          aestheticReason: 'Olmayan REF002.',
        },
      ],
    }),
    'cyberpunk',
    [batch],
    durations,
    populatedRefSet
  );
  assert.equal(badRefId.valid, false);
  assert.ok(badRefId.issues.some((i) => i.message.includes('REF002')));

  // 7. Negative duration (end <= start)
  const negDurRes = validatePass1NeonJson(
    JSON.stringify({
      batchId: 'CP-B01',
      themeId: 'cyberpunk',
      selections: [
        {
          candidateId: 'CP001',
          themeId: 'cyberpunk',
          category: 'start',
          sourceStartSec: 1.2,
          sourceEndSec: 0.8,
          score: 85,
          confidence: 0.88,
          aestheticReason: 'Ters zaman damgası.',
          suggestedFadeInMs: 8,
          suggestedFadeOutMs: 60,
          alternativeCandidates: [],
        },
      ],
    }),
    'cyberpunk',
    [batch],
    durations
  );
  assert.equal(negDurRes.valid, false);
  assert.ok(negDurRes.issues.some((i) => i.field.includes('sourceEndSec')));

  // 8. Out-of-bounds timestamp (exceeds 2.0s original duration)
  const oobRes = validatePass1NeonJson(
    JSON.stringify({
      batchId: 'CP-B01',
      themeId: 'cyberpunk',
      selections: [
        {
          candidateId: 'CP001',
          themeId: 'cyberpunk',
          category: 'start',
          sourceStartSec: 0.2,
          sourceEndSec: 5.5,
          score: 85,
          confidence: 0.88,
          aestheticReason: 'Sınır dışı zaman damgası.',
          suggestedFadeInMs: 8,
          suggestedFadeOutMs: 60,
          alternativeCandidates: [],
        },
      ],
    }),
    'cyberpunk',
    [batch],
    durations
  );
  assert.equal(oobRes.valid, false);
  assert.ok(oobRes.issues.some((i) => i.message.includes('aşıyor')));

  // 9. Valid V2 backward-compatible JSON response (fenced)
  const validV2Res = validatePass1NeonJson(
    '```json\n' +
      JSON.stringify({
        batchId: 'CP-B01',
        themeId: 'cyberpunk',
        selections: [
          {
            candidateId: 'CP001',
            themeId: 'cyberpunk',
            category: 'start',
            sourceStartSec: 0.05,
            sourceEndSec: 0.8,
            score: 91,
            confidence: 0.93,
            aestheticReason: 'Net futuristik teknolojik aktivasyon.',
            suggestedFadeInMs: 10,
            suggestedFadeOutMs: 75,
            alternativeCandidates: ['CP002'],
          },
        ],
      }) +
      '\n```',
    'cyberpunk',
    [batch],
    durations
  );
  assert.equal(validV2Res.valid, true);
  assert.equal(validV2Res.parsed?.selections.length, 1);
  assert.equal(validV2Res.parsed?.selections[0].eventId, 'start');

  // 10. Valid V3 multi-event JSON import (ui_click, ui_select, pause, theme_switch) with 5-axis scoring & valid REF001
  const validV3Res = validatePass1NeonJson(
    JSON.stringify({
      batchId: 'CP-B01',
      themeId: 'cyberpunk',
      scope: 'PREMIUM',
      selections: [
        {
          candidateId: 'CP001',
          themeId: 'cyberpunk',
          eventId: 'ui_click',
          sourceClass: 'D',
          referenceIds: ['REF001'],
          identityScore: 90,
          familyCoherenceScore: 88,
          functionalScore: 92,
          fatigueScore: 95,
          technicalScore: 90,
          confidence: 0.92,
          sourceStartSec: 0.05,
          sourceEndSec: 0.13,
          decision: 'ACCEPT',
          aestheticReason: 'Kiroshi optik mikro tıkı, sıfır yorgunluk.',
        },
        {
          candidateId: 'CP001',
          themeId: 'cyberpunk',
          eventId: 'ui_select',
          sourceClass: 'D',
          referenceIds: ['REF001'],
          overallScore: 89,
          confidence: 0.9,
          sourceStartSec: 0.05,
          sourceEndSec: 0.21,
          decision: 'ACCEPT',
          aestheticReason: 'Net menü onay tınısı.',
        },
        {
          candidateId: 'CP002',
          themeId: 'cyberpunk',
          eventId: 'pause',
          sourceClass: 'D',
          referenceIds: ['REF001'],
          overallScore: 86,
          confidence: 0.87,
          sourceStartSec: 0.1,
          sourceEndSec: 0.42,
          decision: 'ACCEPT',
          aestheticReason: 'Sakin odak duraklatma.',
        },
        {
          candidateId: 'CP002',
          themeId: 'cyberpunk',
          eventId: 'theme_switch',
          sourceClass: 'D',
          referenceIds: ['REF001'],
          overallScore: 91,
          confidence: 0.91,
          sourceStartSec: 0.1,
          sourceEndSec: 0.95,
          decision: 'ACCEPT',
          aestheticReason: 'Cyberpunk tema geçiş mührü.',
        },
      ],
    }),
    'cyberpunk',
    [batch],
    durations,
    populatedRefSet
  );
  assert.equal(validV3Res.valid, true, validV3Res.issues.map((i) => i.message).join('; '));
  assert.equal(validV3Res.parsed?.selections.length, 4);
  assert.equal(validV3Res.parsed?.selections[0].eventId, 'ui_click');
  assert.equal(validV3Res.parsed?.selections[0].score, 90.8);
});

test('validatePass2ReviewJson validates finalId, revise_trim bounds, and replacementCandidateId', () => {
  const mockFinal = {
    id: 'CP_F01',
    candidateId: 'CP001',
    outputFilename: 'cyberpunk_start_01.wav',
  } as FinalSoundAsset;
  const durations = new Map<string, number>([
    ['CP001', 2.0],
    ['CP002', 3.0],
  ]);

  const badFinalId = validatePass2ReviewJson(
    JSON.stringify({
      batchId: 'CP-P2',
      themeId: 'cyberpunk',
      reviews: [{ finalId: 'CP_F99', decision: 'approve', reviewReason: 'Fake final' }],
    }),
    'cyberpunk',
    null,
    [mockFinal],
    durations
  );
  assert.equal(badFinalId.valid, false);

  const validReview = validatePass2ReviewJson(
    JSON.stringify({
      batchId: 'CP-P2',
      themeId: 'cyberpunk',
      reviews: [
        {
          finalId: 'CP_F01',
          naturalStart: true,
          naturalEnd: true,
          abruptCutFeel: false,
          fitsGameAtmosphere: true,
          fatiguingOnRepeat: false,
          fitsTargetFunction: true,
          decision: 'revise_trim',
          revisedStartSec: 0.06,
          revisedEndSec: 0.82,
          reviewReason: 'Bitişi biraz uzatıldı.',
        },
      ],
    }),
    'cyberpunk',
    null,
    [mockFinal],
    durations
  );
  assert.equal(validReview.valid, true);
});

test('detectAudioMagicBytes rejects HTML, JSON, ZIP, and tiny buffers while recognizing real audio headers', () => {
  assert.equal(detectAudioMagicBytes(Buffer.from('<!DOCTYPE html><html>404</html>')).valid, false);
  assert.equal(detectAudioMagicBytes(Buffer.from('<html><body>Login</body></html>')).detectedFormat, 'html');
  assert.equal(detectAudioMagicBytes(Buffer.from('{"error":"not found"}')).detectedFormat, 'json');
  assert.equal(detectAudioMagicBytes(Buffer.from('PK\x03\x04\x14\x00\x00\x00\x00\x00\x00\x00')).detectedFormat, 'zip');
  assert.equal(detectAudioMagicBytes(Buffer.from('tiny')).valid, false);

  const oggBuf = Buffer.alloc(32);
  oggBuf.write('OggS', 0, 'ascii');
  assert.equal(detectAudioMagicBytes(oggBuf).valid, true);
  assert.equal(detectAudioMagicBytes(oggBuf).detectedFormat, 'ogg');

  const wavBuf = Buffer.alloc(32);
  wavBuf.write('RIFF', 0, 'ascii');
  wavBuf.write('WAVE', 8, 'ascii');
  assert.equal(detectAudioMagicBytes(wavBuf).valid, true);
  assert.equal(detectAudioMagicBytes(wavBuf).detectedFormat, 'wav');

  const mp3Buf = Buffer.alloc(32);
  mp3Buf.write('ID3', 0, 'ascii');
  assert.equal(detectAudioMagicBytes(mp3Buf).valid, true);
  assert.equal(detectAudioMagicBytes(mp3Buf).detectedFormat, 'mp3');
});

test('V3 prompts, weighted scoring, provenance class inference, and 35-event filenames work accurately', () => {
  const researchPrompt = buildExternalResearchPrompt('cyberpunk', 'PREMIUM');
  assert.ok(researchPrompt.includes('Cyberpunk 2077'));
  assert.ok(researchPrompt.includes('Search Grounding AÇIK'));
  assert.ok(researchPrompt.includes('sounddb.zhincore.eu'));

  const pass1Prompt = buildPass1NeonPrompt('cyberpunk', 'CP-B01', [], 1.0, { scope: 'PREMIUM' });
  assert.ok(pass1Prompt.includes('audition_reel.mp3'));
  assert.ok(pass1Prompt.includes('Code Execution (Kod Çalıştırma) KAPALI'));
  assert.ok(pass1Prompt.includes('UNVERIFIED_IDENTITY'));
  assert.ok(pass1Prompt.includes('Sesin doğal kuyruğu kesilmiş mi, bitiş yapay mı hissediliyor?'));
  assert.ok(pass1Prompt.includes('"tailCutDetected"'));
  assert.ok(pass1Prompt.includes('ÜST SINIR DEĞİL'));

  const staleDurationPattern =
    /(0\.5[–-]0\.[89]|1\.[234][–-]2\.[01]|1\.2[–-]1\.9|30[–-]1[34]0 ms|40[–-]150 ms|50[–-]180 ms)/;
  for (const gc of ['cyberpunk', 'gta6', 'rdr2', 'witcher3', 'eldenring', 'ds2'] as const) {
    const p = buildPass1NeonPrompt(gc, `${gc.toUpperCase()}-B01`, [], 1.0, { scope: 'PREMIUM' });
    assert.equal(
      staleDurationPattern.test(p),
      false,
      `Stale duration found in Pass 1 prompt for ${gc}`
    );
    assert.ok(p.includes('100–300 ms'), `Expected 100–300 ms in ${gc} prompt`);
    assert.ok(p.includes('1.5–3.0 s'), `Expected 1.5–3.0 s in ${gc} prompt`);
    assert.ok(p.includes('3.0–5.0 s'), `Expected 3.0–5.0 s in ${gc} prompt`);
  }

  const pass2Prompt = buildPass2ReviewPrompt('cyberpunk', 'CP-P2', [], [], 1.0);
  assert.ok(pass2Prompt.includes('Sesin doğal kuyruğu kesilmiş mi, bitiş yapay mı hissediliyor?'));
  assert.ok(pass2Prompt.includes('"tailCutDetected"'));

  const score = computeV3WeightedScore({
    identityScore: 90,
    familyCoherenceScore: 85,
    functionalScore: 92,
    fatigueScore: 94,
    technicalScore: 88,
  });
  assert.equal(score, 89.8);
  assert.equal(inferSourceAuthenticityClass('original_game'), 'A');
  assert.equal(inferSourceAuthenticityClass('licensed_alternative', undefined, 'LaSonotheque (CC0)'), 'D');
  assert.equal(getRelativeGainForEvent('ui_click'), -17);
  assert.equal(getRelativeGainForEvent('ui_select'), -11);
  assert.equal(getRelativeGainForEvent('pause'), -6);
  assert.equal(getRelativeGainForEvent('start'), 0);

  assert.equal(extractJsonFromText('Here is JSON:\n```json\n{"ok":true}\n```'), '{"ok":true}');
  assert.equal(formatOutputFilename('gta6', 'start', 1), 'gta6_start_01.wav');
  assert.equal(formatOutputFilename('cyberpunk', 'end', 3), 'cyberpunk_end_03.wav');
  assert.equal(formatZipRelativePath('cyberpunk', 'start', 2), 'cyberpunk/cyberpunk_start_02.wav');
  assert.equal(formatEventFilename('cyberpunk', 'ui_select', 1), 'cyberpunk_ui_select_01.wav');
  assert.equal(formatEventZipRelativePath('paper', 'theme_switch', 1), 'paper/paper_theme_switch_01.wav');
});

test('validateExternalAudioUrl blocks SSRF private/loopback hosts, non-HTTPS schemes, and unlisted domains', () => {
  assert.equal(validateExternalAudioUrl('http://freesound.org/').valid, false);
  assert.equal(validateExternalAudioUrl('https://127.0.0.1/audio.wav').valid, false);
  assert.equal(validateExternalAudioUrl('https://169.254.169.254/latest/meta-data').valid, false);
  assert.equal(validateExternalAudioUrl('https://10.0.0.1/internal.wav').valid, false);
  assert.equal(validateExternalAudioUrl('https://evil.example.com/a.mp3').valid, false);
  assert.equal(
    validateExternalAudioUrl('https://cdn.freesound.org/previews/878/878436_19476164-hq.mp3')
      .valid,
    true
  );
  assert.equal(validateExternalAudioUrl('https://static.zhincore.eu/cp/sfx/123.ogg').valid, true);
  assert.equal(validateExternalAudioUrl('https://lasonotheque.org/UPLOAD/mp3/0164.mp3').valid, true);
  assert.equal(validateExternalAudioUrl('https://six.mics.dev/sounds').valid, true);
  assert.equal(
    validateExternalAudioUrl('https://www.myinstants.com/media/sounds/elden-ring-grace.mp3').valid,
    true
  );
  assert.equal(
    validateExternalAudioUrl(
      'https://archive.org/download/dhv-magellan-horn-jingle-sounds/01_DHVMagellanHorn_Original.mp3'
    ).valid,
    true
  );
});

test('resolveConfinedPath blocks directory traversal attempts', () => {
  const base = path.resolve('/tmp/flow-curator-base');
  const ok = resolveConfinedPath(base, 'cyberpunk_start_01.wav');
  assert.ok(ok.startsWith(base + path.sep));
  assert.throws(() => resolveConfinedPath(base, '../../etc/passwd'));
});

test('Group D extended optional events live in COMPLETE scope without altering Core 35 and map to semantic manifest categories', () => {
  const expectedExtended = [
    'last_10s_warning',
    'long_break',
    'cycle_complete',
    'task_add',
    'task_complete',
    'task_delete',
    'achievement',
    'level_up',
    'streak',
  ] as const;

  assert.equal(CORE_SOUND_EVENTS.length, 35);
  assert.equal(EXTENDED_SOUND_EVENTS.length, 9);
  assert.deepEqual(
    EXTENDED_SOUND_EVENTS.map((e) => e.id),
    expectedExtended
  );
  assert.ok(SOUND_EVENT_GROUPS.some((g) => g.id === 'extended'));

  // Core 35 scope metrics remain untouched
  assert.equal(CURATION_SCOPES.COMPLETE.eventIds.length, 35);
  assert.equal(CURATION_SCOPES.COMPLETE.targetFileCountPerTheme, 39);
  assert.equal(CURATION_SCOPES.COMPLETE.optionalEventIds.length, 9);
  assert.equal(getScopeEvents('COMPLETE').length, 35);
  assert.equal(getScopeEvents('COMPLETE', true).length, 44);

  for (const id of expectedExtended) {
    assert.equal(isValidSoundEventId(id), true);
    assert.equal(SOUND_EVENT_MAP[id].group, 'extended');
    assert.equal(SOUND_EVENT_MAP[id].optional, true);
    assert.equal(SOUND_EVENT_MAP[id].variantCount, 1);
    assert.ok(SOUND_EVENT_MAP[id].inScopes.includes('COMPLETE'));
    assert.equal(resolveManifestCategory(id), 'extended');
  }

  assert.equal(resolveManifestCategory('start'), 'start');
  assert.equal(resolveManifestCategory('end'), 'end');
  assert.equal(resolveManifestCategory('ui_click'), 'micro');
  assert.equal(resolveManifestCategory('ui_select'), 'interaction');
  assert.equal(resolveManifestCategory('pause'), 'functional');
  assert.equal(resolveManifestCategory('theme_switch'), 'signature');
  assert.equal(formatEventFilename('witcher3', 'last_10s_warning', 1), 'witcher3_last_10s_warning_01.wav');

  // Exclusive coreLockMs default, full aliasMap (15 core + 9 extended), and explicit CALM allowed list
  assert.equal(DEFAULT_EXCLUSIVE_CORE_LOCK_MS, 400);
  assert.equal(Object.keys(SOUND_EVENT_ALIAS_MAP).length, 24);
  assert.equal(SOUND_EVENT_ALIAS_MAP.last_10s_warning, 'notification');
  assert.equal(SOUND_EVENT_ALIAS_MAP.long_break, 'break_start');
  assert.equal(SOUND_EVENT_ALIAS_MAP.cycle_complete, 'end');
  assert.equal(SOUND_EVENT_ALIAS_MAP.task_add, 'ui_select');
  assert.equal(SOUND_EVENT_ALIAS_MAP.task_complete, 'ui_save');
  assert.equal(SOUND_EVENT_ALIAS_MAP.task_delete, 'ui_close');
  assert.equal(SOUND_EVENT_ALIAS_MAP.achievement, 'end');
  assert.equal(SOUND_EVENT_ALIAS_MAP.level_up, 'start');
  assert.equal(SOUND_EVENT_ALIAS_MAP.streak, 'notification');

  const calmCore = getAllowedEventIdsForProfile('CALM', false);
  const calmAll = getAllowedEventIdsForProfile('CALM', true);
  assert.equal(calmCore.length, 8);
  assert.equal(calmAll.length, 8);
  assert.deepEqual(calmCore, [
    'start',
    'end',
    'pause',
    'resume',
    'break_start',
    'break_end',
    'cycle_complete',
    'long_break',
  ]);
  assert.deepEqual(calmCore, [...CALM_ALLOWED_EVENT_IDS]);
  assert.ok(
    !calmCore.includes('theme_switch') &&
      !calmCore.includes('notification') &&
      !calmCore.includes('ui_click') &&
      !calmCore.includes('ui_select') &&
      !calmCore.includes('ui_hover') &&
      !calmCore.includes('ui_save') &&
      !calmCore.includes('error')
  );
  assert.ok(!calmAll.includes('last_10s_warning') && !calmAll.includes('task_add'));
});

test('Turn A: sanitizeFilename replaces / and \\ BEFORE path.basename so titles like "...Chord 1/3.mp3" never collapse to "3.mp3"', () => {
  const ds15 = sanitizeFilename('DS015_exotic Ambient synth Chord 1/3.mp3');
  assert.notEqual(ds15, '3.mp3');
  assert.equal(ds15, 'DS015_exotic_Ambient_synth_Chord_1_3.mp3');
  assert.ok(!ds15.includes('/') && !ds15.includes('\\'));

  const ds16 = sanitizeFilename('DS016_exotic Ambient synth Chord 3/3.mp3');
  assert.notEqual(ds16, ds15);
  assert.equal(ds16, 'DS016_exotic_Ambient_synth_Chord_3_3.mp3');

  const winSlash = sanitizeFilename('GT019_Vice\\City/Synth..Lead.mp3');
  assert.ok(winSlash.startsWith('GT019_Vice_City_Synth'));
  assert.ok(!winSlash.includes('..'));
  assert.ok(!winSlash.includes('/') && !winSlash.includes('\\'));
});

test('Turn A: allocateNextCandidateId respects disk prefixes and monotonic minFloorNumber without reusing gaps', () => {
  assert.equal(
    extractMaxCandidateNumber('gta6', ['GT016_FRIEND.mp3', 'GT018_Ballad.mp3', 'GT030_E_Piano.mp3']),
    30
  );
  // Gaps GT017 and GT026 must NEVER be reused; disk & persistent floor dominate
  assert.equal(
    allocateNextCandidateId('gta6', ['GT016', 'GT018'], {
      diskFilenames: ['GT030_E_Piano_01.mp3'],
      minFloorNumber: 25,
    }),
    'GT031'
  );
  assert.equal(
    allocateNextCandidateId('ds2', ['DS005'], {
      diskFilenames: ['DS014_old.mp3'],
      minFloorNumber: 42,
    }),
    'DS043'
  );
});

test('Turn A: resolvePersonalUseOnly enforces true for Class A/B/C original assets and license-based logic for Class D & Paper CC0', () => {
  assert.equal(
    resolvePersonalUseOnly({
      gameCode: 'ds2',
      sourceClass: 'B',
      originType: 'original_game',
      licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE',
      licenseVerified: false,
    }),
    true
  );
  assert.equal(
    resolvePersonalUseOnly({
      gameCode: 'gta6',
      sourceClass: 'C',
      originType: 'original_soundtrack',
      licenseInfo: 'CC0',
      licenseVerified: true,
    }),
    true
  );
  assert.equal(
    resolvePersonalUseOnly({
      gameCode: 'cyberpunk',
      sourceClass: 'D',
      originType: 'licensed_alternative',
      licenseInfo: 'Creative Commons 0',
      licenseVerified: true,
    }),
    false
  );
  assert.equal(
    resolvePersonalUseOnly({
      gameCode: 'cyberpunk',
      sourceClass: 'D',
      originType: 'licensed_alternative',
      licenseInfo: 'CC-BY-NC 4.0',
      licenseVerified: true,
    }),
    true
  );
  assert.equal(
    resolvePersonalUseOnly({
      gameCode: 'paper',
      sourceClass: 'B',
      originType: 'licensed_alternative',
      licenseInfo: 'Creative Commons 0 (Public Domain)',
      licenseVerified: true,
    }),
    false
  );
});

test('Turn B: inferSourceAuthenticityClass defaults unvetted stock (Freesound/BigSoundBank) to Class E and only promotes E -> D when referenceMatched (never when antiSlopBlocked)', () => {
  assert.equal(inferSourceAuthenticityClass('licensed_alternative', undefined, 'Freesound'), 'E');
  assert.equal(inferSourceAuthenticityClass('licensed_alternative', undefined, 'BigSoundBank (CC0)'), 'E');
  assert.equal(inferSourceAuthenticityClass('licensed_alternative', undefined, 'Wikimedia Commons'), 'E');
  assert.equal(
    inferSourceAuthenticityClass('licensed_alternative', undefined, 'Freesound', {
      referenceMatched: true,
    }),
    'D'
  );
  assert.equal(
    inferSourceAuthenticityClass('licensed_alternative', undefined, 'Freesound', {
      antiSlopBlocked: true,
      referenceMatched: true,
    }),
    'E'
  );
  // Explicit class (e.g. existing state.json or Class C OST) is always preserved
  assert.equal(inferSourceAuthenticityClass('original_soundtrack', 'C'), 'C');
  assert.equal(inferSourceAuthenticityClass('original_game', 'B'), 'B');
});

test('Turn B: CALM profile restricts playback to exact 8 focus/break/cycle events via optional allowedEventIds while PREMIUM/IMMERSIVE omit it', () => {
  assert.deepEqual(CALM_ALLOWED_EVENT_IDS, [
    'start',
    'end',
    'pause',
    'resume',
    'break_start',
    'break_end',
    'cycle_complete',
    'long_break',
  ]);
  assert.deepEqual(FLOW_PLAYBACK_PROFILES.CALM.allowedEventIds, [...CALM_ALLOWED_EVENT_IDS]);
  assert.equal(FLOW_PLAYBACK_PROFILES.PREMIUM.allowedEventIds, undefined);
  assert.equal(FLOW_PLAYBACK_PROFILES.IMMERSIVE.allowedEventIds, undefined);
  assert.equal(getAllowedEventIdsForProfile('CALM', false).length, 8);
  assert.equal(getAllowedEventIdsForProfile('CALM', true).length, 8);
  assert.ok(getAllowedEventIdsForProfile('PREMIUM', false).length > 30);
  assert.ok(getAllowedEventIdsForProfile('IMMERSIVE', false).includes('ui_hover'));
});

test('Turn B (2d): validatePass1NeonJson rejects fabricated, Class D/classless, and non-reel referenceIds; allows event-type mismatch with referenceMatchWarning', () => {
  const batch: AuditionReelBatch = {
    batchId: 'DS-B01',
    pass: 1,
    gameCode: 'ds2',
    reelFilename: 'audition_reel.mp3',
    manifestFilename: 'audition_manifest.json',
    promptFilename: 'neon_analysis_prompt.txt',
    silenceGapSec: 1,
    totalReelDurationSec: 2,
    fileSizeBytes: 2048,
    entries: [
      {
        candidateId: 'DS042',
        baseCandidateId: 'DS042',
        segmentIndex: 0,
        title: 'clean sonar ping soft',
        originType: 'licensed_alternative',
        sourceClass: 'E',
        licenseInfo: 'Creative Commons 0',
        licenseVerified: true,
        categoryHint: 'auto',
        eventHint: 'notification',
        reelStartSec: 0,
        reelEndSec: 1.5,
        sourceOffsetSec: 0,
        sourceSegmentDurationSec: 1.5,
        originalTotalDurationSec: 1.5,
        activeStartSec: 0.04,
        activeEndSec: 1.1,
        peakDbfs: -4.0,
      },
    ],
    promptText: '',
    createdAt: new Date().toISOString(),
  };

  const durations = new Map([['DS042', 1.5]]);
  const candMeta = new Map([
    [
      'DS042',
      {
        originType: 'licensed_alternative' as const,
        sourceClass: 'E' as const,
        sourceName: 'Freesound',
        isReference: false,
        licenseVerified: true,
      },
    ],
  ]);
  const refMeta = new Map([
    [
      'REF001',
      {
        referenceId: 'REF001',
        sourceClass: 'B' as const,
        targetEventHint: 'end' as const,
        inReferenceReel: true,
      },
    ],
    [
      'REF_D',
      {
        referenceId: 'REF_D',
        sourceClass: 'D' as const,
        targetEventHint: 'notification' as const,
        inReferenceReel: true,
      },
    ],
    [
      'REF_NONE',
      {
        referenceId: 'REF_NONE',
        sourceClass: undefined,
        targetEventHint: 'notification' as const,
        inReferenceReel: true,
      },
    ],
    [
      'REF_OUT',
      {
        referenceId: 'REF_OUT',
        sourceClass: 'B' as const,
        targetEventHint: 'notification' as const,
        inReferenceReel: false,
      },
    ],
  ]);
  const validRefs = new Set(['REF001']);

  const makePayload = (refId: string) =>
    JSON.stringify({
      batchId: 'DS-B01',
      themeId: 'ds2',
      selections: [
        {
          candidateId: 'DS042',
          themeId: 'ds2',
          eventId: 'notification',
          sourceClass: 'E',
          referenceIds: [refId],
          referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED',
          decision: 'ACCEPT',
          sourceStartSec: 0.04,
          sourceEndSec: 0.95,
          overallScore: 89,
          confidence: 0.9,
          aestheticReason: 'Referans kimlik testi.',
        },
      ],
    });

  // 1. Fabricated REF999 -> REJECT
  const fakeRes = validatePass1NeonJson(makePayload('REF999'), 'ds2', [batch], durations, validRefs, candMeta, refMeta);
  assert.equal(fakeRes.valid, false);
  assert.ok(fakeRes.issues.some((i) => i.field.includes('referenceIds')));

  // 2. Class D reference -> REJECT
  const classDRes = validatePass1NeonJson(makePayload('REF_D'), 'ds2', [batch], durations, validRefs, candMeta, refMeta);
  assert.equal(classDRes.valid, false);
  assert.ok(classDRes.issues.some((i) => i.field.includes('referenceIds') && /A\/B\/C/.test(i.message)));

  // 3. Classless reference -> REJECT
  const classlessRes = validatePass1NeonJson(makePayload('REF_NONE'), 'ds2', [batch], durations, validRefs, candMeta, refMeta);
  assert.equal(classlessRes.valid, false);
  assert.ok(classlessRes.issues.some((i) => i.field.includes('referenceIds') && /A\/B\/C/.test(i.message)));

  // 4. Non-reel reference -> REJECT
  const nonReelRes = validatePass1NeonJson(makePayload('REF_OUT'), 'ds2', [batch], durations, validRefs, candMeta, refMeta);
  assert.equal(nonReelRes.valid, false);
  assert.ok(nonReelRes.issues.some((i) => i.field.includes('referenceIds') && /reference_reel/.test(i.message)));

  // 5. Event-type mismatch (REF001 is 'end', candidate is 'notification') -> ACCEPT + referenceMatchWarning
  const mismatchRes = validatePass1NeonJson(makePayload('REF001'), 'ds2', [batch], durations, validRefs, candMeta, refMeta);
  assert.equal(mismatchRes.valid, true, mismatchRes.issues.map((i) => i.message).join('; '));
  assert.equal(mismatchRes.parsed?.selections.length, 1);
  assert.equal(mismatchRes.parsed?.selections[0].sourceClass, 'D');
  assert.ok(
    mismatchRes.parsed?.selections[0].referenceMatchWarning?.includes('REF001') &&
      mismatchRes.parsed?.selections[0].referenceMatchWarning?.includes('end') &&
      mismatchRes.parsed?.selections[0].referenceMatchWarning?.includes('notification')
  );
});

test('Step 2c/2d: evaluateBackupStatus computes reminder states and labels accurately', () => {
  const now = new Date('2026-12-08T10:30:00.000Z').getTime();

  const noData = evaluateBackupStatus({
    hasWorkspaceData: false,
    nowMs: now,
  });
  assert.equal(noData.reason, 'no_data');
  assert.equal(noData.needsBackup, false);
  assert.equal(noData.reminderText, null);

  const neverBackedUp = evaluateBackupStatus({
    hasWorkspaceData: true,
    lastBackupExportedAt: undefined,
    lastStateMutationAt: '2026-12-08T10:00:00.000Z',
    nowMs: now,
  });
  assert.equal(neverBackedUp.reason, 'never_backed_up');
  assert.equal(neverBackedUp.needsBackup, true);
  assert.equal(neverBackedUp.reminderText, 'Çalışma alanı yedeklenmedi, Yedek İndir');
  assert.equal(neverBackedUp.lastBackupLabel, 'Son yedek: Yok');

  const upToDate = evaluateBackupStatus({
    hasWorkspaceData: true,
    lastBackupExportedAt: '2026-12-08T10:15:00.000Z',
    lastStateMutationAt: '2026-12-08T10:10:00.000Z',
    nowMs: now,
  });
  assert.equal(upToDate.reason, 'up_to_date');
  assert.equal(upToDate.needsBackup, false);
  assert.equal(upToDate.minutesSinceBackup, 15);
  assert.match(upToDate.lastBackupLabel, /^Son yedek: \d{2}:\d{2} \(15 dk önce\)$/);
  assert.equal(upToDate.reminderText, null);

  const mutated = evaluateBackupStatus({
    hasWorkspaceData: true,
    lastBackupExportedAt: '2026-12-08T10:15:00.000Z',
    lastStateMutationAt: '2026-12-08T10:25:00.000Z',
    nowMs: now,
  });
  assert.equal(mutated.reason, 'mutated_since_backup');
  assert.equal(mutated.needsBackup, true);
  assert.equal(mutated.reminderText, 'Çalışma alanı yedeklenmedi, Yedek İndir');
  assert.match(mutated.lastBackupLabel, /^Son yedek: \d{2}:\d{2} \(15 dk önce\)$/);
});

test('Step 2b/2d: filterRegisteredRehydrationBlobs excludes orphaned IndexedDB blobs and retains only state-registered files', () => {
  const blobs = [
    { scope: 'candidate' as const, filename: '3.mp3', tag: 'orphan' },
    { scope: 'candidate' as const, filename: 'DS001_notification_chime.mp3', tag: 'orphan' },
    { scope: 'candidate' as const, filename: 'DS001_DS2_MAGELLAN_01.mp3', tag: 'ok' },
    { scope: 'mastered' as const, filename: 'ds2_end_01.wav', tag: 'ok' },
    { scope: 'mastered' as const, filename: 'ghost_unregistered.wav', tag: 'orphan' },
  ];

  const filtered = filterRegisteredRehydrationBlobs(blobs, {
    candidates: ['DS001_DS2_MAGELLAN_01.mp3'],
    mastered: ['ds2_end_01.wav'],
  });

  assert.deepEqual(
    filtered.map((b) => `${b.scope}:${b.filename}`),
    ['candidate:DS001_DS2_MAGELLAN_01.mp3', 'mastered:ds2_end_01.wav']
  );
});

test('Step 1a/1b/1d: isUnverifiedPersonalOriginalAllowed enforces 4-condition gate, audio prompts mandate Search Grounding KAPALI, and 10 references render in full', () => {
  assert.equal(
    isUnverifiedPersonalOriginalAllowed({
      sourceClass: 'A',
      originType: 'original_game',
      isReference: false,
      personalUseOnly: true,
    }),
    true
  );
  assert.equal(
    isUnverifiedPersonalOriginalAllowed({
      sourceClass: 'B',
      originType: 'original_game',
      isReference: false,
      personalUseOnly: true,
    }),
    true
  );
  assert.equal(
    isUnverifiedPersonalOriginalAllowed({
      sourceClass: 'A',
      originType: 'licensed_alternative',
      isReference: false,
      personalUseOnly: true,
    }),
    false
  );
  assert.equal(
    isUnverifiedPersonalOriginalAllowed({
      sourceClass: 'A',
      originType: 'original_game',
      isReference: true,
      personalUseOnly: true,
    }),
    false
  );
  assert.equal(
    isUnverifiedPersonalOriginalAllowed({
      sourceClass: 'A',
      originType: 'original_game',
      isReference: false,
      personalUseOnly: false,
    }),
    false
  );
  assert.equal(
    isUnverifiedPersonalOriginalAllowed({
      sourceClass: 'D',
      originType: 'original_game',
      isReference: false,
      personalUseOnly: true,
    }),
    false
  );
  assert.equal(
    isUnverifiedPersonalOriginalAllowed({
      sourceClass: 'C',
      originType: 'original_game',
      isReference: false,
      personalUseOnly: true,
    }),
    false
  );

  const tenRefs = Array.from({ length: 10 }, (_, idx) => {
    const num = String(idx + 1).padStart(3, '0');
    return {
      candidateId: `REF${num}`,
      baseCandidateId: `CP${num}`,
      segmentIndex: 0,
      title: `cp_ref_sound_${num} [#${100000 + idx}]`,
      originType: 'original_game' as const,
      sourceClass: 'A' as const,
      isReference: true,
      personalUseOnly: true,
      gameEventName: `ui_cp_ref_${num}`,
      licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE',
      licenseVerified: false,
      categoryHint: 'auto' as const,
      eventHint: 'ui_select' as const,
      reelStartSec: idx * 2,
      reelEndSec: idx * 2 + 1,
      sourceOffsetSec: 0,
      sourceSegmentDurationSec: 1,
      originalTotalDurationSec: 1,
      activeStartSec: 0,
      activeEndSec: 1,
      peakDbfs: -4,
    };
  });

  const groundingWarning =
    "Google Search Grounding KAPALI olmalı (yalnızca eklenen sesleri dinle, web'den veri getirme)";

  const pass1Prompt = buildPass1NeonPrompt('cyberpunk', 'CP-B01', [], 1.0, {
    scope: 'PREMIUM',
    referenceEntries: tenRefs,
  });
  assert.ok(pass1Prompt.includes(groundingWarning));
  assert.ok(pass1Prompt.includes('Code Execution (Kod Çalıştırma) KAPALI'));
  assert.ok(
    pass1Prompt.includes('Aşağıdaki 10 ses, Cyberpunk 2077 için DOĞRULANMIŞ İŞİTSEL REFERANS')
  );
  for (let i = 1; i <= 10; i++) {
    const refId = `REF${String(i).padStart(3, '0')}`;
    assert.ok(pass1Prompt.includes(`- ${refId} |`), `Missing ${refId} line in Pass-1 prompt`);
  }

  const pass2Prompt = buildPass2ReviewPrompt('cyberpunk', 'CP-P2', [], [], 1.0);
  assert.ok(pass2Prompt.includes(groundingWarning));
  assert.ok(pass2Prompt.includes('Code Execution KAPALI'));

  const stressPrompt = buildStressReelReviewPrompt('cyberpunk', 'CP-STRESS', ['10× test']);
  assert.ok(stressPrompt.includes(groundingWarning));
  assert.ok(stressPrompt.includes('Code Execution KAPALI'));
});

test('Catalog mode allowlist allows 101soundboards/Archive/MyInstants/Wikimedia while keeping Fandom/bot walls blocked and validates bounded Class C soundtrack slices', () => {
  // 1. Allowlist checks
  assert.equal(
    validateExternalAudioUrl('https://www.101soundboards.com/storage/board_sounds_rendered/123.mp3').valid,
    true
  );
  assert.equal(
    validateExternalAudioUrl('https://tank.101soundboards.com/storage/sounds_rendered/456.mp3').valid,
    true
  );
  assert.equal(
    validateExternalAudioUrl('https://archive.org/download/rdr2-ost/outlaws.mp3').valid,
    true
  );
  assert.equal(
    validateExternalAudioUrl('https://www.myinstants.com/media/sounds/honor.mp3').valid,
    true
  );
  // Fandom / Wikia stay excluded from auto-download allowlist (link + manual upload only)
  assert.equal(
    validateExternalAudioUrl('https://reddead.fandom.com/wiki/File:Honor.ogg').valid,
    false
  );
  assert.equal(
    validateExternalAudioUrl('https://static.wikia.nocookie.net/reddead/images/honor.ogg').valid,
    false
  );

  // 2. Bounded Class C soundtrack slice rule
  assert.equal(
    isSoundtrackSliceAllowed({
      sourceClass: 'C',
      originType: 'original_soundtrack',
      isReference: false,
      personalUseOnly: true,
      sliceDurationSec: 4.5,
      maxAllowedSec: 6.5,
    }),
    true
  );
  assert.equal(
    isSoundtrackSliceAllowed({
      sourceClass: 'C',
      originType: 'original_soundtrack',
      isReference: true,
      personalUseOnly: true,
      sliceDurationSec: 4.5,
      maxAllowedSec: 6.5,
    }),
    false
  );
  assert.equal(
    isSoundtrackSliceAllowed({
      sourceClass: 'C',
      originType: 'original_soundtrack',
      isReference: false,
      personalUseOnly: false,
      sliceDurationSec: 4.5,
      maxAllowedSec: 6.5,
    }),
    false
  );
  assert.equal(
    isSoundtrackSliceAllowed({
      sourceClass: 'C',
      originType: 'original_soundtrack',
      isReference: false,
      personalUseOnly: true,
      sliceDurationSec: 18,
      maxAllowedSec: 20,
    }),
    false
  );

  // 3. Catalog 3-section classification, reliability badges, & optional stock/guitar filter
  assert.equal(
    classifyCandidateCatalogSection({
      originType: 'original_soundtrack',
      sourceClass: 'C',
      sourceName: 'Archive.org OST',
    }),
    'game_own'
  );
  assert.equal(
    classifyCandidateCatalogSection({
      originType: 'uncertain_rights',
      sourceClass: 'F',
      sourceName: '101soundboards',
      sourceReliabilityBadge: 'soundboard_unverified',
    }),
    'community_soundboard'
  );
  assert.equal(
    classifyCandidateCatalogSection({
      originType: 'licensed_alternative',
      sourceClass: 'D',
      sourceName: 'Wikimedia Commons',
    }),
    'similar_stock'
  );

  const sbRel = resolveCandidateReliability({
    originType: 'uncertain_rights',
    sourceClass: 'F',
    sourceName: 'MyInstants Soundboard',
    licenseVerified: false,
  });
  assert.equal(sbRel.badge, 'soundboard_unverified');
  assert.equal(sbRel.label, 'Doğrulanmadı: soundboard kaynaklı');

  assert.equal(
    isStockOrGuitarStyleCandidate({
      originType: 'licensed_alternative',
      sourceClass: 'D',
      sourceName: 'Wikimedia Commons',
      sourceTitle: 'Western acoustic guitar riff',
    }),
    true
  );
  assert.equal(
    isStockOrGuitarStyleCandidate({
      originType: 'original_game',
      sourceClass: 'A',
      sourceName: 'RDR2 UI',
      sourceTitle: 'honor_up',
    }),
    false
  );
});

test('Catalog V5: SOUND_DICTIONARY covers all 44 events, applies signature threshold 8 vs 5, and enforces game_own-only auto-select eligibility', () => {
  assert.equal(Object.keys(SOUND_DICTIONARY).length, 44);
  assert.equal(getEventTargetThreshold('start'), 8);
  assert.equal(getEventTargetThreshold('end'), 8);
  assert.equal(getEventTargetThreshold('theme_switch'), 8);
  assert.equal(getEventTargetThreshold('ui_click'), 5);
  assert.equal(getEventTargetThreshold('error'), 5);

  const rdr2Queries = getQueryTermsForThemeScan('rdr2');
  assert.ok(rdr2Queries.uiTerms.includes('frontend click'));
  assert.ok(rdr2Queries.ostTerms.includes('unshaken'));

  // Multi-event inference maps cyberpunk UI press + page turn cleanly
  const cpInferred = inferMatchingEventsForCandidate({
    title: 'ui_menu_onpress confirm tap',
    durationSec: 0.14,
    gameCode: 'cyberpunk',
    originType: 'original_game',
  });
  assert.ok(cpInferred.matchedEvents.includes('ui_click') || cpInferred.matchedEvents.includes('ui_select'));

  // Rule 2: ONLY game_own (A/B/C) is eligible for auto-select; soundboard & stock MUST be false
  assert.equal(
    evaluateAutoSelectEligibility({
      originType: 'original_game',
      sourceClass: 'A',
      sourceName: 'Cyberpunk SoundDB',
    }),
    true
  );
  assert.equal(
    evaluateAutoSelectEligibility({
      originType: 'original_soundtrack',
      sourceClass: 'C',
      sourceName: 'Archive.org OST',
    }),
    true
  );
  assert.equal(
    evaluateAutoSelectEligibility({
      originType: 'uncertain_rights',
      sourceClass: 'F',
      sourceName: 'MyInstants Soundboard',
      sourceReliabilityBadge: 'soundboard_unverified',
    }),
    false
  );
  assert.equal(
    evaluateAutoSelectEligibility({
      originType: 'licensed_alternative',
      sourceClass: 'D',
      sourceName: 'Mixkit SFX',
    }),
    false
  );

  const sbScored = scoreCandidateSuggestion(
    {
      originType: 'uncertain_rights',
      sourceClass: 'F',
      catalogSection: 'community_soundboard',
      magicFormat: 'mp3',
      isPreview: false,
      estimatedDurationSec: 2.1,
      sourceTitle: 'Honor Up Red Dead',
      targetEventHint: 'start',
      matchedEventIds: ['start'],
      dsp: {
        durationSec: 2.1,
        sampleRateHz: 48000,
        channels: 2,
        dcOffset: 0,
        peakLinear: 0.5,
        peakDbfs: -6,
        rmsDbfs: -18,
        perceptualLufsApprox: -18,
        silenceRatio: 0,
        activeStartSec: 0,
        activeEndSec: 2.1,
        transientTimestampsSec: [],
        waveformPeaks: [],
        hasNaN: false,
        isSilent: false,
      },
    },
    'start'
  );
  assert.equal(sbScored.eligibleForAutoSelect, false);
  assert.ok(sbScored.badges.some((b) => b.includes('Otomatik Seçilmez')));

  // Mixkit CDN allowlisted
  assert.equal(
    validateExternalAudioUrl('https://assets.mixkit.co/active_storage/sfx/1103/1103-preview.mp3').valid,
    true
  );
});

test('Catalog V5 Aşama 1b: >15s long OST fits ONLY signature/ambience events with needsSlice and is excluded from auto-select', () => {
  assert.equal(SIGNATURE_OST_EVENTS.has('start'), true);
  assert.equal(SIGNATURE_OST_EVENTS.has('theme_switch'), true);
  assert.equal(SIGNATURE_OST_EVENTS.has('ui_click'), false);
  assert.equal(SIGNATURE_OST_EVENTS.has('pause'), false);

  // Rule 5: >15s candidate MUST return false for evaluateAutoSelectEligibility
  assert.equal(
    evaluateAutoSelectEligibility({
      originType: 'original_soundtrack',
      sourceClass: 'C',
      sourceName: 'Archive.org OST',
      durationSec: 120,
    }),
    false
  );
  assert.equal(
    evaluateAutoSelectEligibility({
      originType: 'original_game',
      sourceClass: 'A',
      sourceName: 'Cyberpunk SoundDB',
      durationSec: 2.2,
    }),
    true
  );

  // Matrix fit: 120s OST does NOT fit ui_click or pause; fits 'start' ONLY with needsSlice=true
  const clickFit = evaluateMatrixCandidateFit({ estimatedDurationSec: 120, originType: 'original_soundtrack' }, 'ui_click');
  assert.equal(clickFit.fits, false);
  assert.equal(clickFit.needsSlice, false);

  const startFit = evaluateMatrixCandidateFit({ estimatedDurationSec: 120, originType: 'original_soundtrack' }, 'start');
  assert.equal(startFit.fits, true);
  assert.equal(startFit.needsSlice, true);

  // inferMatchingEventsForCandidate keeps >15s OST off micro/interaction events
  const longInferred = inferMatchingEventsForCandidate({
    title: 'click button outlaws theme',
    durationSec: 180,
    gameCode: 'rdr2',
    originType: 'original_soundtrack',
  });
  assert.equal(longInferred.matchedEvents.includes('ui_click'), false);
  assert.ok(longInferred.matchedEvents.some((ev) => SIGNATURE_OST_EVENTS.has(ev)));

  // scoreCandidateSuggestion flags >15s OST as needsSlice & eligibleForAutoSelect: false
  const scoredLong = scoreCandidateSuggestion(
    {
      originType: 'original_soundtrack',
      sourceClass: 'C',
      catalogSection: 'game_own',
      magicFormat: 'mp3',
      isPreview: false,
      estimatedDurationSec: 120,
      sourceTitle: 'Outlaws From The West',
      targetEventHint: 'start',
      matchedEventIds: ['start'],
      dsp: {
        durationSec: 120,
        sampleRateHz: 48000,
        channels: 2,
        dcOffset: 0,
        peakLinear: 0.5,
        peakDbfs: -6,
        rmsDbfs: -18,
        perceptualLufsApprox: -18,
        silenceRatio: 0,
        activeStartSec: 0,
        activeEndSec: 120,
        transientTimestampsSec: [],
        waveformPeaks: [],
        hasNaN: false,
        isSilent: false,
      },
    },
    'start'
  );
  assert.equal(scoredLong.eligibleForAutoSelect, false);
  assert.equal(scoredLong.needsSlice, true);
  assert.ok(scoredLong.badges.some((b) => /parça seçimi gerekli/i.test(b)));
});

test('1c Game/Version verification: DS1, old GTA/fan albums, Witcher 1/2/Gwent, and RDR1 stay visible in franchise_other_game/community_soundboard and NEVER enter game_own', () => {
  // 1. DS2 vs DS1
  const ds1Ringtone = classifySeriesGameMatch({
    gameCode: 'ds2',
    title: 'Death Stranding Ringtones/Wallpapers — ds_ringtone_bridge',
    sourceUrl: 'https://archive.org/details/Death_Stranding_Ringtones_Wallpapers',
  });
  assert.equal(ds1Ringtone.matchStatus, 'other_game_in_series');
  assert.equal(ds1Ringtone.gameVersion, 'Death Stranding (1)');
  assert.equal(
    classifyCandidateCatalogSection({
      gameCode: 'ds2',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      sourceName: 'Archive.org (OST / Gamerip)',
      sourceTitle: 'Death Stranding Soundtrack — Once, There Was an Explosion',
      sourceUrl: 'https://archive.org/details/deathstrandingsoundtrack',
    }),
    'franchise_other_game'
  );
  assert.equal(
    evaluateAutoSelectEligibility({
      gameCode: 'ds2',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      sourceName: 'Archive.org (OST / Gamerip)',
      sourceTitle: 'Death Stranding Ringtones — ds_ringtone_1',
      sourceUrl: 'https://archive.org/details/Death_Stranding_Ringtones_Wallpapers',
      durationSec: 2.0,
    }),
    false
  );

  const ds2Magellan = classifySeriesGameMatch({
    gameCode: 'ds2',
    title: 'DHV Magellan Horn & Jingle Sounds — 01_DHVMagellanHorn_Original',
    sourceUrl: 'https://archive.org/details/dhv-magellan-horn-jingle-sounds',
  });
  assert.equal(ds2Magellan.matchStatus, 'exact_target_game');
  assert.equal(
    classifyCandidateCatalogSection({
      gameCode: 'ds2',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      sourceName: 'Archive.org (OST / Gamerip)',
      sourceTitle: 'DHV Magellan Horn & Jingle Sounds',
      sourceUrl: 'https://archive.org/details/dhv-magellan-horn-jingle-sounds',
    }),
    'game_own'
  );

  // 2. GTA VI vs GTA V / Vice City / Fan Album vs Official Trailer Music
  const gtaVOld = classifySeriesGameMatch({
    gameCode: 'gta6',
    title: 'Grand Theft Auto V OST — Welcome to Los Santos',
  });
  assert.equal(gtaVOld.matchStatus, 'other_game_in_series');
  assert.equal(gtaVOld.gameVersion, 'GTA V / Online');
  assert.equal(
    classifyCandidateCatalogSection({
      gameCode: 'gta6',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      sourceTitle: 'GTA: Vice City Original Soundtrack — Flash FM',
    }),
    'franchise_other_game'
  );

  const gtaFanAlbum = classifySeriesGameMatch({
    gameCode: 'gta6',
    title: 'Grand Theft Auto VI: The Album — Starting from Zero',
    sourceUrl: 'https://archive.org/details/gta-vi-the-album',
  });
  assert.equal(gtaFanAlbum.matchStatus, 'unofficial_fan_or_commentary');
  assert.equal(
    classifyCandidateCatalogSection({
      gameCode: 'gta6',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      sourceTitle: 'Grand Theft Auto VI: The Singles',
      sourceUrl: 'https://archive.org/details/gta6Singles',
    }),
    'community_soundboard'
  );

  const gtaOfficialTrailer = classifySeriesGameMatch({
    gameCode: 'gta6',
    title: 'GTA VI: resmi fragman müziği (Hot Together)',
  });
  assert.equal(gtaOfficialTrailer.matchStatus, 'exact_target_game');
  assert.equal(
    classifyCandidateCatalogSection({
      gameCode: 'gta6',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      sourceTitle: 'GTA VI: resmi fragman müziği (Hot Together)',
    }),
    'game_own'
  );

  // 3. Witcher 3 vs Witcher 2 / Witcher 1 / Gwent Standalone
  assert.equal(
    classifySeriesGameMatch({
      gameCode: 'witcher3',
      title: 'The Witcher 2: Assassins of Kings OST — Vergen By Night',
    }).matchStatus,
    'other_game_in_series'
  );
  assert.equal(
    classifyCandidateCatalogSection({
      gameCode: 'witcher3',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      sourceTitle: 'The Witcher 2: Assassins of Kings OST',
    }),
    'franchise_other_game'
  );
  assert.equal(
    classifySeriesGameMatch({
      gameCode: 'witcher3',
      title: 'The Witcher 3 Wild Hunt OST — Silver For Monsters',
    }).matchStatus,
    'exact_target_game'
  );

  // 4. RDR2 vs RDR1 (2010)
  const rdr1 = classifySeriesGameMatch({
    gameCode: 'rdr2',
    title: 'Red Dead Redemption Soundtrack — 01 Born Unto Trouble',
    sourceUrl: 'https://archive.org/details/red_dead_redemption_ost-2010',
  });
  assert.equal(rdr1.matchStatus, 'other_game_in_series');
  assert.equal(rdr1.gameVersion, 'Red Dead Redemption (1, 2010)');
  assert.equal(
    evaluateAutoSelectEligibility({
      gameCode: 'rdr2',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      sourceTitle: 'Red Dead Redemption Soundtrack — 01 Born Unto Trouble',
      sourceUrl: 'https://archive.org/details/red_dead_redemption_ost-2010',
      durationSec: 3.1,
    }),
    false
  );
});

test('Fix 7 Class C Provenance Verification across all 7 themes + CP039 live audit downgrade', () => {
  // Exact CP039 Archive.org metadata check: skkyday@gmail.com, subject fesw, Cello Version, Unreleased OST -> UNVERIFIED
  const cp039Verify = verifyOfficialOstProvenance({
    gameCode: 'cyberpunk',
    title: 'Cyberpunk 2077 Unreleased OST - The Rebel Path (Cello Version)',
    sourceUrl: 'https://archive.org/details/cyberpunk-2077-unreleased-ost-the-rebel-path-cello-version',
    sourceName: 'Archive.org (OST / Gamerip)',
    sourceAuthor: 'Archive.org Uploader',
    sourceUploader: 'skkyday@gmail.com',
    tags: ['fesw', 'mp3'],
    originType: 'original_soundtrack',
    sourceClass: 'C',
  });
  assert.equal(cp039Verify.verified, false);
  assert.match(cp039Verify.reason, /Resmî olduğu doğrulanmadı/i);

  // Official Cyberpunk CD FLAC OST with verified composers
  const cpOfficial = verifyOfficialOstProvenance({
    gameCode: 'cyberpunk',
    title: 'Cyberpunk 2077 Original Score — The Rebel Path',
    sourceUrl: 'https://archive.org/details/cyberpunk-2077-soundtrack-cd-flac',
    sourceName: 'Archive.org (OST / Gamerip)',
    sourceAuthor: 'P.T. Adamczyk, Marcin Przybylowicz, Paul Leonard-Morgan',
    originType: 'original_soundtrack',
    sourceClass: 'C',
  });
  assert.equal(cpOfficial.verified, true);
  assert.equal(
    classifyCandidateCatalogSection({
      gameCode: 'cyberpunk',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      sourceName: 'Archive.org (OST / Gamerip)',
      sourceTitle: 'Cyberpunk 2077 Original Score — The Rebel Path',
      sourceUrl: 'https://archive.org/details/cyberpunk-2077-soundtrack-cd-flac',
      sourceAuthor: 'P.T. Adamczyk, Marcin Przybylowicz',
      officialOstVerified: true,
    }),
    'game_own'
  );

  // All 7 themes: official verified vs unofficial/cover/no-proof
  const themeCases: Array<{
    gameCode: 'cyberpunk' | 'rdr2' | 'witcher3' | 'eldenring' | 'gta6' | 'ds2' | 'paper';
    official: { title: string; author?: string; album?: string; url: string };
    unofficial: { title: string; author?: string; album?: string; url: string };
  }> = [
    {
      gameCode: 'cyberpunk',
      official: {
        title: 'V',
        author: 'Marcin Przybyłowicz',
        url: 'https://archive.org/details/cyberpunk-2077_202406',
      },
      unofficial: {
        title: 'Cyberpunk 2077 — V (Acoustic Piano Cover)',
        author: 'Random Fan',
        url: 'https://archive.org/details/cp-piano-cover',
      },
    },
    {
      gameCode: 'rdr2',
      official: {
        title: 'Outlaws From The West',
        author: 'Woody Jackson',
        album: 'The Music Of Red Dead Redemption 2 (Original Score)',
        url: 'https://archive.org/details/rdr2-score',
      },
      unofficial: {
        title: 'Unshaken (Lo-Fi Remix)',
        author: 'Channel X',
        url: 'https://archive.org/details/rdr2-lofi',
      },
    },
    {
      gameCode: 'witcher3',
      official: {
        title: 'Silver For Monsters',
        author: 'Marcin Przybyłowicz, Percival',
        album: 'The Witcher 3: Wild Hunt Soundtrack',
        url: 'https://archive.org/details/witcher3-ost',
      },
      unofficial: {
        title: 'Lullaby of Woe (Extended Version)',
        author: 'Archive.org Uploader',
        url: 'https://archive.org/details/TheWitcher3OSTLullabyOfWoeExtendedVersion',
      },
    },
    {
      gameCode: 'eldenring',
      official: {
        title: 'Elden Ring Main Theme',
        author: 'Tsukasa Saitoh',
        album: 'Elden Ring (Original Game Soundtrack)',
        url: 'https://archive.org/details/elden-ring-ost',
      },
      unofficial: {
        title: 'Elden Ring Orchestral Tribute',
        author: 'Symphony Fan',
        url: 'https://archive.org/details/er-tribute',
      },
    },
    {
      gameCode: 'gta6',
      official: {
        title: 'Hot Together (Resmi Fragman Müziği)',
        author: 'Pointer Sisters',
        url: 'https://archive.org/details/gta6-trailer2',
      },
      unofficial: {
        title: 'GTA6 Singles — Fan Compilation',
        author: 'Rockstar Games',
        url: 'https://archive.org/details/gta6Singles',
      },
    },
    {
      gameCode: 'ds2',
      official: {
        title: 'DHV Magellan Horn & Jingle Sounds',
        author: 'Kojima Productions',
        url: 'https://archive.org/details/dhv-magellan-horn-jingle-sounds',
      },
      unofficial: {
        title: 'DS2 Theme (8-bit Cover)',
        author: 'Unknown',
        url: 'https://archive.org/details/ds2-8bit',
      },
    },
    {
      gameCode: 'paper',
      official: {
        title: 'Page Turn Clean',
        author: 'Kenney',
        album: 'Interface Sounds',
        url: 'https://archive.org/details/kenney-interface',
      },
      unofficial: {
        title: 'Paper Theme Bootleg Remix',
        author: 'Unknown',
        url: 'https://archive.org/details/paper-bootleg',
      },
    },
  ];

  for (const tc of themeCases) {
    const okRes = verifyOfficialOstProvenance({
      gameCode: tc.gameCode,
      title: tc.official.title,
      sourceAuthor: tc.official.author,
      sourceAlbum: tc.official.album,
      sourceUrl: tc.official.url,
    });
    assert.equal(okRes.verified, true, `${tc.gameCode} official case should verify`);

    const badRes = verifyOfficialOstProvenance({
      gameCode: tc.gameCode,
      title: tc.unofficial.title,
      sourceAuthor: tc.unofficial.author,
      sourceAlbum: tc.unofficial.album,
      sourceUrl: tc.unofficial.url,
    });
    assert.equal(badRes.verified, false, `${tc.gameCode} unofficial case should NOT verify`);
    assert.equal(
      classifyCandidateCatalogSection({
        gameCode: tc.gameCode,
        originType: 'original_soundtrack',
        sourceClass: 'C',
        sourceName: 'Archive.org (OST / Gamerip)',
        sourceTitle: tc.unofficial.title,
        sourceAuthor: tc.unofficial.author,
        sourceAlbum: tc.unofficial.album,
        sourceUrl: tc.unofficial.url,
        officialOstVerified: false,
      }),
      'community_soundboard'
    );
    assert.equal(
      evaluateAutoSelectEligibility({
        gameCode: tc.gameCode,
        originType: 'original_soundtrack',
        sourceClass: 'C',
        sourceName: 'Archive.org (OST / Gamerip)',
        sourceTitle: tc.unofficial.title,
        sourceUrl: tc.unofficial.url,
        officialOstVerified: false,
        durationSec: 4.5,
      }),
      false
    );
  }
});

test('Fix 6 Semantic Event Suggestion: negative keywords warn without hiding, block auto-select, and sort by durationFits > class > score', () => {
  const arcade = evaluateSemanticEventMismatch(
    { sourceTitle: 'ui_arcade_game_run_and_gun_pause', gameEventName: 'ui_arcade_game_run_and_gun_pause' },
    'pause'
  );
  assert.equal(arcade.hasMismatch, true);
  assert.match(arcade.warningBadge ?? '', /^Olayla ilgisiz olabilir: arcade/);

  const carStart = evaluateSemanticEventMismatch(
    { sourceTitle: 'ui_auto_drive_start' },
    'break_start'
  );
  assert.equal(carStart.hasMismatch, true);
  assert.equal(carStart.warningBadge, 'Olayla ilgisiz olabilir: araç');

  const carCall = evaluateSemanticEventMismatch(
    { sourceTitle: 'ui_jingle_car_call' },
    'break_end'
  );
  assert.equal(carCall.hasMismatch, true);
  assert.equal(carCall.warningBadge, 'Olayla ilgisiz olabilir: araç');

  const weaponEquip = evaluateSemanticEventMismatch(
    { sourceTitle: 'ui_menu_item_weapon_equip' },
    'ui_save'
  );
  assert.equal(weaponEquip.hasMismatch, true);
  assert.equal(weaponEquip.warningBadge, 'Olayla ilgisiz olabilir: silah');

  // Word-boundary safety: "discard_card" must NOT trigger "car"
  const safeWord = evaluateSemanticEventMismatch(
    { sourceTitle: 'ui_discard_card_confirm' },
    'ui_close'
  );
  assert.equal(safeWord.hasMismatch, false);

  const scoredMismatched = scoreCandidateSuggestion(
    {
      gameCode: 'cyberpunk',
      originType: 'original_game',
      sourceClass: 'A',
      catalogSection: 'game_own',
      sourceFormat: 'WAV',
      magicFormat: 'wav',
      isPreview: false,
      estimatedDurationSec: 0.25,
      sourceTitle: 'ui_menu_item_weapon_equip',
      targetEventHint: 'ui_save',
      matchedEventIds: ['ui_save'],
      matchedKeywords: ['equip'],
      dsp: { durationSec: 0.25 } as never,
    },
    'ui_save'
  );
  assert.equal(scoredMismatched.eligibleForAutoSelect, false);
  assert.equal(scoredMismatched.semanticWarning, 'Olayla ilgisiz olabilir: silah');
  assert.ok(scoredMismatched.badges.includes('Olayla ilgisiz olabilir: silah'));

  // Ordering rule: durationFits first -> sourceClass (A > B > C > D > E > F) -> score descending
  const items = [
    { id: 'badDur_A', durationFits: false, sourceClass: 'A', score: 99 },
    { id: 'fit_D', durationFits: true, sourceClass: 'D', score: 95 },
    { id: 'fit_A_low', durationFits: true, sourceClass: 'A', score: 65 },
    { id: 'fit_A_high', durationFits: true, sourceClass: 'A', score: 90 },
    { id: 'fit_C', durationFits: true, sourceClass: 'C', score: 92 },
  ].sort(compareCandidatesForEvent);

  assert.deepEqual(
    items.map((x) => x.id),
    ['fit_A_high', 'fit_A_low', 'fit_C', 'fit_D', 'badDur_A']
  );
});

test('Aşama 4-0a & 4-0d: computeEffectiveClassBalance enforces [-24, 0] ceiling and evaluateDurationWindowStatus classifies ideal/acceptable/outside', () => {
  // Signature (+0 base) +2 request is capped at 0 dB (ceilingLimited: true)
  const sigBoost = computeEffectiveClassBalance('signature', 2);
  assert.equal(sigBoost.baseGainDb, 0);
  assert.equal(sigBoost.requestedClassBalanceDb, 2);
  assert.equal(sigBoost.effectiveClassBalanceDb, 0);
  assert.equal(sigBoost.embeddedGainDb, 0);
  assert.equal(sigBoost.ceilingLimited, true);

  // Signature negative balance (-2 dB) applies cleanly
  const sigCut = computeEffectiveClassBalance('signature', -2);
  assert.equal(sigCut.requestedClassBalanceDb, -2);
  assert.equal(sigCut.effectiveClassBalanceDb, -2);
  assert.equal(sigCut.embeddedGainDb, -2);
  assert.equal(sigCut.ceilingLimited, false);

  // Micro (-17 base) +2 request applies cleanly (-15 dB)
  const microBoost = computeEffectiveClassBalance('micro', 2);
  assert.equal(microBoost.baseGainDb, -17);
  assert.equal(microBoost.effectiveClassBalanceDb, 2);
  assert.equal(microBoost.embeddedGainDb, -15);
  assert.equal(microBoost.ceilingLimited, false);

  // Duration window classification for start (ideal: 1.5 - 3.0s)
  assert.equal(evaluateDurationWindowStatus(2.2, 'start').tier, 'ideal');
  const startAcceptableShort = evaluateDurationWindowStatus(1.2, 'start');
  assert.equal(startAcceptableShort.tier, 'acceptable');
  assert.equal(startAcceptableShort.direction, 'short');
  assert.equal(startAcceptableShort.badgeText, 'kabul · hedef süreden kısa');

  const startOutsideShort = evaluateDurationWindowStatus(0.4, 'start');
  assert.equal(startOutsideShort.tier, 'outside');
  assert.equal(startOutsideShort.badgeText, 'hedef süreden kısa');

  const startOutsideLong = evaluateDurationWindowStatus(9.5, 'start');
  assert.equal(startOutsideLong.tier, 'outside');
  assert.equal(startOutsideLong.badgeText, 'hedef süreden uzun');

  const startOstLong = evaluateDurationWindowStatus(45.0, 'start');
  assert.equal(startOstLong.tier, 'needs_slice');

  // Non-signature >15s cannot be sliced into UI click — marked outside long
  const clickTooLong = evaluateDurationWindowStatus(25.0, 'ui_click');
  assert.equal(clickTooLong.tier, 'outside');
  assert.equal(clickTooLong.badgeText, 'hedef süreden uzun');
});

test('Uniqueness & Opposing Pairs: detects shared candidate across start_02/end_01/end_03/theme_switch as non-blocking warnings', () => {
  assert.equal(areOpposingEvents('start', 'end'), true);
  assert.equal(areOpposingEvents('ui_open', 'ui_close'), true);
  assert.equal(areOpposingEvents('ui_toggle_on', 'ui_toggle_off'), true);
  assert.equal(areOpposingEvents('pause', 'resume'), true);
  assert.equal(areOpposingEvents('break_start', 'break_end'), true);
  assert.equal(areOpposingEvents('start', 'theme_switch'), false);

  const dupMap = findDuplicateFinalAssignments([
    { gameCode: 'cyberpunk', candidateId: 'CP012', eventId: 'start', category: 'start', slotIndex: 2, trimStartSec: 0, trimEndSec: 2.094 },
    { gameCode: 'cyberpunk', candidateId: 'CP012', eventId: 'theme_switch', category: 'start', slotIndex: 1, trimStartSec: 0, trimEndSec: 2.094 },
    { gameCode: 'cyberpunk', candidateId: 'CP012', eventId: 'end', category: 'end', slotIndex: 1, trimStartSec: 0, trimEndSec: 2.094 },
    { gameCode: 'cyberpunk', candidateId: 'CP012', eventId: 'end', category: 'end', slotIndex: 3, trimStartSec: 0, trimEndSec: 2.094 },
  ]);
  assert.equal(dupMap.size, 4);
  const start2 = dupMap.get('cyberpunk:start:2');
  assert.ok(start2);
  assert.equal(start2.isOpposingPair, true);
  assert.match(start2.messageTr, /karşıt olayda/);
  const themeSw = dupMap.get('cyberpunk:theme_switch:1');
  assert.ok(themeSw);
  assert.equal(themeSw.isOpposingPair, false);
  assert.match(themeSw.messageTr, /Aynı ses başka olayda da kullanılıyor/);
});

test('Paper organic stock rule: allows verified CC0 organic stock, boosts organic keywords, excludes negative/unverified terms', () => {
  const pos = evaluatePaperOrganicKeywords('Soft paper page turn with wood desk bell', ['chime']);
  assert.ok(pos.positiveHits.includes('paper'));
  assert.ok(pos.positiveHits.includes('page'));
  assert.ok(pos.positiveHits.includes('wood'));
  assert.equal(pos.hasNegative, false);

  const neg = evaluatePaperOrganicKeywords('Electronic synth beep 8-bit laser');
  assert.equal(neg.hasNegative, true);
  assert.ok(neg.negativeHits.includes('electronic'));
  assert.ok(neg.negativeHits.includes('synth'));

  assert.equal(
    evaluateAutoSelectEligibility({
      gameCode: 'paper',
      originType: 'licensed_alternative',
      sourceClass: 'D',
      catalogSection: 'similar_stock',
      sourceName: 'LaSonotheque (CC0)',
      sourceTitle: 'Paper page turn soft',
      licenseInfo: 'CC0 / Public Domain (detay sayfasında doğrulandı)',
      licenseVerified: true,
      durationSec: 0.8,
      eventId: 'ui_tab',
    }),
    true
  );

  // Unverified license or negative keyword MUST NOT auto-select even on Paper
  assert.equal(
    evaluateAutoSelectEligibility({
      gameCode: 'paper',
      originType: 'licensed_alternative',
      sourceClass: 'D',
      catalogSection: 'similar_stock',
      sourceTitle: 'Paper page turn soft',
      licenseInfo: 'Lisans metni sayfada bulunamadı',
      licenseVerified: false,
      durationSec: 0.8,
      eventId: 'ui_tab',
    }),
    false
  );
  assert.equal(
    evaluateAutoSelectEligibility({
      gameCode: 'paper',
      originType: 'licensed_alternative',
      sourceClass: 'D',
      catalogSection: 'similar_stock',
      sourceTitle: 'Digital synth laser beep',
      licenseInfo: 'CC0 / Public Domain',
      licenseVerified: true,
      durationSec: 0.5,
      eventId: 'ui_click',
    }),
    false
  );

  // Non-Paper theme MUST still reject similar_stock from auto-select
  assert.equal(
    evaluateAutoSelectEligibility({
      gameCode: 'cyberpunk',
      originType: 'licensed_alternative',
      sourceClass: 'D',
      catalogSection: 'similar_stock',
      sourceTitle: 'Paper page turn soft',
      licenseInfo: 'CC0 / Public Domain',
      licenseVerified: true,
      durationSec: 0.8,
      eventId: 'ui_tab',
    }),
    false
  );
});

test('Vocal metadata detector: flags vocal/possible_vocal, preserves unknown warning, and blocks auto-select on start/end', () => {
  const unshaken = detectVocalStatus({
    title: 'Red Dead Redemption 2 — Unshaken',
    sourceAuthor: "D'Angelo",
    originType: 'original_soundtrack',
    durationSec: 228,
  });
  assert.equal(unshaken.status, 'vocal');

  const unshakenTitleOnly = detectVocalStatus({
    title: 'Red Dead Redemption 2 — Unshaken',
    originType: 'original_soundtrack',
    durationSec: 228,
  });
  assert.equal(unshakenTitleOnly.status, 'possible_vocal');

  const unknownTrack = detectVocalStatus({
    title: 'Outlaws From The West',
    originType: 'original_soundtrack',
    durationSec: 290,
  });
  assert.equal(unknownTrack.status, 'unknown');
  assert.equal(unknownTrack.reason, 'vokal durumu bilinmiyor, dinleyerek kontrol et');

  const instrumental = detectVocalStatus({
    title: 'Ambient Score Theme (Instrumental)',
    originType: 'original_soundtrack',
    durationSec: 90,
  });
  assert.equal(instrumental.status, 'instrumental');

  // Auto-select MUST block vocal/possible_vocal for start/end, while allowing theme_switch/manual
  assert.equal(
    evaluateAutoSelectEligibility({
      gameCode: 'rdr2',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      catalogSection: 'game_own',
      sourceTitle: 'Unshaken',
      durationSec: 6.0,
      vocalStatus: 'possible_vocal',
      eventId: 'start',
    }),
    false
  );
  assert.equal(
    evaluateAutoSelectEligibility({
      gameCode: 'rdr2',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      catalogSection: 'game_own',
      sourceTitle: 'Unshaken',
      durationSec: 6.0,
      vocalStatus: 'vocal',
      eventId: 'end',
    }),
    false
  );

  const scoredUnknown = scoreCandidateSuggestion(
    {
      gameCode: 'rdr2',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      catalogSection: 'game_own',
      sourceTitle: 'Outlaws From The West',
      estimatedDurationSec: 290,
      vocalStatus: 'unknown',
      dsp: {
        durationSec: 290,
        sampleRateHz: 48000,
        channels: 2,
        dcOffset: 0,
        peakLinear: 0.5,
        peakDbfs: -6,
        rmsDbfs: -18,
        perceptualLufsApprox: -18,
        silenceRatio: 0,
        activeStartSec: 0,
        activeEndSec: 290,
        transientTimestampsSec: [],
        waveformPeaks: [],
        hasNaN: false,
        isSilent: false,
      },
    },
    'start'
  );
  assert.ok(scoredUnknown.badges.includes('vokal durumu bilinmiyor, dinleyerek kontrol et'));
});

test('Tightened RDR2 Class C provenance, negative/promo semantic filters, end positive boost, and Paper themeSourceRole', () => {
  // Personal Archive.org upload with empty creator/album/publisher MUST fail verification (Class F)
  const rdr2Unverified = verifyOfficialOstProvenance({
    gameCode: 'rdr2',
    title: 'The Music of Red Dead Redemption 2',
    sourceUrl: 'https://archive.org/details/the-music-of-red-dead-redemption-2',
    sourceUploader: 'kacper2003ska@gmail.com',
  });
  assert.equal(rdr2Unverified.verified, false);
  assert.match(rdr2Unverified.reason, /C-: ticari OST kaydı \(yayıncı doğrulanmadı\)/);

  // Official creator + album/publisher MUST verify
  const rdr2Verified = verifyOfficialOstProvenance({
    gameCode: 'rdr2',
    title: 'Outlaws From The West',
    sourceAuthor: 'Woody Jackson',
    sourceAlbum: 'The Music of Red Dead Redemption 2 (Original Score)',
    sourcePublisher: 'Lakeshore Records',
    sourceUrl: 'https://archive.org/details/rdr2-official',
  });
  assert.equal(rdr2Verified.verified, true);

  // Negative outcome filter drops fail/death/flatlined from start/end/theme_switch
  assert.equal(evaluateNegativeOutcomeMismatch('ui_jingle_quest_failed', 'end').isNegative, true);
  assert.equal(evaluateNegativeOutcomeMismatch('ui_jingle_flatlined', 'start').isNegative, true);
  assert.equal(evaluateNegativeOutcomeMismatch('ui_error_sound', 'theme_switch').isNegative, true);
  assert.equal(evaluateNegativeOutcomeMismatch('ui_jingle_quest_success', 'end').isNegative, false);

  const baseDsp = {
    durationSec: 4.0,
    sampleRateHz: 48000,
    channels: 2,
    dcOffset: 0,
    peakLinear: 0.5,
    peakDbfs: -6,
    rmsDbfs: -18,
    perceptualLufsApprox: -18,
    silenceRatio: 0,
    activeStartSec: 0,
    activeEndSec: 4.0,
    transientTimestampsSec: [],
    waveformPeaks: [],
    hasNaN: false,
    isSilent: false,
  };

  const failScored = scoreCandidateSuggestion(
    {
      gameCode: 'cyberpunk',
      originType: 'original_game',
      sourceClass: 'A',
      catalogSection: 'game_own',
      sourceTitle: 'ui_jingle_quest_failed',
      dsp: baseDsp,
    },
    'end'
  );
  assert.equal(failScored.eligibleForAutoSelect, false);
  assert.equal(failScored.semanticWarning, 'olumsuz/başarısızlık anlamı');

  const successScored = scoreCandidateSuggestion(
    {
      gameCode: 'cyberpunk',
      originType: 'original_game',
      sourceClass: 'A',
      catalogSection: 'game_own',
      sourceTitle: 'ui_jingle_quest_success',
      dsp: baseDsp,
    },
    'end'
  );
  assert.equal(successScored.eligibleForAutoSelect, true);
  assert.ok(successScored.score > failScored.score);
  assert.ok(successScored.badges.some((b) => b.includes('Başarı/Tamamlanma')));

  // Promo / Pre-Order track dropped from start auto-suggest
  assert.equal(evaluatePromoTrackMismatch('01. Pre-Order PlayStation Theme.mp3', 'start').isPromo, true);
  const promoScored = scoreCandidateSuggestion(
    {
      gameCode: 'rdr2',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      catalogSection: 'game_own',
      sourceTitle: '01. Pre-Order PlayStation Theme',
      dsp: { ...baseDsp, durationSec: 2.5 },
    },
    'start'
  );
  assert.equal(promoScored.eligibleForAutoSelect, false);
  assert.equal(promoScored.semanticWarning, 'tanıtım/ön sipariş parçası');

  // Paper themeSourceRole: primary_organic
  assert.equal(
    resolveThemeSourceRole({
      gameCode: 'paper',
      originType: 'licensed_alternative',
      licenseVerified: true,
      licenseInfo: 'CC0 / public domain',
      sourceTitle: 'Paper page turn',
    }),
    'primary_organic'
  );
  assert.equal(
    resolveThemeSourceRole({
      gameCode: 'paper',
      originType: 'licensed_alternative',
      licenseVerified: false,
      licenseInfo: 'Lisans metni sayfada bulunamadı',
      sourceTitle: 'Paper page turn',
    }),
    undefined
  );
  assert.equal(
    resolveThemeSourceRole({
      gameCode: 'paper',
      originType: 'licensed_alternative',
      licenseVerified: true,
      licenseInfo: 'CC0',
      sourceTitle: '8-bit laser beep',
    }),
    undefined
  );
  assert.equal(
    resolveThemeSourceRole({
      gameCode: 'cyberpunk',
      originType: 'licensed_alternative',
      licenseVerified: true,
      licenseInfo: 'CC0',
      sourceTitle: 'Soft click',
    }),
    undefined
  );
});

test('Unified C- OST provenance, full-jingle preservation for end/start, and Paper Kenney digital fallback', () => {
  // 1) Unified C- OST provenance across Cyberpunk AND RDR2 for personal webmail uploaders
  const cpUnverified = verifyOfficialOstProvenance({
    gameCode: 'cyberpunk',
    title: '01 V',
    sourceAuthor: 'P.T. Adamczyk, Marcin Przybylowicz, Paul Leonard-Morgan',
    sourceUploader: 'rosimegananton38@gmail.com',
    sourceUrl: 'https://archive.org/details/cyberpunk-2077-soundtrack-cd-flac',
  });
  assert.equal(cpUnverified.verified, false);
  assert.equal(cpUnverified.reason, 'C-: ticari OST kaydı (yayıncı doğrulanmadı)');

  const cpPersonalUploaderEvenWithAlbum = verifyOfficialOstProvenance({
    gameCode: 'cyberpunk',
    title: '01 V',
    sourceAuthor: 'Marcin Przybylowicz',
    sourceAlbum: 'Cyberpunk 2077 Original Score',
    sourcePublisher: 'CD PROJEKT RED',
    sourceUploader: 'rosimegananton38@gmail.com',
    sourceUrl: 'https://archive.org/details/cyberpunk-2077-soundtrack-cd-flac',
  });
  assert.equal(cpPersonalUploaderEvenWithAlbum.verified, false);
  assert.equal(
    cpPersonalUploaderEvenWithAlbum.reason,
    'C-: ticari OST kaydı (yayıncı doğrulanmadı)'
  );

  const rdUnverified = verifyOfficialOstProvenance({
    gameCode: 'rdr2',
    title: '08. The Gang',
    sourceAuthor: 'Woody Jackson',
    sourceAlbum: 'The Music of Red Dead Redemption 2',
    sourceUploader: 'kacper2003ska@gmail.com',
    sourceUrl: 'https://archive.org/details/the-music-of-red-dead-redemption-2',
  });
  assert.equal(rdUnverified.verified, false);
  assert.equal(rdUnverified.reason, 'C-: ticari OST kaydı (yayıncı doğrulanmadı)');

  // 2) Full jingle preferred over slicing when <= 15s, within hard ceiling, and tailCut: false
  const endFull = shouldPreferFullJingleForEvent({
    eventId: 'end',
    durationSec: 5.46,
    tailCutDetected: false,
  });
  assert.equal(endFull.preferFull, true);
  assert.equal(endFull.badgeLabel, 'ideal pencerenin üstünde, doğal atak/decay korunur');

  const endLongTrack = shouldPreferFullJingleForEvent({
    eventId: 'end',
    durationSec: 22.0,
    tailCutDetected: false,
  });
  assert.equal(endLongTrack.preferFull, false);

  const startMidEntry = shouldPreferFullJingleForEvent({
    eventId: 'start',
    durationSec: 2.8,
    tailCutDetected: false,
    entryRmsDb: -18,
  });
  assert.equal(startMidEntry.avoidMidEntrySlice, true);

  // 3) Kenney Interface Sounds marked digital fallback, NEVER primary_organic, ranks below organic foley
  assert.equal(
    isKenneyDigitalPack({
      sourceName: 'Kenney Interface Sounds (CC0)',
      sourceUrl: 'https://kenney.nl/assets/interface-sounds',
      sourceTitle: 'paper click_001.ogg',
    }),
    true
  );
  assert.equal(
    resolveThemeSourceRole({
      gameCode: 'paper',
      originType: 'licensed_alternative',
      licenseVerified: true,
      licenseInfo: 'CC0 1.0',
      sourceName: 'Kenney Interface Sounds (CC0)',
      sourceUrl: 'https://kenney.nl/assets/interface-sounds',
      sourceTitle: 'paper click_001.ogg',
    }),
    undefined
  );
  assert.equal(
    resolveThemeSourceRole({
      gameCode: 'paper',
      originType: 'licensed_alternative',
      licenseVerified: true,
      licenseInfo: 'CC0 / Public Domain',
      sourceName: 'BigSoundBank (CC0)',
      sourceUrl: 'https://bigsoundbank.com/turned-page-s0164.html',
      sourceTitle: 'Turned Page',
    }),
    'primary_organic'
  );
  assert.equal(
    resolveThemeSourceRole({
      gameCode: 'paper',
      originType: 'licensed_alternative',
      licenseVerified: true,
      licenseInfo: 'CC BY 4.0',
      sourceName: 'Wikimedia Commons',
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:The_sound_of_a_singing_bowl.wav',
      sourceTitle: 'The sound of a singing bowl',
    }),
    'primary_organic'
  );

  const organicScored = scoreCandidateSuggestion(
    {
      gameCode: 'paper',
      originType: 'licensed_alternative',
      sourceClass: 'D',
      catalogSection: 'similar_stock',
      sourceName: 'BigSoundBank (CC0)',
      sourceUrl: 'https://bigsoundbank.com/turned-page-s0164.html',
      sourceTitle: 'Turned Page',
      licenseInfo: 'CC0',
      licenseVerified: true,
      matchedEventIds: ['ui_open'],
      matchedKeywords: ['page', 'paper'],
      dsp: { durationSec: 0.4 } as never,
    },
    'ui_open'
  );
  const kenneyScored = scoreCandidateSuggestion(
    {
      gameCode: 'paper',
      originType: 'licensed_alternative',
      sourceClass: 'D',
      catalogSection: 'similar_stock',
      sourceName: 'Kenney Interface Sounds (CC0)',
      sourceUrl: 'https://kenney.nl/assets/interface-sounds',
      sourceTitle: 'open_002.ogg',
      licenseInfo: 'CC0',
      licenseVerified: true,
      matchedEventIds: ['ui_open'],
      matchedKeywords: ['open', 'paper'],
      dsp: { durationSec: 0.4 } as never,
    },
    'ui_open'
  );
  assert.ok(organicScored.score > kenneyScored.score);
  assert.ok(kenneyScored.badges.includes('Dijital arayüz sesi, organik değil'));
  assert.ok(kenneyScored.badges.includes('dijital yedek'));
});

function makeAutoCuratorCand(overrides: Record<string, any> = {}): any {
  return {
    id: 'C001',
    gameCode: 'paper',
    sourceName: 'BigSoundBank (CC0)',
    sourceTitle: 'Turned Page',
    sourceUrl: 'https://bigsoundbank.com/page.html',
    originType: 'licensed_alternative',
    sourceClass: 'D',
    licenseInfo: 'CC0',
    licenseVerified: true,
    status: 'ready',
    storedFilename: 'c001.wav',
    matchedKeywords: ['paper', 'page'],
    matchedEventIds: ['ui_open'],
    dsp: {
      sampleRateHz: 48000,
      channels: 2,
      durationSec: 0.4,
      peakDbfs: -6,
      rmsDbfs: -18,
      silenceRatio: 0.1,
      clippedSampleCount: 0,
      crestFactorDb: 12,
      spectralCentroidHz: 1800,
      highBandRatio: 0.08,
      speechBandRatio: 0.3,
      tailCutDetected: false,
      waveformPeaks: [0.1, 0.5, 0.2],
    },
    ...overrides,
  };
}

test('Auto-Curator: uniqueness, opposing-pair stem matching, and micro/interaction <= 4 object cap', () => {
  const candidates = [
    makeAutoCuratorCand({ id: 'P1', sourceTitle: 'Wooden drawer opening', matchedKeywords: ['wood', 'drawer', 'open'], matchedEventIds: ['ui_open'], dsp: { ...makeAutoCuratorCand().dsp, durationSec: 0.4, spectralCentroidHz: 1100 } }),
    makeAutoCuratorCand({ id: 'P2', sourceTitle: 'Wooden drawer closing', matchedKeywords: ['wood', 'drawer', 'close'], matchedEventIds: ['ui_close'], dsp: { ...makeAutoCuratorCand().dsp, durationSec: 0.4, spectralCentroidHz: 1150 } }),
    makeAutoCuratorCand({ id: 'P3', sourceTitle: 'Old calculator key #1', matchedKeywords: ['click', 'paper'], matchedEventIds: ['ui_toggle_on', 'ui_click'], dsp: { ...makeAutoCuratorCand().dsp, durationSec: 0.18, spectralCentroidHz: 2400 } }),
    makeAutoCuratorCand({ id: 'P4', sourceTitle: 'Old calculator key #2', matchedKeywords: ['click', 'paper'], matchedEventIds: ['ui_toggle_off'], dsp: { ...makeAutoCuratorCand().dsp, durationSec: 0.19, spectralCentroidHz: 2450 } }),
    makeAutoCuratorCand({ id: 'P5', sourceTitle: 'Mbira note #1', matchedKeywords: ['mbira', 'paper'], matchedEventIds: ['pause'], dsp: { ...makeAutoCuratorCand().dsp, durationSec: 0.8, spectralCentroidHz: 900 } }),
    makeAutoCuratorCand({ id: 'P6', sourceTitle: 'Mbira note #2', matchedKeywords: ['mbira', 'paper'], matchedEventIds: ['resume'], dsp: { ...makeAutoCuratorCand().dsp, durationSec: 0.9, spectralCentroidHz: 920 } }),
    makeAutoCuratorCand({ id: 'P7', sourceTitle: 'Small Bell #1', matchedKeywords: ['bell', 'paper'], matchedEventIds: ['start'], dsp: { ...makeAutoCuratorCand().dsp, durationSec: 3.1, spectralCentroidHz: 1600 } }),
    makeAutoCuratorCand({ id: 'P8', sourceTitle: 'Small Bell #2', matchedKeywords: ['bell', 'paper'], matchedEventIds: ['end'], dsp: { ...makeAutoCuratorCand().dsp, durationSec: 3.5, spectralCentroidHz: 1650 } }),
    makeAutoCuratorCand({ id: 'P9', sourceTitle: 'Ceramic cup tap', matchedKeywords: ['ceramic', 'paper'], matchedEventIds: ['ui_select'], dsp: { ...makeAutoCuratorCand().dsp, durationSec: 0.2, spectralCentroidHz: 2100 } }),
    makeAutoCuratorCand({ id: 'P10', sourceTitle: 'Lamp switch click', matchedKeywords: ['lamp', 'switch', 'paper'], matchedEventIds: ['ui_hover'], dsp: { ...makeAutoCuratorCand().dsp, durationSec: 0.12, spectralCentroidHz: 3200 } }),
    makeAutoCuratorCand({ id: 'P11', sourceTitle: 'Metal zip sound', matchedKeywords: ['metal', 'paper'], matchedEventIds: ['ui_slider'], dsp: { ...makeAutoCuratorCand().dsp, durationSec: 0.2, spectralCentroidHz: 4100 } }),
  ];

  const plan = planThemeAutoCuration({
    gameCode: 'paper',
    candidates,
    existingFinals: [],
    mode: 'rebuild_all',
    gameOnlyMode: false,
  });

  // Uniqueness: no candidate reused across any two planned slots
  const usedIds = plan.planned.map((p) => p.candidateId);
  assert.equal(new Set(usedIds).size, usedIds.length);

  // Opposing pairs match same object stem
  const openClose = plan.opposingPairs.find((p) => p.eventA === 'ui_open' && p.eventB === 'ui_close');
  assert.equal(openClose?.candidateA, 'P1');
  assert.equal(openClose?.candidateB, 'P2');
  assert.equal(openClose?.matchType, 'same_object_stem');

  const togglePair = plan.opposingPairs.find((p) => p.eventA === 'ui_toggle_on' && p.eventB === 'ui_toggle_off');
  assert.equal(togglePair?.matchType, 'same_object_stem');

  // Diversity cap strictly <= 4 distinct object families for micro/interaction
  assert.ok(
    plan.report.microDistinctObjectCount <= MAX_MICRO_INTERACTION_OBJECTS,
    `Expected <= ${MAX_MICRO_INTERACTION_OBJECTS} micro/interaction objects, got ${plan.report.microDistinctObjectCount}: ${plan.report.microDistinctObjects.join(', ')}`
  );
});

test('Auto-Curator: hard exclusions (vocal, clipping, weapon/fail semantic, tailCut signature, franchise_other_game, Kenney on Paper)', () => {
  const vocal = evaluateCandidateForAutoCurator(
    makeAutoCuratorCand({ id: 'V1', vocalStatus: 'vocal' }),
    'start',
    { gameOnlyMode: false }
  );
  assert.equal(vocal.excluded, true);
  assert.ok(vocal.hardExclusions.some((e) => e.includes('vokal')));

  const clipped = evaluateCandidateForAutoCurator(
    makeAutoCuratorCand({
      id: 'CL1',
      dsp: { ...makeAutoCuratorCand().dsp, clippedSampleCount: 4, peakDbfs: 0 },
    }),
    'ui_click',
    { gameOnlyMode: false }
  );
  assert.equal(clipped.excluded, true);
  assert.ok(clipped.hardExclusions.some((e) => e.includes('clipping')));

  const weaponFail = evaluateCandidateForAutoCurator(
    makeAutoCuratorCand({
      id: 'WF1',
      gameCode: 'cyberpunk',
      originType: 'original_game',
      sourceClass: 'A',
      sourceTitle: 'ui_jingle_quest_failed gun shot',
    }),
    'end',
    { gameOnlyMode: true }
  );
  assert.equal(weaponFail.excluded, true);
  assert.ok(weaponFail.hardExclusions.some((e) => e.includes('olumsuz') || e.includes('ilgisiz')));

  const sigTailCut = evaluateCandidateForAutoCurator(
    makeAutoCuratorCand({
      id: 'TC1',
      gameCode: 'cyberpunk',
      originType: 'original_game',
      sourceClass: 'A',
      sourceTitle: 'ui_jingle_press_to_continue',
      dsp: { ...makeAutoCuratorCand().dsp, durationSec: 2.5, tailCutDetected: true },
    }),
    'start',
    { gameOnlyMode: true }
  );
  assert.equal(sigTailCut.excluded, true);
  assert.ok(sigTailCut.hardExclusions.some((e) => e.includes('tailCut')));

  const otherGame = evaluateCandidateForAutoCurator(
    makeAutoCuratorCand({
      id: 'OG1',
      gameCode: 'rdr2',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      catalogSection: 'franchise_other_game',
      isSeriesOtherGame: true,
      sourceTitle: 'Red Dead Redemption - Undead Nightmare',
    }),
    'start',
    { gameOnlyMode: true }
  );
  assert.equal(otherGame.excluded, true);

  const kenney = evaluateCandidateForAutoCurator(
    makeAutoCuratorCand({
      id: 'KN1',
      gameCode: 'paper',
      sourceName: 'Kenney Interface Sounds (CC0)',
      sourceUrl: 'https://kenney.nl/assets/interface-sounds',
      sourceTitle: 'click_001.ogg',
    }),
    'ui_click',
    { gameOnlyMode: false }
  );
  assert.equal(kenney.excluded, true);
  assert.equal(kenney.familyStatus, 'out_of_family');
  assert.ok(kenney.badges.includes('aile dışı'));
});

test('Auto-Curator: locks preserved on rebuild_all, existing preserved on fill_empty, gameOnlyMode & RDR2 stock fallback note', () => {
  const lockedCand = makeAutoCuratorCand({
    id: 'LK1',
    gameCode: 'cyberpunk',
    originType: 'original_game',
    sourceClass: 'A',
    sourceName: 'SoundDB',
    sourceTitle: 'ui_menu_mouse_click',
    matchedKeywords: ['ui_menu', 'click'],
    dsp: { ...makeAutoCuratorCand().dsp, durationSec: 0.05 },
  });
  const altCand = makeAutoCuratorCand({
    id: 'ALT1',
    gameCode: 'cyberpunk',
    originType: 'original_game',
    sourceClass: 'A',
    sourceName: 'SoundDB',
    sourceTitle: 'ui_menu_onpress',
    matchedKeywords: ['ui_menu', 'click', 'select'],
    dsp: { ...makeAutoCuratorCand().dsp, durationSec: 0.09 },
  });
  const existingLockedFinal: any = {
    id: 'FLK1',
    gameCode: 'cyberpunk',
    category: 'ui_click',
    eventId: 'ui_click',
    eventClass: 'micro',
    slotIndex: 1,
    candidateId: 'LK1',
    outputFilename: 'cyberpunk_ui_click_01.wav',
    isLocked: true,
    originType: 'original_game',
    sourceClass: 'A',
    familyStatus: 'in_family',
    objectFamily: 'cp_hud_menu',
    verification: { measuredDurationSec: 0.05 },
  };
  const existingUnlockedFinal: any = {
    ...existingLockedFinal,
    id: 'FUNLK1',
    isLocked: false,
  };

  // rebuild_all preserves locked slot
  const rebuildPlan = planThemeAutoCuration({
    gameCode: 'cyberpunk',
    candidates: [lockedCand, altCand],
    existingFinals: [existingLockedFinal],
    mode: 'rebuild_all',
    gameOnlyMode: true,
  });
  assert.equal(rebuildPlan.preservedLockedCount, 1);
  assert.equal(rebuildPlan.planned.some((p) => p.eventId === 'ui_click'), false);

  // fill_empty preserves unlocked existing slot
  const fillPlan = planThemeAutoCuration({
    gameCode: 'cyberpunk',
    candidates: [lockedCand, altCand],
    existingFinals: [existingUnlockedFinal],
    mode: 'fill_empty',
    gameOnlyMode: true,
  });
  assert.equal(fillPlan.preservedExistingCount, 1);
  assert.equal(fillPlan.planned.some((p) => p.eventId === 'ui_click'), false);

  // RDR2 gameOnlyMode=true leaves micro UI MISSING when only stock exists; gameOnlyMode=false picks RDR2-family stock with note
  const rdrStock = makeAutoCuratorCand({
    id: 'RDS1',
    gameCode: 'rdr2',
    originType: 'licensed_alternative',
    sourceClass: 'D',
    sourceName: 'BigSoundBank (CC0)',
    sourceTitle: 'Wooden latch click',
    matchedKeywords: ['wood', 'latch', 'click'],
    matchedEventIds: ['ui_click'],
    dsp: { ...makeAutoCuratorCand().dsp, durationSec: 0.14, spectralCentroidHz: 1100 },
  });
  const rdrGameOnly = planThemeAutoCuration({
    gameCode: 'rdr2',
    candidates: [rdrStock],
    existingFinals: [],
    mode: 'rebuild_all',
    gameOnlyMode: true,
  });
  assert.equal(rdrGameOnly.planned.length, 0);
  assert.ok(rdrGameOnly.report.missingEventIds.includes('ui_click'));

  const rdrWithStock = planThemeAutoCuration({
    gameCode: 'rdr2',
    candidates: [rdrStock],
    existingFinals: [],
    mode: 'rebuild_all',
    gameOnlyMode: false,
  });
  const uiClickPlan = rdrWithStock.planned.find((p) => p.eventId === 'ui_click');
  assert.ok(uiClickPlan, 'Expected RDR2 stock fallback to fill ui_click when gameOnlyMode=false');
  assert.equal(uiClickPlan?.evaluation.isStockFallback, true);
  assert.equal(uiClickPlan?.evaluation.stockFallbackNote, 'stok (RDR2 UI sesi bulunamadı)');
});





