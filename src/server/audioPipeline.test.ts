import { computeSha256Hex } from './fileTools';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import {
  analyzePcmSignal,
  decodeToFloat32Pcm,
  detectSilenceSliceSuggestions,
  formatSourceAudioFormat,
  masterSegmentToWav,
  probeAudioFile,
  TARGET_SAMPLE_RATE,
  verifyWavFile,
  writePcm16Wav,
} from './audioDsp';
import {
  buildAuditionBundleZip,
  buildInteractionStressReel,
  buildPass1AuditionReels,
  buildPass2FinalAuditionReel,
  buildReferenceAuditionReel,
} from './auditionReel';
import {
  buildEventDurationSearchWindow,
  evaluateAntiSlop,
  getMissingEventSearchPlan,
  ingestExternalSourcesFromList,
  normalizeAntiSlopText,
  parseBigSoundBankSearchHtml,
  parseFreesoundSearchHtml,
  runAutonomousAudioResearch,
  scoreDiscoveryHit,
  simplifyFreesoundQuery,
} from './researchEngine';
import {
  parseDs2OdradekSources,
  parseEldenRingWwiseSources,
  parseGta6ExplorerHtml,
  parseRdr2LuaFiles,
  parseWitcher3RedkitConfluence,
  verifyBinaryAudioBuffer,
} from './sourceAdapters';
import {
  CREDITS_FILENAME,
  buildAndVerifyZipArchive,
  buildCreditsText,
  buildManifestObject,
  verifyZipBuffer,
} from './zipPackager';
import { PipelineStore } from './pipelineStore';
import { AudioCacheManager } from './audioCache';
import { buildCoverageMatrix, computeRecommendedSelectionsForTheme } from './coverageMatrix';
import { PoliteHttpClient, isPathAllowedByRobots, parseRetryAfterMs, parseRobotsTxt } from './politenessClient';
import {
  runCatalogV5Scan,
  safeExtractAudioZipPackage,
  scanArchiveOrgAdapter,
  scanCyberpunkSoundDbAdapter,
} from './catalogAdapters';
import { runFlowComplianceAudit, validateManifestWithAjv } from './flowCompliance';
import { validatePass1NeonJson, validatePass2ReviewJson } from '../shared/neonProtocol';
import { computeOverlappingWindows } from '../shared/rules';
import { guessEventFromFilename } from '../shared/soundDictionary';
import type { CandidateAudio, FinalSoundAsset, SoundEventId } from '../shared/types';

async function createSynthWav(
  filePath: string,
  durationSec: number,
  sr: number,
  channels: number,
  freqHz: number,
  activeStart: number,
  activeEnd: number,
  dcOffset = 0,
  amplitude = 0.62
): Promise<void> {
  const totalFrames = Math.round(sr * durationSec);
  const samples = new Float32Array(totalFrames * channels);
  for (let f = 0; f < totalFrames; f++) {
    const t = f / sr;
    let val = dcOffset;
    if (t >= activeStart && t <= activeEnd) {
      const localT = t - activeStart;
      const env = Math.min(1, localT / 0.01) * Math.exp(-localT * 2.4);
      val +=
        env *
        (amplitude * Math.sin(2 * Math.PI * freqHz * localT) +
          amplitude * 0.35 * Math.sin(2 * Math.PI * freqHz * 1.5 * localT));
    }
    for (let ch = 0; ch < channels; ch++) {
      samples[f * channels + ch] = Math.max(-0.99, Math.min(0.99, val * (ch === 0 ? 1 : 0.94)));
    }
  }
  await writePcm16Wav(filePath, samples, sr, channels);
}

test('End-to-end Zero-API V3 pipeline: Reference Reel + Audition Reel Bundle -> Multi-Event Master & 4-Tier Loudness -> Stress Reel -> V3 Manifest 3.1.0 & ZIP', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-zeroapi-v3-'));
  try {
    const candDir = path.join(tmpDir, 'candidates');
    const reelsDir = path.join(tmpDir, 'reels');
    const masterDir = path.join(tmpDir, 'mastered');
    await fs.mkdir(candDir, { recursive: true });
    await fs.mkdir(reelsDir, { recursive: true });
    await fs.mkdir(masterDir, { recursive: true });

    const origRefPath = path.join(candDir, 'CP001_ref_kiroshi.wav');
    const origClickPath = path.join(candDir, 'CP002_ui_click.wav');
    const origEndPath = path.join(candDir, 'CP003_end_resolve.wav');
    await createSynthWav(origRefPath, 0.45, 44100, 1, 920, 0.02, 0.35, 0.0);
    await createSynthWav(origClickPath, 0.6, 48000, 2, 1200, 0.02, 0.18, 0.02);
    await createSynthWav(origEndPath, 2.5, 48000, 2, 330, 0.2, 2.1, 0.04);

    const origClickHashBefore = computeSha256Hex(await fs.readFile(origClickPath));
    const origEndHashBefore = computeSha256Hex(await fs.readFile(origEndPath));

    const buildCandidate = async (
      id: string,
      filePath: string,
      hint: 'start' | 'end',
      isReference = false,
      referenceId?: string
    ): Promise<CandidateAudio> => {
      const buf = await fs.readFile(filePath);
      const probe = await probeAudioFile(filePath);
      const pcm = await decodeToFloat32Pcm(filePath, probe.sampleRateHz, probe.channels);
      const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, Math.min(2, probe.channels));
      return {
        id,
        gameCode: 'cyberpunk',
        targetCategoryHint: hint,
        targetEventHint: isReference ? 'ui_select' : hint,
        originType: isReference ? 'original_game' : 'user_upload',
        sourceClass: isReference ? 'A' : 'B',
        isReference,
        referenceId,
        sha256: computeSha256Hex(buf),
        magicFormat: 'wav',
        sourceName: isReference ? 'SoundDB Referans' : 'Yerel Test Arşivi',
        sourceTitle: path.parse(filePath).name,
        sourceAuthor: 'Tester',
        sourceUrl: `local-upload://${path.basename(filePath)}`,
        licenseInfo: isReference ? 'PROPRIETARY_GAME_AUDIO_REFERENCE' : 'CC0 Test',
        licenseVerified: !isReference,
        originalFilename: path.basename(filePath),
        storedFilename: path.basename(filePath),
        mimeType: 'audio/wav',
        fileSizeBytes: buf.byteLength,
        dsp,
        segments: computeOverlappingWindows(dsp.durationSec, 12, 2, 3),
        status: 'collected',
        createdAt: new Date().toISOString(),
      };
    };

    const refCand = await buildCandidate('CP001', origRefPath, 'start', true, 'REF001');
    const clickCand = await buildCandidate('CP002', origClickPath, 'start');
    const endCand = await buildCandidate('CP003', origEndPath, 'end');

    // 1. Build Reference Audition Reel & Pass 1 Audition Reel bundled together
    const refReel = await buildReferenceAuditionReel(
      'cyberpunk',
      [refCand, clickCand, endCand],
      (c) => path.join(candDir, c.storedFilename),
      reelsDir
    );
    assert.ok(refReel);
    assert.equal(refReel!.entries.length, 1);
    assert.equal(refReel!.entries[0].candidateId, 'REF001');

    const refProbe = await probeAudioFile(path.join(reelsDir, refReel!.reelFilename));
    assert.ok(refProbe.durationSec >= 0.3);

    const pass1Batches = await buildPass1AuditionReels(
      'cyberpunk',
      [refCand, clickCand, endCand],
      (c) => path.join(candDir, c.storedFilename),
      reelsDir,
      undefined,
      { scope: 'PREMIUM', referenceReel: refReel }
    );
    assert.equal(pass1Batches.length, 1);
    const batch = pass1Batches[0];
    assert.equal(batch.referenceEntriesCount, 1);
    assert.ok(batch.promptText.includes('REF001'));

    // Verify 1-click bundle ZIP automatically includes reference_reel.mp3 & reference_manifest.json!
    const bundleBuf = await buildAuditionBundleZip(batch, reelsDir);
    const bundleZip = new AdmZip(bundleBuf);
    const bundleNames = bundleZip.getEntries().map((e) => e.entryName).sort();
    assert.deepEqual(bundleNames, [
      'audition_manifest.json',
      'audition_reel.mp3',
      'neon_analysis_prompt.txt',
      'reference_manifest.json',
      'reference_reel.mp3',
    ]);

    // 2. Validate V3 Multi-Event Neon JSON referencing REF001
    const validRefSet = new Set(['REF001']);
    const externalNeonJson = JSON.stringify({
      batchId: 'CP-B01',
      themeId: 'cyberpunk',
      scope: 'PREMIUM',
      selections: [
        {
          candidateId: 'CP002',
          themeId: 'cyberpunk',
          eventId: 'ui_click',
          sourceClass: 'B',
          referenceIds: ['REF001'],
          sourceStartSec: 0.02,
          sourceEndSec: 0.11,
          overallScore: 90,
          confidence: 0.92,
          aestheticReason: 'REF001 ile uyumlu mikro HUD tıklaması.',
          suggestedFadeInMs: 4,
          suggestedFadeOutMs: 28,
        },
        {
          candidateId: 'CP003',
          themeId: 'cyberpunk',
          eventId: 'end',
          variantIndex: 1,
          sourceClass: 'B',
          referenceIds: ['REF001'],
          sourceStartSec: 0.2,
          sourceEndSec: 1.9,
          overallScore: 93,
          confidence: 0.94,
          aestheticReason: 'Sıcak analog synth odak kapanışı.',
          suggestedFadeInMs: 10,
          suggestedFadeOutMs: 160,
        },
      ],
    });

    const durationMap = new Map([
      ['CP001', refCand.dsp.durationSec],
      ['CP002', clickCand.dsp.durationSec],
      ['CP003', endCand.dsp.durationSec],
    ]);
    const validation = validatePass1NeonJson(
      externalNeonJson,
      'cyberpunk',
      pass1Batches,
      durationMap,
      validRefSet
    );
    assert.equal(validation.valid, true, validation.issues.map((i) => i.message).join('; '));

    // 3. Master from UNTOUCHED originals enforcing 4-tier relative loudness (micro -17 dB vs signature 0 dB)
    const masteredClickPath = path.join(masterDir, 'cyberpunk_ui_click_01.wav');
    const masteredEndPath = path.join(masterDir, 'cyberpunk_end_01.wav');

    const mClick = await masterSegmentToWav(origClickPath, masteredClickPath, {
      proposedStartSec: validation.parsed!.selections[0].sourceStartSec,
      proposedEndSec: validation.parsed!.selections[0].sourceEndSec,
      category: 'start',
      eventId: 'ui_click',
      eventClass: 'micro',
      relativeGainDb: -17,
      preserveChannels: clickCand.dsp.channels,
      fadeInMs: 4,
      fadeOutMs: 28,
    });
    const mEnd = await masterSegmentToWav(origEndPath, masteredEndPath, {
      proposedStartSec: validation.parsed!.selections[1].sourceStartSec,
      proposedEndSec: validation.parsed!.selections[1].sourceEndSec,
      category: 'end',
      eventId: 'end',
      eventClass: 'signature',
      relativeGainDb: 0,
      preserveChannels: endCand.dsp.channels,
      fadeInMs: 10,
      fadeOutMs: 160,
    });

    assert.equal(mClick.verification.passed, true, mClick.verification.issues.join('; '));
    assert.equal(mEnd.verification.passed, true, mEnd.verification.issues.join('; '));
    assert.equal(mClick.verification.sampleRateHz, TARGET_SAMPLE_RATE);
    assert.equal(mEnd.verification.channels, 2);
    // 4-tier loudness check: micro (-17 dB) peak must stay <= -19.8 dBFS and well below signature (0 dB)!
    assert.ok(
      mClick.verification.peakDbfs <= -19.8 && mEnd.verification.peakDbfs <= -2.95,
      `Expected micro peak <= -19.8 & signature <= -2.95, got micro=${mClick.verification.peakDbfs}, sig=${mEnd.verification.peakDbfs}`
    );
    assert.ok(mEnd.verification.peakDbfs > mClick.verification.peakDbfs + 14);
    assert.ok(
      mEnd.verification.perceptualLufsApprox > mClick.verification.perceptualLufsApprox + 6,
      `Expected end LUFS > click LUFS + 6, got end=${mEnd.verification.perceptualLufsApprox}, click=${mClick.verification.perceptualLufsApprox}`
    );

    // Originals byte-for-byte untouched
    assert.equal(computeSha256Hex(await fs.readFile(origClickPath)), origClickHashBefore);
    assert.equal(computeSha256Hex(await fs.readFile(origEndPath)), origEndHashBefore);

    const finals: FinalSoundAsset[] = [
      {
        id: 'CP_F01',
        candidateId: 'CP002',
        gameCode: 'cyberpunk',
        category: 'start',
        eventId: 'ui_click',
        eventClass: 'micro',
        relativeGainDb: -17,
        slotIndex: 1,
        outputFilename: 'cyberpunk_ui_click_01.wav',
        relativeZipPath: 'cyberpunk/cyberpunk_ui_click_01.wav',
        sha256: mClick.sha256,
        sourceName: clickCand.sourceName,
        sourceTitle: clickCand.sourceTitle,
        sourceAuthor: clickCand.sourceAuthor,
        sourceUrl: clickCand.sourceUrl,
        originType: clickCand.originType,
        sourceClass: 'B',
        licenseInfo: clickCand.licenseInfo,
        licenseVerified: true,
        originalFile: clickCand.originalFilename,
        trimStartSec: mClick.snappedStartSec,
        trimEndSec: mClick.snappedEndSec,
        appliedFadeInMs: mClick.appliedFadeInMs,
        appliedFadeOutMs: mClick.appliedFadeOutMs,
        snappedToTransient: mClick.snappedToTransient,
        verification: mClick.verification,
        waveformPeaks: mClick.waveformPeaks,
        neonAnalysis: {
          batchId: 'CP-B01',
          score: 90,
          confidence: 0.92,
          referenceIds: ['REF001'],
          referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED',
          aestheticReason: 'REF001 uyumlu mikro klik.',
          alternativeCandidates: [],
          importedAt: new Date().toISOString(),
        },
        masteredAt: new Date().toISOString(),
      },
      {
        id: 'CP_F02',
        candidateId: 'CP003',
        gameCode: 'cyberpunk',
        category: 'end',
        eventId: 'end',
        eventClass: 'signature',
        relativeGainDb: 0,
        slotIndex: 1,
        outputFilename: 'cyberpunk_end_01.wav',
        relativeZipPath: 'cyberpunk/cyberpunk_end_01.wav',
        sha256: mEnd.sha256,
        sourceName: endCand.sourceName,
        sourceTitle: endCand.sourceTitle,
        sourceAuthor: endCand.sourceAuthor,
        sourceUrl: endCand.sourceUrl,
        originType: endCand.originType,
        sourceClass: 'B',
        licenseInfo: endCand.licenseInfo,
        licenseVerified: true,
        originalFile: endCand.originalFilename,
        trimStartSec: mEnd.snappedStartSec,
        trimEndSec: mEnd.snappedEndSec,
        appliedFadeInMs: mEnd.appliedFadeInMs,
        appliedFadeOutMs: mEnd.appliedFadeOutMs,
        snappedToTransient: mEnd.snappedToTransient,
        verification: mEnd.verification,
        waveformPeaks: mEnd.waveformPeaks,
        neonAnalysis: {
          batchId: 'CP-B01',
          score: 93,
          confidence: 0.94,
          referenceIds: ['REF001'],
          referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED',
          aestheticReason: 'Sıcak synth çözülmesi.',
          alternativeCandidates: [],
          importedAt: new Date().toISOString(),
        },
        masteredAt: new Date().toISOString(),
      },
    ];

    // 4. Pass 2 Reel & Interaction Stress Reel generation + FFprobe verification
    const pass2Reel = await buildPass2FinalAuditionReel(
      'cyberpunk',
      finals,
      (asset) => path.join(masterDir, asset.outputFilename),
      reelsDir
    );
    assert.ok(pass2Reel);

    const stressReel = await buildInteractionStressReel(
      'cyberpunk',
      finals,
      (asset) => path.join(masterDir, asset.outputFilename),
      reelsDir
    );
    assert.ok(stressReel);
    assert.equal(stressReel!.pass, 'stress');
    assert.ok(stressReel!.entries.length >= 11); // 10x ui_click + 1x end
    const stressProbe = await probeAudioFile(path.join(reelsDir, stressReel!.reelFilename));
    assert.ok(stressProbe.durationSec >= 2.0);

    // 5. Final V3 ZIP Packaging + Honest Missing Event Reporting
    const zipResult = await buildAndVerifyZipArchive(
      finals,
      (asset) => path.join(masterDir, asset.outputFilename),
      undefined,
      { scope: 'PREMIUM', includedThemes: ['cyberpunk'] }
    );
    assert.equal(zipResult.verification.valid, true, zipResult.verification.issues.join('; '));
    assert.equal(zipResult.verification.sha256VerifiedCount, 2);
    assert.equal(zipResult.verification.manifestPresent, true);
    assert.equal(zipResult.verification.integrationSpecPresent, true);
    assert.equal(zipResult.verification.creditsPresent, true);
    assert.equal(zipResult.verification.entryCount, 5); // 2 WAVs + manifest.json + FLOW_AUDIO_INTEGRATION_SPEC.md + CREDITS.txt
    const exportedZip = new AdmZip(zipResult.buffer);
    const exportedSpecEntry = exportedZip.getEntry('FLOW_AUDIO_INTEGRATION_SPEC.md');
    assert.ok(exportedSpecEntry, 'FLOW_AUDIO_INTEGRATION_SPEC.md must exist at ZIP root');
    assert.equal(
      exportedSpecEntry.getData().toString('utf-8'),
      await fs.readFile(path.resolve(process.cwd(), 'FLOW_AUDIO_INTEGRATION_SPEC.md'), 'utf-8')
    );
    await assert.rejects(
      () =>
        buildAndVerifyZipArchive(
          finals,
          (asset) => path.join(masterDir, asset.outputFilename),
          undefined,
          {
            scope: 'PREMIUM',
            includedThemes: ['cyberpunk'],
            integrationSpecPath: path.join(tmpDir, 'NONEXISTENT_SPEC.md'),
          }
        ),
      /FLOW_AUDIO_INTEGRATION_SPEC\.md bulunamadı/
    );
    assert.equal(zipResult.manifest.schemaVersion, '3.1.0');
    const clickEntry = zipResult.manifest.entries.find((e) => e.eventId === 'ui_click');
    const endEntry = zipResult.manifest.entries.find((e) => e.eventId === 'end');
    assert.equal(clickEntry?.category, 'micro');
    assert.equal(clickEntry?.eventGroup, 'micro_ui');
    assert.equal(clickEntry?.relativePlaybackGainDb, 0);
    assert.equal(clickEntry?.embeddedGainDb, -17);
    assert.equal(clickEntry?.coreLockMs, undefined);
    assert.equal(endEntry?.category, 'end');
    assert.equal(endEntry?.eventGroup, 'focus_cognitive');
    assert.equal(endEntry?.relativePlaybackGainDb, 0);
    assert.equal(endEntry?.embeddedGainDb, 0);
    assert.equal(endEntry?.coreLockMs, 400);
    assert.equal(zipResult.manifest.playbackContract.aliasMap?.ui_dropdown, 'ui_open');
    assert.equal(zipResult.manifest.playbackContract.aliasMap?.last_10s_warning, 'notification');
    assert.equal(zipResult.manifest.playbackContract.aliasMap?.cycle_complete, 'end');
    assert.equal(zipResult.manifest.playbackContract.aliasMap?.level_up, 'start');
    assert.deepEqual(zipResult.manifest.playbackContract.profiles.CALM.allowedEventIds, [
      'start',
      'end',
      'pause',
      'resume',
      'break_start',
      'break_end',
      'cycle_complete',
      'long_break',
    ]);
    assert.equal(zipResult.manifest.playbackContract.profiles.PREMIUM.allowedEventIds, undefined);
    assert.equal(zipResult.manifest.playbackContract.profiles.IMMERSIVE.allowedEventIds, undefined);
    assert.ok(zipResult.manifest.missingEventIdsByTheme.cyberpunk?.includes('pause'));
    assert.ok(!zipResult.manifest.missingEventIdsByTheme.cyberpunk?.includes('ui_click'));
    assert.ok(zipResult.manifest.missingEventIdsByTheme.cyberpunk?.includes('end'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Multi-source missing-event discovery parses BigSoundBank CC0, blocks off-identity slop, enforces duration windows, and covers secondary events', () => {
  const bsbHtml = `
    <div class='resultat_0'>
      <h2><a href='/turned-page-s0164.html'>Turned Page</a></h2>
      <audio><source src="/UPLOAD/mp3/0164.mp3" type="audio/mpeg"></audio>
      </div></div><div>Page of a book being turned. <a href='/search?CatID=PAPRHndl'>PAPRHndl</a>. Length: 00:01.</div>
    </div>
    <div class='resultat_0'>
      <h2><a href='/boing-cartoon-8-s2284.html'>Boing Cartoon #8</a></h2>
      <audio><source src="/UPLOAD/mp3/2284.mp3" type="audio/mpeg"></audio>
      </div></div><div>Sound of a harp imitating the bounce in a cartoon. <a href='/search?CatID=TOONBoing'>TOONBoing</a>. Length: 00:02.</div>
    </div>
  `;

  const parsed = parseBigSoundBankSearchHtml(bsbHtml);
  assert.equal(parsed.length, 1, 'TOONBoing cartoon entry must be auto-rejected');
  assert.equal(parsed[0].title, 'Turned Page');
  assert.equal(parsed[0].downloadUrl, 'https://bigsoundbank.com/UPLOAD/mp3/0164.mp3');
  assert.equal(parsed[0].durationHintSec, 1);
  assert.equal(parsed[0].sourceName, 'BigSoundBank (CC0)');

  // Duration window derived from SOUND_EVENT_MAP prevents KAYNAK_KISA for non-micro events
  const notifWin = buildEventDurationSearchWindow('notification');
  assert.equal(notifWin.minSec, 0.8);
  assert.ok(notifWin.dspMinAcceptedSec >= 0.7);
  assert.ok(notifWin.freesoundFilter.includes('duration:[0.8 TO'));

  const toggleWin = buildEventDurationSearchWindow('ui_toggle_on');
  assert.equal(toggleWin.minSec, 0.2);

  const clickWin = buildEventDurationSearchWindow('ui_click');
  assert.ok(clickWin.minSec < 0.1, 'Micro ui_click allows short crisp hits');

  // Theme anti-slop pre-filter & relevance scorer
  const w3Plan = getMissingEventSearchPlan('witcher3', 'notification');
  const goodHarpScore = scoreDiscoveryHit(
    {
      id: 'fs_1',
      sourceName: 'Freesound',
      title: 'Celtic Harp Single Note Warm Decay',
      author: 'bard',
      pageUrl: 'https://freesound.org/people/bard/sounds/1/',
      downloadUrl: 'https://cdn.freesound.org/previews/1/1-hq.mp3',
      licenseInfo: 'Creative Commons 0',
      description: 'Acoustic wooden harp pluck with natural resonance',
      durationHintSec: 1.5,
    },
    'witcher3',
    'notification',
    w3Plan.roleKeywords,
    w3Plan.durationWindow
  );
  assert.ok(goodHarpScore >= 80, `Authentic Witcher 3 harp should score high (got ${goodHarpScore})`);

  const magicSlopScore = scoreDiscoveryHit(
    {
      id: 'fs_2',
      sourceName: 'Freesound',
      title: 'Magic Harp Level Up Sparkle',
      author: 'slop',
      pageUrl: 'https://freesound.org/people/slop/sounds/2/',
      downloadUrl: 'https://cdn.freesound.org/previews/2/2-hq.mp3',
      licenseInfo: 'Creative Commons 0',
      description: 'Fairy twinkle magic chime',
      durationHintSec: 1.4,
    },
    'witcher3',
    'notification',
    w3Plan.roleKeywords,
    w3Plan.durationWindow
  );
  assert.equal(magicSlopScore, -1, 'Fairy/Magic Level Up slop must be hard-blocked for Witcher 3');

  const cabbageScore = scoreDiscoveryHit(
    {
      id: 'fs_3',
      sourceName: 'Freesound',
      title: 'Cabbage hitting wooden doorframe',
      author: 'foley',
      pageUrl: 'https://freesound.org/people/foley/sounds/3/',
      downloadUrl: 'https://cdn.freesound.org/previews/3/3-hq.mp3',
      licenseInfo: 'Creative Commons 0',
      description: 'wet thud',
      durationHintSec: 1.0,
    },
    'witcher3',
    'error',
    getMissingEventSearchPlan('witcher3', 'error').roleKeywords,
    buildEventDurationSearchWindow('error')
  );
  assert.equal(cabbageScore, -1, 'Cabbage foley must be hard-blocked');

  const cpPlan = getMissingEventSearchPlan('cyberpunk', 'pause');
  const chiptuneScore = scoreDiscoveryHit(
    {
      id: 'fs_4',
      sourceName: 'Freesound',
      title: '8-bit Chiptune Retro Arcade Power Down',
      author: 'retro',
      pageUrl: 'https://freesound.org/people/retro/sounds/4/',
      downloadUrl: 'https://cdn.freesound.org/previews/4/4-hq.mp3',
      licenseInfo: 'Creative Commons 0',
      description: 'square wave beep',
      durationHintSec: 0.9,
    },
    'cyberpunk',
    'pause',
    cpPlan.roleKeywords,
    cpPlan.durationWindow
  );
  assert.equal(chiptuneScore, -1, '8-bit chiptune arcade slop must be hard-blocked for Cyberpunk');

  // Secondary event fallback inheritance (e.g. app_welcome inherits theme_switch queries for cyberpunk)
  const welcomePlan = getMissingEventSearchPlan('cyberpunk', 'app_welcome');
  assert.ok(welcomePlan.freesoundQueries.length >= 3);
  assert.equal(welcomePlan.durationWindow.minSec, 1.5);
});


test('verifyWavFile catches clipping/ceiling breach (> -3 dBFS), silent WAVs, and NaN PCM', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-dsp-checks-'));
  try {
    // 1. Over-limit / clipping peak (-0.5 dBFS > -3.0 ceiling)
    const loudPath = path.join(tmpDir, 'too_loud.wav');
    await createSynthWav(loudPath, 0.5, 48000, 1, 440, 0.05, 0.45, 0, 0.95);
    const loudCheck = await verifyWavFile(loudPath);
    assert.equal(loudCheck.report.passed, false);
    assert.equal(loudCheck.report.hasClipping, true);

    // 2. Completely silent WAV
    const silentPath = path.join(tmpDir, 'silent.wav');
    await writePcm16Wav(silentPath, new Float32Array(24000), 48000, 1);
    const silentCheck = await verifyWavFile(silentPath);
    assert.equal(silentCheck.report.passed, false);
    assert.equal(silentCheck.report.isEmptyPcm, true);

    // 3. NaN & silence via analyzePcmSignal
    const nanReport = analyzePcmSignal(new Float32Array([0, Number.NaN, 0.2, -0.2]), 48000, 1);
    assert.equal(nanReport.hasNaN, true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('verifyBinaryAudioBuffer rejects HTML/JSON disguised as audio and computes SHA-256', () => {
  const htmlRes = verifyBinaryAudioBuffer(
    Buffer.from('<!DOCTYPE html><html><body>' + 'x'.repeat(300) + '</body></html>'),
    'audio/mpeg'
  );
  assert.equal(htmlRes.valid, false);
  assert.equal(htmlRes.detectedFormat, 'html');
  assert.equal(htmlRes.sha256.length, 64);

  const jsonMimeRes = verifyBinaryAudioBuffer(
    Buffer.from('{"status":"error",' + '"pad":"' + 'a'.repeat(300) + '"}'),
    'application/json'
  );
  assert.equal(jsonMimeRes.valid, false);
});

test('verifyZipBuffer rejects corrupt ZIPs, manifest count mismatches, and SHA-256 tampering', () => {
  // 1. Corrupt ZIP buffer
  const corruptRes = verifyZipBuffer(Buffer.from('NOT_A_ZIP_FILE'), ['cyberpunk/a.wav']);
  assert.equal(corruptRes.valid, false);

  // 2. Manifest-to-ZIP mismatch & SHA-256 mismatch
  const zip = new AdmZip();
  const fakeWav = Buffer.alloc(60);
  fakeWav.write('RIFF', 0, 'ascii');
  fakeWav.write('WAVE', 8, 'ascii');
  zip.addFile('cyberpunk/cyberpunk_start_01.wav', fakeWav);
  zip.addFile(
    'manifest.json',
    Buffer.from(
      JSON.stringify({
        schemaVersion: '3.0.0',
        entries: [
          {
            gameCode: 'cyberpunk',
            outputFilename: 'cyberpunk_start_01.wav',
            relativePath: 'cyberpunk/cyberpunk_start_01.wav',
            sha256: '0000000000000000000000000000000000000000000000000000000000000000',
          },
          {
            gameCode: 'cyberpunk',
            outputFilename: 'cyberpunk_end_01.wav',
            relativePath: 'cyberpunk/cyberpunk_end_01.wav',
            sha256: '1111111111111111111111111111111111111111111111111111111111111111',
          },
        ],
      }),
      'utf-8'
    )
  );
  const mismatchCheck = verifyZipBuffer(zip.toBuffer(), ['cyberpunk/cyberpunk_start_01.wav']);
  assert.equal(mismatchCheck.valid, false);
  assert.equal(mismatchCheck.integrationSpecPresent, false);
  assert.ok(mismatchCheck.issues.some((i) => i.includes('SHA-256 uyuşmazlığı')));
  assert.ok(mismatchCheck.issues.some((i) => i.includes('Manifest uyuşmazlığı')));
  assert.ok(mismatchCheck.issues.some((i) => i.includes('FLOW_AUDIO_INTEGRATION_SPEC.md eksik')));

  // 3. Valid WAV + matching manifest but missing FLOW_AUDIO_INTEGRATION_SPEC.md must fail verification
  const noSpecZip = new AdmZip();
  noSpecZip.addFile('cyberpunk/cyberpunk_start_01.wav', fakeWav);
  noSpecZip.addFile(
    'manifest.json',
    Buffer.from(
      JSON.stringify({
        schemaVersion: '3.1.0',
        entries: [
          {
            gameCode: 'cyberpunk',
            outputFilename: 'cyberpunk_start_01.wav',
            relativePath: 'cyberpunk/cyberpunk_start_01.wav',
            sha256: computeSha256Hex(fakeWav),
          },
        ],
      }),
      'utf-8'
    )
  );
  const missingSpecCheck = verifyZipBuffer(noSpecZip.toBuffer(), [
    'cyberpunk/cyberpunk_start_01.wav',
  ]);
  assert.equal(missingSpecCheck.valid, false);
  assert.equal(missingSpecCheck.manifestPresent, true);
  assert.equal(missingSpecCheck.integrationSpecPresent, false);
  assert.equal(missingSpecCheck.entryCount, 2);
  assert.ok(missingSpecCheck.issues.some((i) => i.includes('FLOW_AUDIO_INTEGRATION_SPEC.md eksik')));
});

test('probeAudioFile cleanly rejects corrupted / unsupported files', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-bad-audio-'));
  try {
    const badPath = path.join(tmpDir, 'corrupt.mp3');
    await fs.writeFile(badPath, Buffer.from('NOT_A_REAL_AUDIO_FILE_123456'));
    await assert.rejects(() => probeAudioFile(badPath), /Desteklenmeyen veya bozuk ses dosyası/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Strict Source Quality Gate skips generic Freesound padding when sourcePreference === "original" & logs disallowed URLs', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-gate-'));
  try {
    const gateRes = await runAutonomousAudioResearch('cyberpunk', 'original', tmpDir);
    assert.equal(gateRes.candidates.length, 0);
    assert.equal(gateRes.unreachableSources.length, 0);

    const res = await ingestExternalSourcesFromList(
      'cyberpunk',
      [
        {
          title: 'Blocked SSRF Host',
          url: 'https://127.0.0.1/secret.wav',
        },
        {
          title: 'Non-allowlisted Host',
          url: 'https://not-allowed-host.invalid/sound.mp3',
        },
      ],
      tmpDir
    );
    assert.equal(res.candidates.length, 0);
    assert.equal(res.unreachableSources.length, 2);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('parseFreesoundSearchHtml extracts real preview URLs, page URLs, licenses, and filters banned voice/gun sounds', () => {
  const sampleHtml = `
    <div data-mp3="https://cdn.freesound.org/previews/878/878436_19476164-lq.mp3">
      <a class="bw-link--black" href="/people/zenosounds/sounds/878436/">Futuristic Hologram Alert</a>
      <span title="License: Attribution"></span>
    </div>
    <div data-mp3="https://cdn.freesound.org/previews/999/999111_12345-lq.mp3">
      <a class="bw-link--black" href="/people/shooter/sounds/999111/">Heavy Rifle Gunshot</a>
      <span title="License: Creative Commons 0"></span>
    </div>
  `;
  const hits = parseFreesoundSearchHtml(sampleHtml);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, '878436');
  assert.equal(
    hits[0].previewHqUrl,
    'https://cdn.freesound.org/previews/878/878436_19476164-hq.mp3'
  );
  assert.equal(hits[0].licenseInfo, 'Attribution');
});

test('Protected Zero-API architecture check: zero Gemini SDK imports or API endpoints in src/ and server.ts', async () => {
  const filesToScan: string[] = [path.resolve(process.cwd(), 'server.ts')];
  async function walk(dir: string) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (/\.(ts|tsx)$/.test(ent.name) && !ent.name.endsWith('.test.ts')) {
        filesToScan.push(full);
      }
    }
  }
  await walk(path.resolve(process.cwd(), 'src'));

  for (const file of filesToScan) {
    const content = await fs.readFile(file, 'utf-8');
    assert.equal(
      content.includes('@google/genai'),
      false,
      `Forbidden @google/genai import found in ${file}`
    );
    assert.equal(
      content.includes('generativelanguage.googleapis.com'),
      false,
      `Forbidden generativelanguage API endpoint found in ${file}`
    );
  }
});

test('Non-Cyberpunk Priority Source parsers extract real game events accurately without false login walls', () => {
  // 1. GTA 6: <meta name="author"> must NOT trigger requiresAccount, and "u" tuples stay separate from "l" labels
  const gtaHtml = `
    <html><head><meta name="author" content="Mic Scripts"></head>
    <body>
      <audio id="us-audio" controlslist="nodownload noplaybackrate"></audio>
      <script>
        const SOUNDS = [{"g":0,"l":"Accept","d":"Camera app","t":[["1ab1028a",0.8]],"u":[["PHONE_APP_CAMERA_SOUNDSET","ACCEPT"],["PHONE_APP_SOUNDSET","ACCEPT"]]},{"g":0,"l":"Back","d":"Settings","t":[["0e8e8792",0.41]],"u":[["PHONE_APP_SETTINGS_SOUNDSET","BACK"]]}];
      </script>
    </body></html>
  `;
  const gtaRes = parseGta6ExplorerHtml(gtaHtml);
  assert.equal(gtaRes.requiresAccount, false);
  assert.equal(gtaRes.hasNoDownloadPlayer, true);
  assert.equal(gtaRes.totalCatalogItems, 2);
  assert.equal(gtaRes.totalUniqueTuples, 3);
  assert.equal(gtaRes.discoveredEvents[0].originNote, 'original_game_event');
  assert.equal(gtaRes.discoveredEvents[0].eventName, 'ACCEPT');
  assert.equal(gtaRes.discoveredEvents[0].soundsetOrBank, 'PHONE_APP_CAMERA_SOUNDSET');
  assert.ok(gtaRes.discoveredEvents[0].tags.includes('community_label:Accept'));
  assert.equal(gtaRes.discoveredEvents[0].mappedEventHint, 'ui_select');

  // 2. RDR2: Multi-line Lua ["SOUNDSET"] = { "EVENT", } + music_events.lua
  const rdr2Fe = `
    local frontend_soundsets = {
      ["DEATH_FAIL_RESPAWN_SOUNDS"] = {
        "DEATH_SCREEN_ENTER",
        "DEATH_SCREEN_EXIT",
      },
      ["HUD_PLAYER_MENU"] = {
        "MENU_ENTER",
        "MENU_CLOSE",
        "NAV_UP",
        "SELECT",
      },
    }
  `;
  const rdr2Music = `-- Trigger("DUEL_GENERAL_START")\n-- Trigger("DUEL_GENERAL_END_OS")`;
  const rdr2Res = parseRdr2LuaFiles({ frontendSoundsetsLua: rdr2Fe, musicEventsLua: rdr2Music });
  assert.ok(rdr2Res.discoveredEvents.length >= 8);
  assert.ok(
    rdr2Res.discoveredEvents.some(
      (e) =>
        e.soundsetOrBank === 'HUD_PLAYER_MENU' &&
        e.eventName === 'MENU_ENTER' &&
        e.mappedEventHint === 'ui_open'
    )
  );
  assert.ok(
    rdr2Res.discoveredEvents.some(
      (e) => e.eventName === 'DUEL_GENERAL_END_OS' && e.mappedEventHint === 'end'
    )
  );

  // 3. Elden Ring: rewwise default_dictionary.txt + Yonder schema
  const erDict = 'FE_Ducking_Lv1\nPlay_f000000100\nStop_f000000100\nPlay_s000010000\n';
  const erYonder = '<p>Type f = Menu, Type s = Sfx, Type m = Bgm, Type v = Voice</p>';
  const erRes = parseEldenRingWwiseSources(erDict, erYonder);
  assert.ok(erRes.discoveredEvents.some((e) => e.eventName === 'FE_Ducking_Lv1'));
  assert.ok(
    erRes.discoveredEvents.some(
      (e) => e.eventName === 'Play_f000000100' && e.originNote === 'original_game_event'
    )
  );
  assert.ok(erRes.discoveredEvents.some((e) => e.eventName === 'Stop_f000000100'));

  // 4. The Witcher 3: REDkit Confluence REST storage HTML
  const w3Html = `<p>You need WWISE 2023.1.19 in w3_audio. Use CSoundEmitterComponent, CFXTrackItemSoundEvent, soundEventName, soundEventOnEnter, soundEventOnExit, soundBankDependency, amb_interior.</p>`;
  const w3Res = parseWitcher3RedkitConfluence(w3Html);
  assert.equal(w3Res.wwiseVersion, 'Wwise 2023.1.19');
  assert.ok(w3Res.discoveredEvents.length >= 6);
  assert.ok(
    w3Res.discoveredEvents.some(
      (e) => e.eventName === 'CSoundEmitterComponent' && e.originNote === 'documentation_clue'
    )
  );

  // 5. Death Stranding 2: Odradek README + build_audio_manifest.py + Stephen Schappler
  const ds2Readme = `Reads streaming_graph.core.\n| WwiseWemResource | 7,838 |\n| WwiseBankResource | 74 |\n| GraphSoundResource | 5,700 |\n| WwiseID | 7,000 |\nRuns wwiser.pyz.`;
  const ds2Py = `def fnv1_32_hash(string): return 0`;
  const ds2Sch = `<h1>Death Stranding 2: On The Beach</h1><p>Role Sound Design Supervisor D.I.C.E. Awards</p>`;
  const ds2Res = parseDs2OdradekSources({
    namerReadmeEn: ds2Readme,
    buildManifestPy: ds2Py,
    schapplerHtml: ds2Sch,
    guidelineOk: true,
  });
  assert.ok(ds2Res.discoveredEvents.length >= 8);
  assert.ok(ds2Res.discoveredEvents.some((e) => e.eventName === 'WwiseWemResource'));
  assert.ok(
    ds2Res.discoveredEvents.some((e) => e.eventName === 'DS2_Streaming_Rights_Guideline_Verified')
  );
});

test('buildReferenceAuditionReel caps long Class C OST tracks to 10s starting near activeStartSec', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-ost-ref-'));
  try {
    const candDir = path.join(tmpDir, 'candidates');
    const reelsDir = path.join(tmpDir, 'reels');
    await fs.mkdir(candDir, { recursive: true });
    await fs.mkdir(reelsDir, { recursive: true });

    const ostPath = path.join(candDir, 'ER001_ost.wav');
    await createSynthWav(ostPath, 18.0, 44100, 2, 220, 4.0, 17.0, 0.0, 0.55);

    const buf = await fs.readFile(ostPath);
    const probe = await probeAudioFile(ostPath);
    const pcm = await decodeToFloat32Pcm(ostPath, probe.sampleRateHz, probe.channels);
    const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, Math.min(2, probe.channels));

    const cand: CandidateAudio = {
      id: 'ER001',
      gameCode: 'eldenring',
      targetCategoryHint: 'end',
      targetEventHint: 'end',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      isReference: true,
      referenceId: 'REF001',
      gameEventName: 'ELDEN_RING_OST_OLD_WARRIORS',
      sha256: computeSha256Hex(buf),
      magicFormat: 'wav',
      sourceName: 'Internet Archive — Elden Ring OST (Sınıf C)',
      sourceTitle: 'Old Warriors OST',
      sourceAuthor: 'FromSoftware',
      sourceUrl: 'https://archive.org/details/elden-ring-ost-31-old-warriors',
      licenseInfo: 'PROPRIETARY_OST_REFERENCE',
      licenseVerified: false,
      originalFilename: 'ER001_ost.wav',
      storedFilename: 'ER001_ost.wav',
      mimeType: 'audio/wav',
      fileSizeBytes: buf.byteLength,
      dsp,
      segments: computeOverlappingWindows(dsp.durationSec, 12, 2, 2),
      status: 'collected',
      createdAt: new Date().toISOString(),
    };

    const refReel = await buildReferenceAuditionReel(
      'eldenring',
      [cand],
      (c) => path.join(candDir, c.storedFilename),
      reelsDir
    );
    assert.ok(refReel);
    assert.equal(refReel!.entries.length, 1);
    assert.equal(refReel!.entries[0].sourceClass, 'C');
    assert.ok(refReel!.entries[0].sourceOffsetSec >= 3.5);
    assert.ok(refReel!.totalReelDurationSec <= 10.5);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('buildPass1AuditionReels prepends dedicated -NEW unreviewed-only batch (newest harvest first) when reviewed candidates exist', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-new-batch-'));
  try {
    const candDir = path.join(tmpDir, 'candidates');
    const reelsDir = path.join(tmpDir, 'reels');
    await fs.mkdir(candDir, { recursive: true });
    await fs.mkdir(reelsDir, { recursive: true });

    const makeCand = async (
      id: string,
      status: CandidateAudio['status'],
      createdAt: string
    ): Promise<CandidateAudio> => {
      const fp = path.join(candDir, `${id}.wav`);
      await createSynthWav(fp, 0.5, 48000, 1, 660, 0.02, 0.35, 0, 0.5);
      const buf = await fs.readFile(fp);
      const probe = await probeAudioFile(fp);
      const pcm = await decodeToFloat32Pcm(fp, probe.sampleRateHz, probe.channels);
      const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, 1);
      return {
        id,
        gameCode: 'cyberpunk',
        targetCategoryHint: 'start',
        targetEventHint: 'ui_hover',
        originType: 'licensed_alternative',
        sourceClass: 'D',
        sha256: computeSha256Hex(buf),
        magicFormat: 'wav',
        sourceName: 'Test',
        sourceTitle: id,
        sourceAuthor: 'Tester',
        sourceUrl: `local://${id}`,
        licenseInfo: 'CC0',
        licenseVerified: true,
        originalFilename: `${id}.wav`,
        storedFilename: `${id}.wav`,
        mimeType: 'audio/wav',
        fileSizeBytes: buf.byteLength,
        dsp,
        segments: [{ index: 0, offsetSec: 0, durationSec: dsp.durationSec }],
        status,
        createdAt,
      };
    };

    const c1 = await makeCand('CP001', 'selected_pass1', '2026-12-01T10:00:00.000Z');
    const c2 = await makeCand('CP002', 'rejected_pass1', '2026-12-01T10:01:00.000Z');
    const c3 = await makeCand('CP003', 'in_reel', '2026-12-01T10:02:00.000Z');
    const c4 = await makeCand('CP047', 'collected', '2026-12-04T01:00:00.000Z');

    const batches = await buildPass1AuditionReels(
      'cyberpunk',
      [c1, c2, c3, c4],
      (c) => path.join(candDir, c.storedFilename),
      reelsDir,
      undefined,
      { scope: 'COMPLETE' }
    );

    assert.equal(batches.length, 2);
    assert.equal(batches[0].batchId, 'CP-NEW');
    assert.equal(batches[0].isUnreviewedOnly, true);
    assert.deepEqual(
      batches[0].entries.map((e) => e.baseCandidateId),
      ['CP047', 'CP003'] // Newest harvest first, reviewed CP001/CP002 excluded!
    );
    assert.equal(batches[1].batchId, 'CP-B01');
    assert.equal(batches[1].entries.length, 4);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Natural decay mastering preserves full -50 dBFS tail without chopping, caps fade-out to 30-80ms, flags KAYNAK_KISA only on non-micro short sources, and writes durationSec to manifest', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-natural-decay-'));
  try {
    // 1. Discrete start sound with 3.4s natural decay (above 3.0s design target) and short 0.85s proposed cut
    const longDecayPath = path.join(tmpDir, 'long_decay_start.wav');
    const sr = 48000;
    const totalFrames = Math.round(sr * 4.2);
    const samples = new Float32Array(totalFrames);
    for (let f = 0; f < totalFrames; f++) {
      const t = f / sr;
      if (t >= 0.02 && t <= 3.9) {
        const localT = t - 0.02;
        // Exponential decay crossing -50 dBFS around ~3.45s (strictly past 3.0s start target!)
        const env = Math.min(1, localT / 0.01) * Math.exp(-localT * 1.45);
        samples[f] = env * 0.7 * Math.sin(2 * Math.PI * 440 * localT);
      }
    }
    await writePcm16Wav(longDecayPath, samples, sr, 1);

    const outStartPath = path.join(tmpDir, 'cyberpunk_start_01.wav');
    const mStart = await masterSegmentToWav(longDecayPath, outStartPath, {
      proposedStartSec: 0.02,
      proposedEndSec: 0.88, // Old short cut — MUST be extended to natural -50 dBFS decay!
      category: 'start',
      eventId: 'start',
      eventClass: 'signature',
      relativeGainDb: 0,
      preserveChannels: 1,
      fadeInMs: 6,
      fadeOutMs: 250, // Old excessive fade-out — MUST be capped to <= 80 ms!
    });

    assert.equal(mStart.verification.passed, true);
    assert.ok(
      mStart.verification.measuredDurationSec >= 3.2,
      `Expected natural decay >= 3.2s (past 3.0s target without chopping), got ${mStart.verification.measuredDurationSec}s`
    );
    assert.ok(
      mStart.appliedFadeOutMs >= 30 && mStart.appliedFadeOutMs <= 80,
      `Expected fade-out in 30-80ms, got ${mStart.appliedFadeOutMs}ms`
    );
    assert.equal(mStart.tailCutDetected, false);
    assert.equal(mStart.reviewStatus, 'OK');
    assert.equal(mStart.qualityTag, undefined);

    // 2. Genuinely short non-micro source (130 ms < 200 ms ui_select target) -> KAYNAK_KISA + NEEDS_REVIEW, ZERO artificial stretching!
    const shortSourcePath = path.join(tmpDir, 'short_click.wav');
    await createSynthWav(shortSourcePath, 0.13, 48000, 1, 900, 0.005, 0.125, 0, 0.55);

    const outSelectPath = path.join(tmpDir, 'witcher3_ui_select_01.wav');
    const mShortSelect = await masterSegmentToWav(shortSourcePath, outSelectPath, {
      proposedStartSec: 0,
      proposedEndSec: 0.13,
      category: 'start',
      eventId: 'ui_select',
      eventClass: 'interaction',
      relativeGainDb: -11,
      preserveChannels: 1,
    });

    assert.equal(mShortSelect.verification.passed, true);
    assert.ok(
      mShortSelect.verification.measuredDurationSec <= 0.135,
      `Short source must NEVER be stretched/padded, got ${mShortSelect.verification.measuredDurationSec}s`
    );
    assert.equal(mShortSelect.sourceTooShort, true);
    assert.equal(mShortSelect.qualityTag, 'KAYNAK_KISA');
    assert.equal(mShortSelect.reviewStatus, 'NEEDS_REVIEW');

    // 3. Same 130ms source mapped to a micro event (ui_click) -> NOT flagged KAYNAK_KISA
    const outMicroPath = path.join(tmpDir, 'witcher3_ui_click_01.wav');
    const mMicro = await masterSegmentToWav(shortSourcePath, outMicroPath, {
      proposedStartSec: 0,
      proposedEndSec: 0.08,
      category: 'start',
      eventId: 'ui_click',
      eventClass: 'micro',
      relativeGainDb: -17,
      preserveChannels: 1,
    });
    assert.equal(mMicro.sourceTooShort, undefined);
    assert.equal(mMicro.qualityTag, undefined);
    assert.equal(mMicro.reviewStatus, 'OK');

    // 4. Manifest includes durationSec, tailCutDetected, qualityTag, reviewStatus
    const zipRes = await buildAndVerifyZipArchive(
      [
        {
          id: 'W3_F01',
          candidateId: 'W3010',
          gameCode: 'witcher3',
          category: 'start',
          eventId: 'ui_select',
          eventClass: 'interaction',
          relativeGainDb: -11,
          slotIndex: 1,
          outputFilename: 'witcher3_ui_select_01.wav',
          relativeZipPath: 'witcher3/witcher3_ui_select_01.wav',
          sha256: mShortSelect.sha256,
          sourceName: 'Test',
          sourceTitle: 'Short Click',
          sourceAuthor: 'Tester',
          sourceUrl: 'local://short',
          originType: 'user_upload',
          sourceClass: 'B',
          licenseInfo: 'CC0',
          licenseVerified: true,
          originalFile: 'short_click.wav',
          trimStartSec: mShortSelect.snappedStartSec,
          trimEndSec: mShortSelect.snappedEndSec,
          appliedFadeInMs: mShortSelect.appliedFadeInMs,
          appliedFadeOutMs: mShortSelect.appliedFadeOutMs,
          snappedToTransient: mShortSelect.snappedToTransient,
          tailCutDetected: mShortSelect.tailCutDetected,
          sourceTooShort: mShortSelect.sourceTooShort,
          qualityTag: mShortSelect.qualityTag,
          reviewStatus: mShortSelect.reviewStatus,
          durationDeviationReason: mShortSelect.durationDeviationReason,
          verification: mShortSelect.verification,
          waveformPeaks: mShortSelect.waveformPeaks,
          neonAnalysis: {
            batchId: 'W3-B01',
            score: 88,
            confidence: 0.9,
            aestheticReason: 'Test',
            alternativeCandidates: [],
            importedAt: new Date().toISOString(),
          },
          masteredAt: new Date().toISOString(),
        },
      ],
      () => outSelectPath,
      undefined,
      { scope: 'PREMIUM', includedThemes: ['witcher3'] }
    );
    assert.equal(zipRes.verification.valid, true);
    assert.equal(zipRes.verification.integrationSpecPresent, true);
    assert.equal(zipRes.verification.creditsPresent, true);
    assert.equal(zipRes.verification.entryCount, 4); // 1 WAV + manifest.json + FLOW_AUDIO_INTEGRATION_SPEC.md + CREDITS.txt
    assert.equal(zipRes.manifest.schemaVersion, '3.1.0');
    assert.equal(zipRes.manifest.entries[0].category, 'interaction');
    assert.equal(zipRes.manifest.entries[0].eventGroup, 'micro_ui');
    assert.equal(zipRes.manifest.entries[0].relativePlaybackGainDb, 0);
    assert.equal(zipRes.manifest.entries[0].embeddedGainDb, -11);
    assert.equal(zipRes.manifest.entries[0].durationSec, mShortSelect.verification.measuredDurationSec);
    assert.equal(zipRes.manifest.entries[0].qualityTag, 'KAYNAK_KISA');
    assert.equal(zipRes.manifest.entries[0].reviewStatus, 'NEEDS_REVIEW');
    assert.equal(typeof zipRes.manifest.entries[0].tailCutDetected, 'boolean');

    // 5. Optional Group D extended event packaging (v3.1.0) does not inflate Core 35 missing list
    const extPath = path.join(tmpDir, 'witcher3_last_10s_warning_01.wav');
    await createSynthWav(extPath, 0.85, 48000, 1, 520, 0.02, 0.72, 0, 0.45);
    const extMaster = await masterSegmentToWav(extPath, path.join(tmpDir, 'ext_out.wav'), {
      proposedStartSec: 0.02,
      proposedEndSec: 0.75,
      category: 'start',
      eventId: 'last_10s_warning',
      eventClass: 'functional',
      relativeGainDb: -6,
      preserveChannels: 1,
    });
    const extZip = await buildAndVerifyZipArchive(
      [
        {
          id: 'W3_F02',
          candidateId: 'W3011',
          gameCode: 'witcher3',
          category: 'start',
          eventId: 'last_10s_warning',
          eventClass: 'functional',
          relativeGainDb: -6,
          slotIndex: 1,
          outputFilename: 'witcher3_last_10s_warning_01.wav',
          relativeZipPath: 'witcher3/witcher3_last_10s_warning_01.wav',
          sha256: extMaster.sha256,
          sourceName: 'Test',
          sourceTitle: 'Warning Pluck',
          sourceAuthor: 'Tester',
          sourceUrl: 'local://warn',
          originType: 'user_upload',
          sourceClass: 'B',
          licenseInfo: 'CC0',
          licenseVerified: true,
          originalFile: 'warn.wav',
          trimStartSec: extMaster.snappedStartSec,
          trimEndSec: extMaster.snappedEndSec,
          appliedFadeInMs: extMaster.appliedFadeInMs,
          appliedFadeOutMs: extMaster.appliedFadeOutMs,
          snappedToTransient: extMaster.snappedToTransient,
          verification: extMaster.verification,
          waveformPeaks: extMaster.waveformPeaks,
          neonAnalysis: {
            batchId: 'W3-B01',
            score: 86,
            confidence: 0.9,
            aestheticReason: 'Extended Group D test',
            alternativeCandidates: [],
            importedAt: new Date().toISOString(),
          },
          masteredAt: new Date().toISOString(),
        },
      ],
      () => path.join(tmpDir, 'ext_out.wav'),
      undefined,
      { scope: 'COMPLETE', includedThemes: ['witcher3'] }
    );
    assert.equal(extZip.verification.valid, true);
    assert.equal(extZip.verification.integrationSpecPresent, true);
    assert.equal(extZip.verification.creditsPresent, true);
    assert.equal(extZip.verification.entryCount, 4); // 1 WAV + manifest.json + FLOW_AUDIO_INTEGRATION_SPEC.md + CREDITS.txt
    assert.equal(extZip.manifest.schemaVersion, '3.1.0');
    assert.equal(extZip.manifest.targetTotalFiles, 40); // 39 core slots plus one exported optional slot
    assert.equal(extZip.manifest.entries[0].category, 'extended');
    assert.equal(extZip.manifest.entries[0].eventGroup, 'extended');
    assert.equal(extZip.manifest.entries[0].variantIndex, 1);
    assert.equal(extZip.manifest.entries[0].relativePlaybackGainDb, 0);
    assert.equal(extZip.manifest.entries[0].embeddedGainDb, -6);
    assert.equal(extZip.manifest.missingEventIdsByTheme.witcher3?.length, 35);
    assert.ok(!extZip.manifest.missingEventIdsByTheme.witcher3?.includes('last_10s_warning'));
    assert.ok(!extZip.manifest.missingEventIdsByTheme.witcher3?.includes('level_up'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Turn A: backup includes reels/ + manifests, restore quarantines orphans (zero deletion), reads reels from backup without rebuilding, and preserves monotonic ID floor', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-turna-backup-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();

    const wav1Path = path.join(tmpRoot, 'in1.wav');
    const wav2Path = path.join(tmpRoot, 'in2.wav');
    const wav3Path = path.join(tmpRoot, 'in3.wav');
    await createSynthWav(wav1Path, 0.55, 48000, 1, 620, 0.02, 0.35, 0, 0.45);
    await createSynthWav(wav2Path, 0.65, 48000, 1, 780, 0.02, 0.45, 0, 0.45);
    await createSynthWav(wav3Path, 0.75, 48000, 1, 510, 0.02, 0.50, 0, 0.45);

    const ing = await store.ingestUploadedFiles(
      'ds2',
      [
        { originalname: 'chime_a.wav', buffer: await fs.readFile(wav1Path), mimetype: 'audio/wav' },
        { originalname: 'chime_b.wav', buffer: await fs.readFile(wav2Path), mimetype: 'audio/wav' },
      ],
      {
        originType: 'licensed_alternative',
        sourceClass: 'D',
        licenseInfo: 'Creative Commons 0',
        categoryHint: 'start',
      }
    );
    assert.equal(ing.ingested.length, 2);
    assert.equal(ing.pass1Reels.length, 1);

    // Export full workspace backup and verify reels/ + manifests are included
    const backupBuf = await store.exportWorkspaceBackupZip();
    const backupZip = new AdmZip(backupBuf);
    const backupEntryNames = backupZip.getEntries().map((e) => e.entryName);
    assert.ok(backupEntryNames.includes('workspace_state.json'));
    assert.ok(backupEntryNames.some((n) => n.startsWith('candidates/ds2/DS001_')));
    assert.ok(backupEntryNames.some((n) => n.startsWith('reels/ds2/audition_reel')));
    assert.ok(backupEntryNames.some((n) => n.startsWith('reels/ds2/audition_manifest')));

    // Plant orphan files on disk (including a higher prefix DS010_)
    const activeCandDir = path.join(tmpRoot, 'candidates', 'ds2');
    await fs.writeFile(path.join(activeCandDir, 'DS001_old_orphan.mp3'), Buffer.from('orphan-1'));
    await fs.writeFile(path.join(activeCandDir, 'DS010_stray_orphan.mp3'), Buffer.from('orphan-2'));

    // Restore backup: orphans MUST be moved to _quarantine (NOT deleted) and reels read directly from backup
    const restoreRes = await store.restoreWorkspaceBackupZip(backupBuf);
    assert.ok(restoreRes.restoredReels >= 2, 'Reels and manifests must be restored from backup');
    assert.ok(
      !restoreRes.rebuiltReelsThemes.includes('ds2'),
      'DS2 reels must be read from backup rather than rebuilt via FFmpeg'
    );
    assert.equal(restoreRes.quarantinedFiles.length, 2);

    const activeAfter = (await fs.readdir(activeCandDir)).sort();
    assert.equal(activeAfter.length, 2);
    assert.ok(!activeAfter.includes('DS001_old_orphan.mp3'));
    assert.ok(!activeAfter.includes('DS010_stray_orphan.mp3'));

    for (const relQ of restoreRes.quarantinedFiles) {
      assert.ok(relQ.startsWith('_quarantine/ds2/'));
      const stat = await fs.stat(path.join(tmpRoot, relQ));
      assert.ok(stat.size > 0, `Quarantined file must exist intact: ${relQ}`);
    }

    // Monotonic ID policy: floor absorbed DS010 from disk before quarantine -> next ID MUST be DS011
    const ingAfter = await store.ingestUploadedFiles(
      'ds2',
      [{ originalname: 'chime_c.wav', buffer: await fs.readFile(wav3Path), mimetype: 'audio/wav' }],
      {
        originType: 'licensed_alternative',
        sourceClass: 'D',
        licenseInfo: 'Creative Commons 0',
        categoryHint: 'end',
      }
    );
    assert.equal(ingAfter.ingested[0].id, 'DS011');

    // Legacy backup fallback: strip reels/ from ZIP and verify restore rebuilds reels automatically
    const legacyZip = new AdmZip(backupBuf);
    for (const e of legacyZip.getEntries()) {
      if (e.entryName.startsWith('reels/')) {
        legacyZip.deleteFile(e.entryName);
      }
    }
    const legacyRes = await store.restoreWorkspaceBackupZip(legacyZip.toBuffer());
    assert.ok(legacyRes.rebuiltReelsThemes.includes('ds2'));
    assert.equal(store.getState().themes.ds2.pass1Reels.length, 1);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Turn A: blocks Class C (GT011) and unpromoted Class B references from Pass-1/finals; allows explicitly promoted Class B with personalUseOnly=true and lists it in CREDITS.txt & ZIP summary', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-turna-refsec-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();

    const gtOstPath = path.join(tmpRoot, 'gt_ost.wav');
    const gtCc0Path = path.join(tmpRoot, 'gt_cc0.wav');
    const dsRefBPath = path.join(tmpRoot, 'ds_magellan.wav');
    const dsCc0Path = path.join(tmpRoot, 'ds_cc0.wav');
    await createSynthWav(gtOstPath, 2.2, 48000, 2, 260, 0.05, 1.9, 0, 0.5);
    await createSynthWav(gtCc0Path, 1.4, 48000, 2, 440, 0.05, 1.1, 0, 0.5);
    await createSynthWav(dsRefBPath, 2.0, 48000, 2, 310, 0.05, 1.7, 0, 0.5);
    await createSynthWav(dsCc0Path, 0.9, 48000, 1, 880, 0.02, 0.55, 0, 0.5);

    // 1. GTA6: Class C OST reference (simulating GT011) + normal Class D CC0 candidate
    const gtRefIng = await store.ingestUploadedFiles(
      'gta6',
      [{ originalname: 'GT011_TRAILER2_HOT_TOGETHER.wav', buffer: await fs.readFile(gtOstPath), mimetype: 'audio/wav' }],
      {
        originType: 'original_soundtrack',
        sourceClass: 'C',
        licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Tonal/Atmosfer Referansı)',
        categoryHint: 'end',
        isReference: true,
      }
    );
    const gtClassCId = gtRefIng.ingested[0].id;
    const gtCc0Ing = await store.ingestUploadedFiles(
      'gta6',
      [{ originalname: 'vice_synth_start.wav', buffer: await fs.readFile(gtCc0Path), mimetype: 'audio/wav' }],
      {
        originType: 'licensed_alternative',
        sourceClass: 'D',
        licenseInfo: 'Creative Commons 0',
        categoryHint: 'start',
      }
    );
    const gtCc0Id = gtCc0Ing.ingested[0].id;

    // Class C reference MUST be in referenceReel and MUST NOT appear in pass1Reels or prompt
    const gtState = store.getState().themes.gta6;
    assert.equal(gtState.referenceReel?.entries.length, 1);
    assert.equal(gtState.pass1Reels.length, 1);
    assert.ok(
      !gtState.pass1Reels[0].entries.some((e) => e.baseCandidateId === gtClassCId),
      'Class C reference must be excluded from Pass-1 audition reel'
    );
    assert.ok(
      gtState.pass1Reels[0].entries.some((e) => e.baseCandidateId === gtCc0Id),
      'Class D candidate must remain in Pass-1 audition reel'
    );

    // Promoting Class C MUST throw hard error
    await assert.rejects(
      () => store.promoteReferenceCandidate('gta6', gtClassCId, true),
      /Sınıf C/
    );

    // Attempting to ACCEPT Class C in Pass-1 JSON MUST fail validation
    const gtBadRes = await store.importPass1AnalysisAndMaster(
      'gta6',
      JSON.stringify({
        batchId: gtState.pass1Reels[0].batchId,
        themeId: 'gta6',
        selections: [
          {
            candidateId: gtClassCId,
            themeId: 'gta6',
            eventId: 'end',
            sourceClass: 'C',
            sourceStartSec: 0.05,
            sourceEndSec: 1.5,
            overallScore: 95,
            confidence: 0.95,
            aestheticReason: 'Trailer song test',
            suggestedFadeInMs: 10,
            suggestedFadeOutMs: 120,
          },
        ],
      })
    );
    assert.equal(gtBadRes.ok, false);
    assert.ok(gtBadRes.validation.issues.some((i) => /Sınıf C/.test(i.message)));

    // 2. DS2: Class B original game reference (unpromoted -> blocked; promoted -> allowed with personalUseOnly=true)
    const dsRefIng = await store.ingestUploadedFiles(
      'ds2',
      [{ originalname: 'DS2_MAGELLAN_01.wav', buffer: await fs.readFile(dsRefBPath), mimetype: 'audio/wav' }],
      {
        originType: 'original_game',
        sourceClass: 'B',
        licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE',
        categoryHint: 'end',
        isReference: true,
      }
    );
    const dsRefBId = dsRefIng.ingested[0].id;
    const dsCc0Ing = await store.ingestUploadedFiles(
      'ds2',
      [{ originalname: 'odradek_ui_select.wav', buffer: await fs.readFile(dsCc0Path), mimetype: 'audio/wav' }],
      {
        originType: 'licensed_alternative',
        sourceClass: 'D',
        licenseInfo: 'Creative Commons 0',
        categoryHint: 'start',
      }
    );
    const dsCc0Id = dsCc0Ing.ingested[0].id;

    // Before promotion: DS001 MUST NOT be in pass1Reels and MUST be rejected on Pass-1 import
    const dsBefore = store.getState().themes.ds2;
    assert.equal(dsBefore.referenceReel?.entries.length, 1);
    assert.ok(!dsBefore.pass1Reels[0].entries.some((e) => e.baseCandidateId === dsRefBId));

    const dsUnpromotedImport = await store.importPass1AnalysisAndMaster(
      'ds2',
      JSON.stringify({
        batchId: dsBefore.pass1Reels[0].batchId,
        themeId: 'ds2',
        selections: [
          {
            candidateId: dsRefBId,
            themeId: 'ds2',
            eventId: 'end',
            sourceClass: 'B',
            sourceStartSec: 0.05,
            sourceEndSec: 1.5,
            overallScore: 92,
            confidence: 0.9,
            aestheticReason: 'Unpromoted B ref test',
            suggestedFadeInMs: 10,
            suggestedFadeOutMs: 120,
          },
        ],
      })
    );
    assert.equal(dsUnpromotedImport.ok, false);
    assert.ok(
      dsUnpromotedImport.validation.issues.some((i) => /terfi ettirilmeden|Referans aday/.test(i.message))
    );

    // Explicit promotion of Class B reference -> allowed & forces personalUseOnly=true
    const promo = await store.promoteReferenceCandidate('ds2', dsRefBId, true);
    assert.equal(promo.candidate.promotedForFinal, true);
    assert.equal(promo.candidate.personalUseOnly, true);
    assert.ok(promo.pass1Reels[0].entries.some((e) => e.baseCandidateId === dsRefBId));

    const dsPromotedImport = await store.importPass1AnalysisAndMaster(
      'ds2',
      JSON.stringify({
        batchId: promo.pass1Reels[0].batchId,
        themeId: 'ds2',
        selections: [
          {
            candidateId: dsRefBId,
            themeId: 'ds2',
            eventId: 'end',
            variantIndex: 1,
            sourceClass: 'B',
            referenceIds: ['REF001'],
            sourceStartSec: 0.05,
            sourceEndSec: 1.5,
            overallScore: 93,
            confidence: 0.92,
            aestheticReason: 'Onaylı terfi edilmiş DHV Magellan referansı.',
            suggestedFadeInMs: 10,
            suggestedFadeOutMs: 120,
          },
          {
            candidateId: dsCc0Id,
            themeId: 'ds2',
            eventId: 'ui_select',
            sourceClass: 'D',
            referenceIds: ['REF001'],
            sourceStartSec: 0.02,
            sourceEndSec: 0.45,
            overallScore: 88,
            confidence: 0.9,
            aestheticReason: 'CC0 lisanslı arayüz seçim sesi.',
            suggestedFadeInMs: 6,
            suggestedFadeOutMs: 40,
          },
        ],
      })
    );
    assert.equal(
      dsPromotedImport.ok,
      true,
      dsPromotedImport.validation.issues.map((i) => i.message).join('; ')
    );
    assert.equal(dsPromotedImport.masteredCount, 2);

    // 3. Export ZIP and verify personalUseOnly in ManifestEntry, licensingSummary, and CREDITS.txt
    const zipExport = await store.exportZip('ds2');
    assert.equal(zipExport.verification.valid, true, zipExport.verification.issues.join('; '));
    assert.equal(zipExport.verification.creditsPresent, true);
    assert.equal(zipExport.verification.personalUseOnlyCount, 1);
    assert.deepEqual(zipExport.verification.personalUseOnlyFiles, ['ds2/ds2_end_01.wav']);
    assert.equal(zipExport.manifest.licensingSummary?.personalUseOnlyCount, 1);
    assert.equal(zipExport.manifest.licensingSummary?.commercialSafeCount, 1);
    assert.deepEqual(zipExport.manifest.licensingSummary?.personalUseOnlyFiles, [
      'ds2/ds2_end_01.wav',
    ]);

    const endEntry = zipExport.manifest.entries.find((e) => e.eventId === 'end');
    const selectEntry = zipExport.manifest.entries.find((e) => e.eventId === 'ui_select');
    assert.equal(endEntry?.personalUseOnly, true);
    assert.equal(selectEntry?.personalUseOnly, false);

    const zipReader = new AdmZip(zipExport.buffer);
    const creditsEntry = zipReader.getEntry(CREDITS_FILENAME);
    assert.ok(creditsEntry, 'CREDITS.txt must exist at ZIP root');
    const creditsText = creditsEntry.getData().toString('utf-8');
    assert.ok(creditsText.includes('YALNIZCA KİŞİSEL KULLANIM (personalUseOnly: true)'));
    assert.ok(creditsText.includes('ds2/ds2_end_01.wav'));
    assert.ok(creditsText.includes('ds2/ds2_ui_select_01.wav'));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Turn B: hardened anti-slop blocks DS020 (Electronic drums), DS025 (MacBook trackpad), DS035 (intro_flamenco), GT014 (19_8Bit_Buildup), and GT024 (Dial-Up Modem) while keeping authentic hits', () => {
  assert.equal(
    normalizeAntiSlopText('19_8Bit_Buildup_Processed_Medium_Length'),
    '19 8Bit Buildup Processed Medium Length'
  );

  const cases = [
    {
      id: 'DS020',
      gameCode: 'ds2' as const,
      eventId: 'ui_click' as const,
      title: 'Electronic drums',
      sourceName: 'BigSoundBank (CC0)',
      durationSec: 0.936,
    },
    {
      id: 'DS025',
      gameCode: 'ds2' as const,
      eventId: 'ui_toggle_on' as const,
      title: 'MacBook Pro trackpad, single click',
      sourceName: 'BigSoundBank (CC0)',
      durationSec: 0.441,
    },
    {
      id: 'DS035',
      gameCode: 'ds2' as const,
      eventId: 'theme_switch' as const,
      title: 'intro_flamenco.wav',
      sourceName: 'Freesound',
      durationSec: 7.385,
    },
    {
      id: 'GT014',
      gameCode: 'gta6' as const,
      eventId: 'start' as const,
      title: '19_8Bit_Buildup_Processed_Medium_Length',
      sourceName: 'Freesound',
      durationSec: 8.0,
    },
    {
      id: 'GT024',
      gameCode: 'gta6' as const,
      eventId: 'start' as const,
      title: 'Dial-Up Modem Connecting',
      sourceName: 'Freesound',
      durationSec: 5.172,
    },
  ];

  for (const tc of cases) {
    const slop = evaluateAntiSlop(tc.title, '', tc.gameCode);
    assert.equal(slop.blocked, true, `${tc.id} (${tc.title}) must be blocked by evaluateAntiSlop`);
    assert.ok(slop.matchedRule && slop.matchedTerm, `${tc.id} must report matchedRule & matchedTerm`);

    const plan = getMissingEventSearchPlan(tc.gameCode, tc.eventId);
    const score = scoreDiscoveryHit(
      {
        id: tc.id,
        sourceName: tc.sourceName,
        title: tc.title,
        author: 'tester',
        pageUrl: `https://freesound.org/people/tester/sounds/${tc.id}/`,
        downloadUrl: `https://cdn.freesound.org/previews/0/${tc.id}-hq.mp3`,
        licenseInfo: 'Creative Commons 0',
        description: '',
        durationHintSec: tc.durationSec,
      },
      tc.gameCode,
      tc.eventId,
      plan.roleKeywords,
      plan.durationWindow
    );
    assert.equal(score, -1, `${tc.id} (${tc.title}) must receive -1 from scoreDiscoveryHit`);
  }

  // Authentic DS2 sonar & GTA6 glassy synth must NOT be blocked
  const dsSonarSlop = evaluateAntiSlop('clean sonar ping soft', 'minimal telemetry radar ping', 'ds2');
  assert.equal(dsSonarSlop.blocked, false);
  const dsPlan = getMissingEventSearchPlan('ds2', 'notification');
  const dsSonarScore = scoreDiscoveryHit(
    {
      id: 'ds_ok',
      sourceName: 'Freesound',
      title: 'clean sonar ping soft',
      author: 'sounddev',
      pageUrl: 'https://freesound.org/people/sounddev/sounds/1/',
      downloadUrl: 'https://cdn.freesound.org/previews/1/1-hq.mp3',
      licenseInfo: 'Creative Commons 0',
      description: 'minimal telemetry radar ping',
      durationHintSec: 1.2,
    },
    'ds2',
    'notification',
    dsPlan.roleKeywords,
    dsPlan.durationWindow
  );
  assert.ok(dsSonarScore >= 75, `Authentic DS2 sonar should score >= 75 (got ${dsSonarScore})`);

  const gtSynthSlop = evaluateAntiSlop('a5sus2 arpeggio stab glassy synth.wav', 'warm synthwave glass chord', 'gta6');
  assert.equal(gtSynthSlop.blocked, false);
  const gtPlan = getMissingEventSearchPlan('gta6', 'start');
  const gtSynthScore = scoreDiscoveryHit(
    {
      id: 'gt_ok',
      sourceName: 'Freesound',
      title: 'a5sus2 arpeggio stab glassy synth.wav',
      author: 'synthdev',
      pageUrl: 'https://freesound.org/people/synthdev/sounds/2/',
      downloadUrl: 'https://cdn.freesound.org/previews/2/2-hq.mp3',
      licenseInfo: 'Creative Commons 0',
      description: 'warm synthwave glass chord',
      durationHintSec: 2.4,
    },
    'gta6',
    'start',
    gtPlan.roleKeywords,
    gtPlan.durationWindow
  );
  assert.ok(gtSynthScore >= 75, `Authentic GTA6 glassy synth should score >= 75 (got ${gtSynthScore})`);
});

test('Turn B (2a & 2b): Clean Class E enters Pass-1 reel (anti-slop excluded) and promotes E -> D only on VERIFIED_REFERENCE_MATCHED + valid referenceIds', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-e-to-d-promotion-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();

    const ds2Dir = path.join(tmpRoot, 'candidates', 'ds2');
    await fs.mkdir(ds2Dir, { recursive: true });

    const refFile = 'DS001_DS2_MAGELLAN_01.wav';
    const slopFile = 'DS020_Electronic_drums.wav';
    const cleanFile = 'DS042_clean_sonar_ping_soft.wav';

    const refPath = path.join(ds2Dir, refFile);
    const slopPath = path.join(ds2Dir, slopFile);
    const cleanPath = path.join(ds2Dir, cleanFile);

    await createSynthWav(refPath, 1.4, 48000, 2, 220, 0.05, 1.1, 0.0, 0.65);
    await createSynthWav(slopPath, 1.0, 48000, 2, 160, 0.05, 0.85, 0.0, 0.62);
    await createSynthWav(cleanPath, 1.6, 48000, 2, 880, 0.04, 1.15, 0.0, 0.58);

    const makeCand = async (opts: {
      id: string;
      storedFilename: string;
      title: string;
      originType: 'original_game' | 'licensed_alternative';
      sourceClass: 'B' | 'E';
      isReference?: boolean;
      referenceId?: string;
      licenseVerified: boolean;
    }): Promise<CandidateAudio> => {
      const p = path.join(ds2Dir, opts.storedFilename);
      const buf = await fs.readFile(p);
      const probe = await probeAudioFile(p);
      const pcm = await decodeToFloat32Pcm(p, probe.sampleRateHz, probe.channels);
      const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, Math.min(2, probe.channels));
      return {
        id: opts.id,
        gameCode: 'ds2',
        targetCategoryHint: 'auto',
        targetEventHint: 'notification',
        originType: opts.originType,
        sourceClass: opts.sourceClass,
        isReference: opts.isReference,
        referenceId: opts.referenceId,
        sha256: computeSha256Hex(buf),
        magicFormat: 'wav',
        sourceName: opts.isReference ? 'Internet Archive DHV Magellan' : 'Freesound',
        sourceTitle: opts.title,
        sourceAuthor: 'tester',
        sourceUrl: `https://freesound.org/people/tester/sounds/${opts.id}/`,
        licenseInfo: opts.isReference ? 'PROPRIETARY_GAME_AUDIO_REFERENCE' : 'Creative Commons 0',
        licenseVerified: opts.licenseVerified,
        originalFilename: opts.storedFilename,
        storedFilename: opts.storedFilename,
        mimeType: 'audio/wav',
        fileSizeBytes: buf.byteLength,
        dsp,
        segments: computeOverlappingWindows(dsp.durationSec, 12, 2, 3),
        status: 'collected',
        createdAt: new Date().toISOString(),
      };
    };

    const refCand = await makeCand({
      id: 'DS001',
      storedFilename: refFile,
      title: 'DHV Magellan Horn Original',
      originType: 'original_game',
      sourceClass: 'B',
      isReference: true,
      referenceId: 'REF001',
      licenseVerified: false,
    });
    const slopCand = await makeCand({
      id: 'DS020',
      storedFilename: slopFile,
      title: 'Electronic drums',
      originType: 'licensed_alternative',
      sourceClass: 'E',
      licenseVerified: true,
    });
    const cleanCand = await makeCand({
      id: 'DS042',
      storedFilename: cleanFile,
      title: 'clean sonar ping soft',
      originType: 'licensed_alternative',
      sourceClass: 'E',
      licenseVerified: true,
    });

    const state = store.getState();
    state.themes.ds2.candidates.push(refCand, slopCand, cleanCand);

    // 2a: Reference reel gets ONLY REF001; Pass-1 audition reel & prompt get ONLY clean Class E (DS042),
    // excluding both anti-slop blocked DS020 and unpromoted reference DS001.
    const pass1Batches = await store.rebuildPass1Reels('ds2');
    const refReel = store.getState().themes.ds2.referenceReel;
    assert.ok(refReel);
    assert.deepEqual(
      refReel!.entries.map((e) => e.candidateId),
      ['REF001']
    );

    assert.equal(pass1Batches.length, 1);
    const batch = pass1Batches[0];
    const pass1Ids = batch.entries.map((e) => e.baseCandidateId);
    assert.deepEqual(pass1Ids, ['DS042'], 'Clean Class E DS042 must enter Pass-1; anti-slop DS020 & ref DS001 must not');
    assert.ok(batch.promptText.includes('DS042'), 'Clean Class E DS042 must appear in Neon prompt');
    assert.ok(!batch.promptText.includes('DS020'), 'Anti-slop DS020 must NOT appear in Neon prompt');
    assert.ok(!batch.promptText.includes('DS001'), 'Unpromoted ref DS001 must NOT appear as candidate in Neon prompt');

    // 2b (Reject path 1): Unmatched Class E (UNVERIFIED_IDENTITY, empty referenceIds) MUST be rejected on ACCEPT
    const unmatchedReject1 = await store.importPass1AnalysisAndMaster(
      'ds2',
      JSON.stringify({
        batchId: batch.batchId,
        themeId: 'ds2',
        scope: 'PREMIUM',
        selections: [
          {
            candidateId: 'DS042',
            themeId: 'ds2',
            eventId: 'notification',
            sourceClass: 'E',
            referenceIds: [],
            referenceMatchStatus: 'UNVERIFIED_IDENTITY',
            decision: 'ACCEPT',
            sourceStartSec: 0.04,
            sourceEndSec: 0.95,
            overallScore: 84,
            confidence: 0.85,
            aestheticReason: 'Referanssız jenerik sonar.',
          },
        ],
      })
    );
    assert.equal(unmatchedReject1.ok, false);
    assert.equal(unmatchedReject1.masteredCount, 0);
    assert.ok(unmatchedReject1.validation.issues.some((i) => i.field.includes('sourceClass')));
    assert.equal(store.getState().themes.ds2.candidates.find((c) => c.id === 'DS042')?.sourceClass, 'E');

    // 2b (Reject path 2): Stored Class E spoofing sourceClass "D" without reference match MUST be rejected on ACCEPT
    const spoofedClassDReject = await store.importPass1AnalysisAndMaster(
      'ds2',
      JSON.stringify({
        batchId: batch.batchId,
        themeId: 'ds2',
        scope: 'PREMIUM',
        selections: [
          {
            candidateId: 'DS042',
            themeId: 'ds2',
            eventId: 'notification',
            sourceClass: 'D',
            referenceIds: [],
            decision: 'ACCEPT',
            sourceStartSec: 0.04,
            sourceEndSec: 0.95,
            overallScore: 84,
            confidence: 0.85,
            aestheticReason: 'Referanssız D iddia eden E adayı.',
          },
        ],
      })
    );
    assert.equal(spoofedClassDReject.ok, false);
    assert.equal(spoofedClassDReject.masteredCount, 0);
    assert.ok(spoofedClassDReject.validation.issues.some((i) => i.field.includes('sourceClass')));
    assert.equal(store.getState().themes.ds2.candidates.find((c) => c.id === 'DS042')?.sourceClass, 'E');

    // 2b (Reject path 3): Class E citing non-existent REF999 MUST be rejected on ACCEPT
    const fabricatedRefReject = await store.importPass1AnalysisAndMaster(
      'ds2',
      JSON.stringify({
        batchId: batch.batchId,
        themeId: 'ds2',
        scope: 'PREMIUM',
        selections: [
          {
            candidateId: 'DS042',
            themeId: 'ds2',
            eventId: 'notification',
            sourceClass: 'E',
            referenceIds: ['REF999'],
            referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED',
            decision: 'ACCEPT',
            sourceStartSec: 0.04,
            sourceEndSec: 0.95,
            overallScore: 88,
            confidence: 0.88,
            aestheticReason: 'Uydurma referans ile terfi denemesi.',
          },
        ],
      })
    );
    assert.equal(fabricatedRefReject.ok, false);
    assert.equal(fabricatedRefReject.masteredCount, 0);
    assert.ok(fabricatedRefReject.validation.issues.some((i) => i.field.includes('referenceIds')));
    assert.ok(fabricatedRefReject.validation.issues.some((i) => i.field.includes('sourceClass')));
    assert.equal(store.getState().themes.ds2.candidates.find((c) => c.id === 'DS042')?.sourceClass, 'E');

    // 2b (Promote path): Clean Class E with VERIFIED_REFERENCE_MATCHED + valid REF001 MUST promote E -> D and ACCEPT
    const promotedAccept = await store.importPass1AnalysisAndMaster(
      'ds2',
      JSON.stringify({
        batchId: batch.batchId,
        themeId: 'ds2',
        scope: 'PREMIUM',
        selections: [
          {
            candidateId: 'DS042',
            themeId: 'ds2',
            eventId: 'notification',
            sourceClass: 'E',
            referenceIds: ['REF001'],
            referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED',
            decision: 'ACCEPT',
            sourceStartSec: 0.04,
            sourceEndSec: 0.95,
            overallScore: 91,
            confidence: 0.92,
            aestheticReason: 'REF001 ile soğuk telemetri kimliği eşleşti, doğal kuyruklu sonar.',
          },
        ],
      })
    );
    assert.equal(
      promotedAccept.ok,
      true,
      `Expected E -> D promotion to succeed, issues: ${promotedAccept.validation.issues
        .map((i) => i.message)
        .join('; ')}`
    );
    assert.equal(promotedAccept.masteredCount, 1);
    assert.equal(promotedAccept.finals.length, 1);
    assert.equal(promotedAccept.finals[0].sourceClass, 'D');
    assert.deepEqual(promotedAccept.finals[0].neonAnalysis.referenceIds, ['REF001']);
    assert.equal(promotedAccept.finals[0].neonAnalysis.referenceMatchStatus, 'VERIFIED_REFERENCE_MATCHED');

    const promotedCandidate = store.getState().themes.ds2.candidates.find((c) => c.id === 'DS042');
    assert.equal(promotedCandidate?.sourceClass, 'D');
    assert.equal(promotedCandidate?.previousSourceClass, 'E');
    assert.equal(promotedCandidate?.status, 'selected_pass1');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Turn B (2d): importPass1AnalysisAndMaster enforces A/B/C class and referenceReel membership, and surfaces event-mismatch referenceMatchWarning in manifest & CREDITS.txt', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-2d-ref-guard-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();

    const ds2Dir = path.join(tmpRoot, 'candidates', 'ds2');
    await fs.mkdir(ds2Dir, { recursive: true });

    const files = [
      'DS001_ref_b_end.wav',
      'DS002_ref_d_invalid.wav',
      'DS003_ref_noclass_invalid.wav',
      'DS004_ref_b_out_of_reel.wav',
      'DS042_clean_sonar_ping_soft.wav',
    ];
    for (const f of files) {
      await createSynthWav(path.join(ds2Dir, f), 1.4, 48000, 2, 620, 0.04, 1.05, 0.0, 0.6);
    }

    const mkCand = async (opts: {
      id: string;
      storedFilename: string;
      title: string;
      originType: 'original_game' | 'licensed_alternative';
      sourceClass?: 'B' | 'D' | 'E';
      isReference?: boolean;
      referenceId?: string;
      targetEventHint: 'end' | 'notification';
      licenseVerified: boolean;
    }): Promise<CandidateAudio> => {
      const p = path.join(ds2Dir, opts.storedFilename);
      const buf = await fs.readFile(p);
      const probe = await probeAudioFile(p);
      const pcm = await decodeToFloat32Pcm(p, probe.sampleRateHz, probe.channels);
      const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, Math.min(2, probe.channels));
      return {
        id: opts.id,
        gameCode: 'ds2',
        targetCategoryHint: opts.targetEventHint === 'end' ? 'end' : 'auto',
        targetEventHint: opts.targetEventHint,
        originType: opts.originType,
        sourceClass: opts.sourceClass,
        isReference: opts.isReference,
        referenceId: opts.referenceId,
        sha256: computeSha256Hex(buf),
        magicFormat: 'wav',
        sourceName: opts.isReference ? 'Reference Archive' : 'Freesound',
        sourceTitle: opts.title,
        sourceAuthor: 'tester',
        sourceUrl: `https://freesound.org/people/tester/sounds/${opts.id}/`,
        licenseInfo: opts.isReference ? 'PROPRIETARY_GAME_AUDIO_REFERENCE' : 'Creative Commons 0',
        licenseVerified: opts.licenseVerified,
        originalFilename: opts.storedFilename,
        storedFilename: opts.storedFilename,
        mimeType: 'audio/wav',
        fileSizeBytes: buf.byteLength,
        dsp,
        segments: computeOverlappingWindows(dsp.durationSec, 12, 2, 3),
        status: 'collected',
        createdAt: new Date().toISOString(),
      };
    };

    const refB = await mkCand({
      id: 'DS001',
      storedFilename: 'DS001_ref_b_end.wav',
      title: 'DHV Magellan Horn Original',
      originType: 'original_game',
      sourceClass: 'B',
      isReference: true,
      referenceId: 'REF001',
      targetEventHint: 'end',
      licenseVerified: false,
    });
    const refD = await mkCand({
      id: 'DS002',
      storedFilename: 'DS002_ref_d_invalid.wav',
      title: 'Misclassified Class D Reference',
      originType: 'licensed_alternative',
      sourceClass: 'D',
      isReference: true,
      referenceId: 'REF002',
      targetEventHint: 'notification',
      licenseVerified: true,
    });
    const refNoClass = await mkCand({
      id: 'DS003',
      storedFilename: 'DS003_ref_noclass_invalid.wav',
      title: 'Classless Reference',
      originType: 'licensed_alternative',
      sourceClass: undefined,
      isReference: true,
      referenceId: 'REF003',
      targetEventHint: 'notification',
      licenseVerified: true,
    });
    const refOutOfReel = await mkCand({
      id: 'DS004',
      storedFilename: 'DS004_ref_b_out_of_reel.wav',
      title: 'Late Added Ref Not In Reel',
      originType: 'original_game',
      sourceClass: 'B',
      isReference: true,
      referenceId: 'REF004',
      targetEventHint: 'notification',
      licenseVerified: false,
    });
    const cleanE = await mkCand({
      id: 'DS042',
      storedFilename: 'DS042_clean_sonar_ping_soft.wav',
      title: 'clean sonar ping soft',
      originType: 'licensed_alternative',
      sourceClass: 'E',
      targetEventHint: 'notification',
      licenseVerified: true,
    });

    const ds2State = store.getState().themes.ds2;
    ds2State.candidates.push(refB, refD, refNoClass, cleanE);

    // Build referenceReel + Pass-1 reel BEFORE adding DS004 (so REF004 is NOT in workspace.referenceReel.entries)
    const pass1Batches = await store.rebuildPass1Reels('ds2');
    assert.equal(pass1Batches.length, 1);
    const batchId = pass1Batches[0].batchId;
    ds2State.candidates.push(refOutOfReel);

    const tryImportWithRef = (refId: string) =>
      store.importPass1AnalysisAndMaster(
        'ds2',
        JSON.stringify({
          batchId,
          themeId: 'ds2',
          scope: 'PREMIUM',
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
              overallScore: 90,
              confidence: 0.91,
              aestheticReason: '2d referans doğrulama testi.',
            },
          ],
        })
      );

    // 1. Fabricated REF999 -> REJECT
    const rFake = await tryImportWithRef('REF999');
    assert.equal(rFake.ok, false);
    assert.equal(rFake.masteredCount, 0);

    // 2. Class D reference -> REJECT
    const rClassD = await tryImportWithRef('REF002');
    assert.equal(rClassD.ok, false);
    assert.equal(rClassD.masteredCount, 0);
    assert.ok(rClassD.validation.issues.some((i) => /A\/B\/C/.test(i.message)));

    // 3. Classless reference -> REJECT
    const rNoClass = await tryImportWithRef('REF003');
    assert.equal(rNoClass.ok, false);
    assert.equal(rNoClass.masteredCount, 0);
    assert.ok(rNoClass.validation.issues.some((i) => /A\/B\/C/.test(i.message)));

    // 4. Out-of-reel Class B reference (not in workspace.referenceReel.entries) -> REJECT
    const rOutOfReel = await tryImportWithRef('REF004');
    assert.equal(rOutOfReel.ok, false);
    assert.equal(rOutOfReel.masteredCount, 0);
    assert.ok(rOutOfReel.validation.issues.some((i) => /reference_reel/.test(i.message)));

    // 5. Event-type mismatch (REF001 is Class B in referenceReel with targetEventHint 'end', DS042 selected as 'notification') -> ACCEPT + referenceMatchWarning
    const rMismatch = await tryImportWithRef('REF001');
    assert.equal(
      rMismatch.ok,
      true,
      `Event mismatch must NOT block acceptance: ${rMismatch.validation.issues.map((i) => i.message).join('; ')}`
    );
    assert.equal(rMismatch.masteredCount, 1);
    const warning = rMismatch.finals[0].neonAnalysis.referenceMatchWarning;
    assert.ok(warning && warning.includes('REF001') && warning.includes('end') && warning.includes('notification'));

    // Verify manifest.json AND CREDITS.txt carry referenceMatchWarning
    const zipResult = await buildAndVerifyZipArchive(
      rMismatch.finals,
      (asset) => store.getMasteredFilePath(asset.gameCode, asset.outputFilename),
      undefined,
      { scope: 'PREMIUM', includedThemes: ['ds2'] }
    );
    assert.equal(zipResult.verification.valid, true, zipResult.verification.issues.join('; '));
    assert.equal(zipResult.manifest.entries[0].externalNeonEvaluation.referenceMatchWarning, warning);
    const exportedZip = new AdmZip(zipResult.buffer);
    const creditsText = exportedZip.getEntry(CREDITS_FILENAME)?.getData().toString('utf-8') ?? '';
    assert.ok(creditsText.includes('REFERANS OLAY TÜRÜ UYARILARI'));
    assert.ok(creditsText.includes(warning!));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Step 2b/2c/2d: restore & rehydrate quarantine unregistered ZIP/client files while keeping registered ones, and lastBackupExportedAt persists across restarts', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-step2-guard-'));
  try {
    const store1 = new PipelineStore(tmpRoot);
    await store1.init();

    const regPath = path.join(tmpRoot, 'reg_sample.wav');
    const orphanPath = path.join(tmpRoot, 'orphan_sample.wav');
    await createSynthWav(regPath, 1.2, 48000, 2, 440, 0.05, 1.0, 0.0, 0.6);
    await createSynthWav(orphanPath, 0.9, 48000, 2, 330, 0.05, 0.7, 0.0, 0.55);
    const regBuf = await fs.readFile(regPath);
    const orphanBuf = await fs.readFile(orphanPath);

    // 1. Ingest a real registered candidate in ds2
    const ing = await store1.ingestUploadedFiles(
      'ds2',
      [{ originalname: 'DS2_Registered_Sonar.wav', buffer: regBuf, mimetype: 'audio/wav' }],
      {
        originType: 'licensed_alternative',
        sourceClass: 'E',
        licenseInfo: 'Creative Commons 0',
        categoryHint: 'auto',
      }
    );
    assert.equal(ing.ingested.length, 1);
    const regStoredName = ing.ingested[0].storedFilename;
    const mutationAfterIngest = store1.getState().lastStateMutationAt;
    assert.ok(mutationAfterIngest, 'lastStateMutationAt must be recorded after mutation');
    assert.equal(store1.getState().lastBackupExportedAt, undefined);

    // 2. Export backup ZIP -> records lastBackupExportedAt >= lastStateMutationAt
    const backup = await store1.exportWorkspaceBackupZip();
    const exportedAt = store1.getState().lastBackupExportedAt;
    assert.ok(exportedAt, 'lastBackupExportedAt must be set after exportWorkspaceBackupZip');
    assert.ok(
      Date.parse(exportedAt!) >= Date.parse(store1.getState().lastStateMutationAt!),
      'lastBackupExportedAt must be >= lastStateMutationAt immediately after backup export'
    );

    // 3. Restart store (fresh PipelineStore instance on same tmpRoot) -> timestamps MUST persist
    const storeRestarted = new PipelineStore(tmpRoot);
    await storeRestarted.init();
    assert.equal(storeRestarted.getState().lastBackupExportedAt, exportedAt);
    assert.equal(storeRestarted.getState().lastStateMutationAt, mutationAfterIngest);

    // 4. Tamper backup ZIP by injecting an unregistered candidate (3.mp3) and unregistered mastered file
    const tamperedZip = new AdmZip(backup);
    tamperedZip.addFile('candidates/ds2/3.mp3', orphanBuf);
    tamperedZip.addFile('mastered/ds2/ghost_master_01.wav', orphanBuf);
    const tamperedBuf = tamperedZip.toBuffer();

    const tmpRestoreRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-step2-restore-'));
    try {
      const storeRestore = new PipelineStore(tmpRestoreRoot);
      await storeRestore.init();
      const res = await storeRestore.restoreWorkspaceBackupZip(tamperedBuf);

      assert.equal(res.restoredCandidates, 1);
      assert.equal(res.restoredFinals, 0);

      // Active candidates/ds2 must contain ONLY the registered file, NEVER 3.mp3
      const activeCandFiles = await fs.readdir(path.join(tmpRestoreRoot, 'candidates', 'ds2'));
      assert.deepEqual(activeCandFiles, [regStoredName]);

      // Active mastered/ds2 must NOT contain ghost_master_01.wav
      const activeMasteredFiles = await fs
        .readdir(path.join(tmpRestoreRoot, 'mastered', 'ds2'))
        .catch(() => [] as string[]);
      assert.deepEqual(activeMasteredFiles, []);

      // Both unregistered ZIP entries must exist in _quarantine (zero deletion!)
      assert.ok(
        res.quarantinedFiles.some((p) => p.includes('_quarantine/ds2/') && p.endsWith('/candidates/3.mp3')),
        `Expected 3.mp3 in quarantine, got: ${res.quarantinedFiles.join(', ')}`
      );
      assert.ok(
        res.quarantinedFiles.some(
          (p) => p.includes('_quarantine/ds2/') && p.endsWith('/mastered/ghost_master_01.wav')
        ),
        `Expected ghost_master_01.wav in quarantine, got: ${res.quarantinedFiles.join(', ')}`
      );
      for (const rel of res.quarantinedFiles) {
        const stat = await fs.stat(path.join(tmpRestoreRoot, rel));
        assert.ok(stat.size > 0);
      }
    } finally {
      await fs.rm(tmpRestoreRoot, { recursive: true, force: true });
    }

    // 5. Rehydrate into a fresh empty store with BOTH a registered file and an unregistered orphan (3.mp3)
    const tmpRehydrateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-step2-rehydrate-'));
    try {
      const storeRehydrate = new PipelineStore(tmpRehydrateRoot);
      await storeRehydrate.init();
      const snapshot = structuredClone(store1.getState().themes.ds2);
      const rehydRes = await storeRehydrate.rehydrateThemeFromClient('ds2', snapshot, [
        { scope: 'candidate', filename: regStoredName, base64: regBuf.toString('base64') },
        { scope: 'candidate', filename: '3.mp3', base64: orphanBuf.toString('base64') },
      ]);

      const activeCandFiles = await fs.readdir(path.join(tmpRehydrateRoot, 'candidates', 'ds2'));
      assert.deepEqual(activeCandFiles, [regStoredName]);
      assert.ok(
        rehydRes.quarantinedFiles.some(
          (p) => p.includes('_quarantine/ds2/') && p.endsWith('/candidates/3.mp3')
        ),
        `Expected orphan 3.mp3 quarantined during rehydrate, got: ${rehydRes.quarantinedFiles.join(', ')}`
      );
      for (const rel of rehydRes.quarantinedFiles) {
        const stat = await fs.stat(path.join(tmpRehydrateRoot, rel));
        assert.ok(stat.size > 0);
      }
    } finally {
      await fs.rm(tmpRehydrateRoot, { recursive: true, force: true });
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Step 1a/1c: License gate lifts licenseVerified===false ONLY for non-reference A/B + original_game + personalUseOnly=true, preserves personalUseOnly/sourceFormat/isPreview, and rejects all 4 disallowed paths', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-cp-license-gate-5cases-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();

    const cpDir = path.join(tmpRoot, 'candidates', 'cyberpunk');
    await fs.mkdir(cpDir, { recursive: true });

    const makeCand = async (
      id: string,
      freqHz: number,
      overrides: Partial<CandidateAudio>
    ): Promise<CandidateAudio> => {
      const filename = `${id}_test_asset.wav`;
      const fp = path.join(cpDir, filename);
      await createSynthWav(fp, 1.85, 48000, 1, freqHz, 0.03, 1.7, 0.0, 0.56);
      const buf = await fs.readFile(fp);
      const probe = await probeAudioFile(fp);
      const pcm = await decodeToFloat32Pcm(fp, probe.sampleRateHz, probe.channels);
      const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, 1);
      const isPreview = overrides.isPreview ?? false;
      return {
        id,
        gameCode: 'cyberpunk',
        targetCategoryHint: 'start',
        targetEventHint: 'start',
        originType: 'original_game',
        sourceClass: 'A',
        isReference: false,
        personalUseOnly: true,
        sha256: computeSha256Hex(buf),
        magicFormat: 'wav',
        sourceFormat: overrides.sourceFormat ?? formatSourceAudioFormat(probe, isPreview),
        isPreview,
        sourceName: 'Cyberpunk 2077 SoundDB (v2.3.1b-2)',
        sourceTitle: `${id}_ui_jingle_new_area`,
        sourceAuthor: 'CD PROJEKT RED',
        sourceUrl: `https://sounddb.redmodding.org/sfx?q=${id}`,
        licenseInfo: 'PROPRIETARY_GAME_AUDIO_PREVIEW (Yalnızca Kişisel Kullanım)',
        licenseVerified: false,
        originalFilename: `${id}.ogg`,
        storedFilename: filename,
        mimeType: 'audio/ogg',
        fileSizeBytes: buf.byteLength,
        dsp,
        segments: computeOverlappingWindows(dsp.durationSec, 12, 2, 2),
        status: 'collected',
        createdAt: new Date().toISOString(),
        ...overrides,
      };
    };

    // (a) Allowed: non-reference Class A + original_game + personalUseOnly=true + licenseVerified=false
    const candAAllowed = await makeCand('CP011', 520, {
      originType: 'original_game',
      sourceClass: 'A',
      isReference: false,
      personalUseOnly: true,
      licenseVerified: false,
      sourceFormat: 'ogg/opus 48kHz mono ~32kbps preview',
      isPreview: true,
    });
    // (a2) Allowed backup for Pass-2 replacement test: Class B + original_game + personalUseOnly=true + licenseVerified=false
    const candBAllowed = await makeCand('CP012', 560, {
      originType: 'original_game',
      sourceClass: 'B',
      isReference: false,
      personalUseOnly: true,
      licenseVerified: false,
      sourceFormat: 'ogg/opus 48kHz mono ~28kbps preview',
      isPreview: true,
    });
    // (b1) Rejected: Class D stock with licenseVerified=false
    const candDUnverified = await makeCand('CP013', 600, {
      originType: 'licensed_alternative',
      sourceClass: 'D',
      isReference: false,
      personalUseOnly: false,
      licenseVerified: false,
      sourceName: 'Freesound',
      licenseInfo: 'Hak durumu belirsiz',
    });
    // (b2) Rejected: Class E stock with licenseVerified=false
    const candEUnverified = await makeCand('CP014', 640, {
      originType: 'licensed_alternative',
      sourceClass: 'E',
      isReference: false,
      personalUseOnly: false,
      licenseVerified: false,
      sourceName: 'Freesound',
      licenseInfo: 'Hak durumu belirsiz',
    });
    // (c) Rejected: unpromoted isReference=true Class A
    const candRefUnpromoted = await makeCand('CP015', 680, {
      originType: 'original_game',
      sourceClass: 'A',
      isReference: true,
      referenceId: 'REF001',
      promotedForFinal: false,
      personalUseOnly: true,
      licenseVerified: false,
      isPreview: true,
    });
    // (d) Rejected: Class C soundtrack
    const candClassC = await makeCand('CP016', 720, {
      originType: 'original_soundtrack',
      sourceClass: 'C',
      isReference: false,
      personalUseOnly: true,
      licenseVerified: false,
    });
    // (e) Rejected: sourceClass A but originType !== 'original_game'
    const candAWrongOrigin = await makeCand('CP017', 760, {
      originType: 'licensed_alternative',
      sourceClass: 'A',
      isReference: false,
      personalUseOnly: true,
      licenseVerified: false,
    });

    store.getState().themes.cyberpunk.candidates.push(
      candAAllowed,
      candBAllowed,
      candDUnverified,
      candEUnverified,
      candRefUnpromoted,
      candClassC,
      candAWrongOrigin
    );
    const batches = await store.rebuildPass1Reels('cyberpunk');
    assert.equal(batches.length, 1);
    const batchId = batches[0].batchId;

    // Verify sourceFormat and isPreview appear on audition_manifest entries
    const reelEntryA = batches[0].entries.find((e) => e.baseCandidateId === 'CP011');
    assert.ok(reelEntryA);
    assert.equal(reelEntryA.sourceFormat, 'ogg/opus 48kHz mono ~32kbps preview');
    assert.equal(reelEntryA.isPreview, true);

    const makeSelectionPayload = (
      candidateId: string,
      sourceClass: 'A' | 'B' | 'C' | 'D' | 'E',
      extra: Record<string, unknown> = {}
    ) =>
      JSON.stringify({
        batchId,
        themeId: 'cyberpunk',
        scope: 'PREMIUM',
        selections: [
          {
            candidateId,
            themeId: 'cyberpunk',
            eventId: 'start',
            variantIndex: 1,
            sourceClass,
            referenceIds: [],
            referenceMatchStatus: 'UNVERIFIED_IDENTITY',
            decision: 'ACCEPT',
            sourceStartSec: 0.03,
            sourceEndSec: 1.7,
            overallScore: 91,
            confidence: 0.92,
            aestheticReason: `Lisans kapısı testi (${candidateId}).`,
            suggestedFadeInMs: 6,
            suggestedFadeOutMs: 50,
            tailCutDetected: false,
            ...extra,
          },
        ],
      });

    // (b1) Class D + licenseVerified=false -> REJECT
    const resD = await store.importPass1AnalysisAndMaster(
      'cyberpunk',
      makeSelectionPayload('CP013', 'D')
    );
    assert.equal(resD.ok, false);
    assert.equal(resD.masteredCount, 0);
    assert.ok(
      resD.validation.issues.some(
        (i) => i.field === 'selections[0].licenseVerified' && i.candidateId === 'CP013'
      )
    );

    // (b2) Class E + licenseVerified=false (even with valid REF001) -> REJECT
    const resE = await store.importPass1AnalysisAndMaster(
      'cyberpunk',
      makeSelectionPayload('CP014', 'E', {
        referenceIds: ['REF001'],
        referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED',
      })
    );
    assert.equal(resE.ok, false);
    assert.equal(resE.masteredCount, 0);
    assert.ok(
      resE.validation.issues.some(
        (i) => i.field === 'selections[0].licenseVerified' && i.candidateId === 'CP014'
      )
    );

    // (c) Unpromoted isReference=true Class A -> REJECT
    const resRef = await store.importPass1AnalysisAndMaster(
      'cyberpunk',
      makeSelectionPayload('CP015', 'A')
    );
    assert.equal(resRef.ok, false);
    assert.equal(resRef.masteredCount, 0);

    // (d) Class C -> REJECT
    const resC = await store.importPass1AnalysisAndMaster(
      'cyberpunk',
      makeSelectionPayload('CP016', 'C')
    );
    assert.equal(resC.ok, false);
    assert.equal(resC.masteredCount, 0);

    // (e) Class A but originType !== 'original_game' -> REJECT
    const resWrongOrigin = await store.importPass1AnalysisAndMaster(
      'cyberpunk',
      makeSelectionPayload('CP017', 'A')
    );
    assert.equal(resWrongOrigin.ok, false);
    assert.equal(resWrongOrigin.masteredCount, 0);
    assert.ok(
      resWrongOrigin.validation.issues.some(
        (i) => i.field === 'selections[0].licenseVerified' && i.candidateId === 'CP017'
      )
    );

    // (a) Non-reference Class A + original_game + personalUseOnly=true + licenseVerified=false -> ACCEPT
    const resA = await store.importPass1AnalysisAndMaster(
      'cyberpunk',
      makeSelectionPayload('CP011', 'A')
    );
    assert.equal(resA.ok, true, JSON.stringify(resA.validation.issues));
    assert.equal(resA.masteredCount, 1);
    assert.equal(resA.finals.length, 1);
    assert.equal(resA.finals[0].personalUseOnly, true);
    assert.equal(resA.finals[0].sourceFormat, 'ogg/opus 48kHz mono ~32kbps preview');
    assert.equal(resA.finals[0].isPreview, true);

    // Verify manifest.json and CREDITS.txt carry personalUseOnly: true + sourceFormat + isPreview
    const manifest = buildManifestObject(resA.finals, 'PREMIUM', ['cyberpunk']);
    assert.equal(manifest.entries.length, 1);
    assert.equal(manifest.entries[0].personalUseOnly, true);
    assert.equal(manifest.entries[0].sourceFormat, 'ogg/opus 48kHz mono ~32kbps preview');
    assert.equal(manifest.entries[0].isPreview, true);
    assert.equal(manifest.licensingSummary?.personalUseOnlyCount, 1);
    const credits = buildCreditsText(manifest);
    assert.ok(credits.includes('YALNIZCA KİŞİSEL KULLANIM (personalUseOnly: true)'));
    assert.ok(credits.includes(manifest.entries[0].relativePath));

    // Pass-2 replace_with_alternative enforces the exact same 4-condition rule
    const pass2BatchId = resA.pass2Reel!.batchId;
    const finalId = resA.finals[0].id;
    const pass2Blocked = await store.importPass2ReviewAndRevise(
      'cyberpunk',
      JSON.stringify({
        batchId: pass2BatchId,
        themeId: 'cyberpunk',
        reviews: [
          {
            finalId,
            naturalStart: true,
            naturalEnd: true,
            abruptCutFeel: false,
            fitsGameAtmosphere: true,
            fatiguingOnRepeat: false,
            fitsTargetFunction: true,
            decision: 'replace_with_alternative',
            replacementCandidateId: 'CP017',
            reviewReason: 'originType original_game olmayan A adayı reddedilmeli.',
          },
        ],
      })
    );
    assert.equal(pass2Blocked.ok, true);
    assert.equal(pass2Blocked.updatedFinals[0].candidateId, 'CP011');
    assert.ok(pass2Blocked.summary.some((s: string) => s.includes('reddedildi')));

    const pass2Allowed = await store.importPass2ReviewAndRevise(
      'cyberpunk',
      JSON.stringify({
        batchId: pass2BatchId,
        themeId: 'cyberpunk',
        reviews: [
          {
            finalId,
            naturalStart: true,
            naturalEnd: true,
            abruptCutFeel: false,
            fitsGameAtmosphere: true,
            fatiguingOnRepeat: false,
            fitsTargetFunction: true,
            decision: 'replace_with_alternative',
            replacementCandidateId: 'CP012',
            reviewReason: 'Referans dışı B + original_game + personalUseOnly=true yedek kabul edilmeli.',
          },
        ],
      })
    );
    assert.equal(pass2Allowed.ok, true);
    assert.equal(pass2Allowed.updatedFinals[0].candidateId, 'CP012');
    assert.equal(pass2Allowed.updatedFinals[0].personalUseOnly, true);
    assert.equal(pass2Allowed.updatedFinals[0].sourceFormat, 'ogg/opus 48kHz mono ~28kbps preview');
    assert.equal(pass2Allowed.updatedFinals[0].isPreview, true);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Step 1d: rebuildPass1Reels writes all 10 reference entries and Search Grounding KAPALI warning into neon_analysis_prompt', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-cp-10refs-prompt-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();
    const cpDir = path.join(tmpRoot, 'candidates', 'cyberpunk');
    await fs.mkdir(cpDir, { recursive: true });

    const candidates: CandidateAudio[] = [];
    for (let i = 1; i <= 10; i++) {
      const id = `CP${String(i).padStart(3, '0')}`;
      const refId = `REF${String(i).padStart(3, '0')}`;
      const fname = `${id}_ref_${i}.wav`;
      const fp = path.join(cpDir, fname);
      await createSynthWav(fp, 0.8, 48000, 1, 400 + i * 35, 0.02, 0.65, 0.0, 0.55);
      const buf = await fs.readFile(fp);
      const probe = await probeAudioFile(fp);
      const pcm = await decodeToFloat32Pcm(fp, probe.sampleRateHz, probe.channels);
      const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, 1);
      candidates.push({
        id,
        gameCode: 'cyberpunk',
        targetCategoryHint: 'auto',
        targetEventHint: 'ui_select',
        originType: 'original_game',
        sourceClass: 'A',
        isReference: true,
        personalUseOnly: true,
        referenceId: refId,
        gameEventName: `ui_cp_ref_event_${i}`,
        sha256: computeSha256Hex(buf),
        magicFormat: 'wav',
        sourceFormat: formatSourceAudioFormat(probe, true),
        isPreview: true,
        sourceName: 'Cyberpunk 2077 SoundDB',
        sourceTitle: `ui_cp_ref_event_${i} [#${1000 + i}]`,
        sourceAuthor: 'CD PROJEKT RED',
        sourceUrl: `https://sounddb.redmodding.org/sfx?q=${1000 + i}`,
        licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE',
        licenseVerified: false,
        originalFilename: `${1000 + i}.ogg`,
        storedFilename: fname,
        mimeType: 'audio/ogg',
        fileSizeBytes: buf.byteLength,
        dsp,
        segments: computeOverlappingWindows(dsp.durationSec, 12, 2, 2),
        status: 'collected',
        createdAt: new Date().toISOString(),
      });
    }

    // Add 1 non-reference pilot candidate
    const pilotFile = 'CP011_pilot_start.wav';
    const pilotPath = path.join(cpDir, pilotFile);
    await createSynthWav(pilotPath, 1.8, 48000, 1, 510, 0.03, 1.65, 0.0, 0.55);
    const pilotBuf = await fs.readFile(pilotPath);
    const pilotProbe = await probeAudioFile(pilotPath);
    const pilotPcm = await decodeToFloat32Pcm(pilotPath, pilotProbe.sampleRateHz, pilotProbe.channels);
    const pilotDsp = analyzePcmSignal(pilotPcm, pilotProbe.sampleRateHz, 1);
    candidates.push({
      id: 'CP011',
      gameCode: 'cyberpunk',
      targetCategoryHint: 'start',
      targetEventHint: 'start',
      originType: 'original_game',
      sourceClass: 'A',
      isReference: false,
      personalUseOnly: true,
      gameEventName: 'ui_jingle_new_area',
      sha256: computeSha256Hex(pilotBuf),
      magicFormat: 'wav',
      sourceFormat: formatSourceAudioFormat(pilotProbe, true),
      isPreview: true,
      sourceName: 'Cyberpunk 2077 SoundDB',
      sourceTitle: 'ui_jingle_new_area [#1002358613]',
      sourceAuthor: 'CD PROJEKT RED',
      sourceUrl: 'https://sounddb.redmodding.org/sfx?q=1002358613',
      licenseInfo: 'PROPRIETARY_GAME_AUDIO_PREVIEW',
      licenseVerified: false,
      originalFilename: '1002358613.ogg',
      storedFilename: pilotFile,
      mimeType: 'audio/ogg',
      fileSizeBytes: pilotBuf.byteLength,
      dsp: pilotDsp,
      segments: computeOverlappingWindows(pilotDsp.durationSec, 12, 2, 2),
      status: 'collected',
      createdAt: new Date().toISOString(),
    });

    store.getState().themes.cyberpunk.candidates.push(...candidates);
    const batches = await store.rebuildPass1Reels('cyberpunk');
    assert.equal(batches.length, 1);
    assert.equal(store.getState().themes.cyberpunk.referenceReel?.entries.length, 10);

    const promptPath = path.join(tmpRoot, 'reels', 'cyberpunk', batches[0].promptFilename);
    const promptOnDisk = await fs.readFile(promptPath, 'utf-8');
    assert.ok(promptOnDisk.includes('Aşağıdaki 10 ses, Cyberpunk 2077 için DOĞRULANMIŞ İŞİTSEL REFERANS'));
    assert.ok(
      promptOnDisk.includes(
        "Google Search Grounding KAPALI olmalı (yalnızca eklenen sesleri dinle, web'den veri getirme)"
      )
    );
    for (let i = 1; i <= 10; i++) {
      const refId = `REF${String(i).padStart(3, '0')}`;
      assert.ok(promptOnDisk.includes(`- ${refId} |`), `Prompt on disk missing ${refId}`);
    }

    const manifestPath = path.join(tmpRoot, 'reels', 'cyberpunk', batches[0].manifestFilename);
    const manifestOnDisk = JSON.parse(await fs.readFile(manifestPath, 'utf-8')) as {
      referenceCount: number;
      entries: Array<{ candidateId: string; sourceFormat?: string; isPreview?: boolean }>;
    };
    assert.equal(manifestOnDisk.referenceCount, 10);
    assert.equal(manifestOnDisk.entries[0].candidateId, 'CP011');
    assert.ok(manifestOnDisk.entries[0].sourceFormat?.includes('preview'));
    assert.equal(manifestOnDisk.entries[0].isPreview, true);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Higher-scored promoted KAYNAK_KISA final is not evicted by lower-scored OK stock final, and evicted candidate status resets', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-er-slot-ranking-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();
    const erDir = path.join(tmpRoot, 'candidates', 'eldenring');
    await fs.mkdir(erDir, { recursive: true });

    const makeCand = async (opts: {
      id: string;
      durSec: number;
      freq: number;
      originType: 'original_game' | 'licensed_alternative';
      sourceClass: 'B' | 'D';
      isReference?: boolean;
      referenceId?: string;
      promotedForFinal?: boolean;
      licenseVerified: boolean;
      title: string;
    }): Promise<CandidateAudio> => {
      const fname = `${opts.id}_audio.wav`;
      const fp = path.join(erDir, fname);
      await createSynthWav(fp, opts.durSec, 48000, 1, opts.freq, 0.02, opts.durSec - 0.1, 0.0, 0.55);
      const buf = await fs.readFile(fp);
      const probe = await probeAudioFile(fp);
      const pcm = await decodeToFloat32Pcm(fp, probe.sampleRateHz, probe.channels);
      const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, 1);
      return {
        id: opts.id,
        gameCode: 'eldenring',
        targetCategoryHint: 'end',
        targetEventHint: 'end',
        originType: opts.originType,
        sourceClass: opts.sourceClass,
        isReference: opts.isReference,
        referenceId: opts.referenceId,
        promotedForFinal: opts.promotedForFinal,
        personalUseOnly: opts.sourceClass === 'B' ? true : false,
        sha256: computeSha256Hex(buf),
        magicFormat: 'wav',
        sourceFormat: formatSourceAudioFormat(probe, false),
        isPreview: false,
        sourceName: opts.sourceClass === 'B' ? 'Elden Ring Recording' : 'Freesound',
        sourceTitle: opts.title,
        sourceAuthor: 'Tester',
        sourceUrl: 'https://freesound.org/people/t/sounds/1/',
        licenseInfo: opts.licenseVerified ? 'Creative Commons 0 (Public Domain)' : 'PROPRIETARY_GAME_AUDIO_REFERENCE',
        licenseVerified: opts.licenseVerified,
        originalFilename: fname,
        storedFilename: fname,
        mimeType: 'audio/wav',
        fileSizeBytes: buf.byteLength,
        dsp,
        segments: computeOverlappingWindows(dsp.durationSec, 12, 2, 2),
        status: 'collected',
        createdAt: new Date().toISOString(),
      };
    };

    const er001 = await makeCand({
      id: 'ER001',
      durSec: 2.9, // slightly under 3.0s -> KAYNAK_KISA + NEEDS_REVIEW
      freq: 440,
      originType: 'original_game',
      sourceClass: 'B',
      isReference: true,
      referenceId: 'REF001',
      promotedForFinal: true,
      licenseVerified: false,
      title: 'Site of Grace Discovered',
    });
    const er002 = await makeCand({
      id: 'ER002',
      durSec: 4.2,
      freq: 330,
      originType: 'original_game',
      sourceClass: 'B',
      isReference: true,
      referenceId: 'REF002',
      promotedForFinal: true,
      licenseVerified: false,
      title: 'Enemy Felled',
    });
    const er024 = await makeCand({
      id: 'ER024',
      durSec: 4.0,
      freq: 290,
      originType: 'licensed_alternative',
      sourceClass: 'D',
      licenseVerified: true,
      title: 'Celestial Gong',
    });
    const er016 = await makeCand({
      id: 'ER016',
      durSec: 3.8,
      freq: 520,
      originType: 'licensed_alternative',
      sourceClass: 'D',
      licenseVerified: true,
      title: 'Ring Sound',
    });

    store.getState().themes.eldenring.candidates.push(er001, er002, er024, er016);
    await store.rebuildPass1Reels('eldenring');

    // First batch selects stock ER024 (89.6) and ER016 (87.5)
    const batch1 = await store.importPass1AnalysisAndMaster(
      'eldenring',
      JSON.stringify({
        batchId: 'ER-B01',
        themeId: 'eldenring',
        scope: 'PREMIUM',
        selections: [
          {
            batchId: 'ER-B01',
            candidateId: 'ER024',
            themeId: 'eldenring',
            eventId: 'end',
            category: 'end',
            variantIndex: 1,
            sourceClass: 'D',
            referenceIds: ['REF001'],
            referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED',
            identityScore: 90,
            familyCoherenceScore: 89,
            functionalScore: 90,
            fatigueScore: 89,
            technicalScore: 90,
            overallScore: 89.6,
            score: 89.6,
            confidence: 0.9,
            sourceStartSec: 0,
            sourceEndSec: 3.9,
            decision: 'ACCEPT',
            aestheticReason: 'Celestial gong resolution.',
          },
          {
            batchId: 'ER-B01',
            candidateId: 'ER016',
            themeId: 'eldenring',
            eventId: 'end',
            category: 'end',
            variantIndex: 2,
            sourceClass: 'D',
            referenceIds: ['REF001'],
            referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED',
            identityScore: 88,
            familyCoherenceScore: 87,
            functionalScore: 87,
            fatigueScore: 88,
            technicalScore: 87,
            overallScore: 87.5,
            score: 87.5,
            confidence: 0.88,
            sourceStartSec: 0,
            sourceEndSec: 3.7,
            decision: 'ACCEPT',
            aestheticReason: 'Ring sound resolution.',
          },
        ],
      })
    );
    assert.equal(batch1.ok, true);

    // Second batch selects promoted ER001 (96.2, KAYNAK_KISA) and ER002 (94.3, OK)
    const batch2 = await store.importPass1AnalysisAndMaster(
      'eldenring',
      JSON.stringify({
        batchId: 'ER-NEW',
        themeId: 'eldenring',
        scope: 'PREMIUM',
        selections: [
          {
            batchId: 'ER-NEW',
            candidateId: 'ER001',
            themeId: 'eldenring',
            eventId: 'end',
            category: 'end',
            variantIndex: 1,
            sourceClass: 'B',
            referenceIds: ['REF001'],
            referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED',
            identityScore: 99,
            familyCoherenceScore: 96,
            functionalScore: 94,
            fatigueScore: 95,
            technicalScore: 93,
            overallScore: 96.2,
            score: 96.2,
            confidence: 0.98,
            sourceStartSec: 0,
            sourceEndSec: 2.89,
            decision: 'ACCEPT',
            aestheticReason: 'Site of Grace signature end sound.',
          },
          {
            batchId: 'ER-NEW',
            candidateId: 'ER002',
            themeId: 'eldenring',
            eventId: 'end',
            category: 'end',
            variantIndex: 2,
            sourceClass: 'B',
            referenceIds: ['REF002'],
            referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED',
            identityScore: 98,
            familyCoherenceScore: 95,
            functionalScore: 93,
            fatigueScore: 88,
            technicalScore: 92,
            overallScore: 94.3,
            score: 94.3,
            confidence: 0.96,
            sourceStartSec: 0,
            sourceEndSec: 4.1,
            decision: 'ACCEPT',
            aestheticReason: 'Enemy Felled victory stinger.',
          },
        ],
      })
    );
    assert.equal(batch2.ok, true);

    const endFinals = store.getState().themes.eldenring.finals.filter((f) => f.eventId === 'end');
    assert.deepEqual(
      endFinals.map((f) => f.candidateId),
      ['ER001', 'ER002', 'ER024']
    );
    assert.equal(endFinals[0].outputFilename, 'eldenring_end_01.wav');
    assert.equal(endFinals[0].promotedFromReference, true);
    assert.equal(endFinals[0].qualityTag, 'KAYNAK_KISA');
    assert.equal(endFinals[0].reviewStatus, 'NEEDS_REVIEW');

    // Evicted ER016 must no longer stay falsely marked selected_pass1
    const er016After = store.getState().themes.eldenring.candidates.find((c) => c.id === 'ER016');
    assert.equal(er016After?.status, 'in_reel');

    // Consecutive rolling ER-NEW import (round 2) must preserve round 1's ER-NEW finals (ER001, ER002)
    // instead of wiping them out because both rounds share batchId "ER-NEW".
    const batch3 = await store.importPass1AnalysisAndMaster(
      'eldenring',
      JSON.stringify({
        batchId: 'ER-NEW',
        themeId: 'eldenring',
        scope: 'PREMIUM',
        selections: [
          {
            batchId: 'ER-NEW',
            candidateId: 'ER016',
            themeId: 'eldenring',
            eventId: 'start',
            category: 'start',
            variantIndex: 1,
            sourceClass: 'D',
            referenceIds: ['REF001'],
            referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED',
            identityScore: 87,
            familyCoherenceScore: 86,
            functionalScore: 82,
            fatigueScore: 92,
            technicalScore: 90,
            overallScore: 86.9,
            score: 86.9,
            confidence: 0.87,
            sourceStartSec: 0,
            sourceEndSec: 3.7,
            decision: 'ACCEPT',
            aestheticReason: 'Rolling ER-NEW round 2 start candidate.',
          },
        ],
      })
    );
    assert.equal(batch3.ok, true);

    const finalsAfterRound2 = store.getState().themes.eldenring.finals;
    assert.deepEqual(
      finalsAfterRound2.filter((f) => f.eventId === 'end').map((f) => f.candidateId),
      ['ER001', 'ER002', 'ER024'],
      'Round 1 ER-NEW finals (ER001, ER002) must survive a subsequent ER-NEW import'
    );
    assert.deepEqual(
      finalsAfterRound2.filter((f) => f.eventId === 'start').map((f) => f.candidateId),
      ['ER016'],
      'Round 2 ER-NEW selection (ER016) must be added alongside preserved finals'
    );

    // Explicitly rejecting a previously accepted final in a later ER-NEW round must remove it from finals
    const batch4 = await store.importPass1AnalysisAndMaster(
      'eldenring',
      JSON.stringify({
        batchId: 'ER-NEW',
        themeId: 'eldenring',
        scope: 'PREMIUM',
        selections: [],
        rejectedCandidates: [
          { candidateId: 'ER016', reason: 'Explicitly rejected in subsequent ER-NEW review.' },
        ],
      })
    );
    assert.equal(batch4.ok, true);
    const finalsAfterReject = store.getState().themes.eldenring.finals;
    assert.equal(
      finalsAfterReject.some((f) => f.candidateId === 'ER016'),
      false,
      'Explicitly rejected ER016 must be removed from finals'
    );
    assert.deepEqual(
      finalsAfterReject.filter((f) => f.eventId === 'end').map((f) => f.candidateId),
      ['ER001', 'ER002', 'ER024'],
      'Other prior ER-NEW finals must remain intact after rejecting ER016'
    );
    assert.equal(
      store.getState().themes.eldenring.candidates.find((c) => c.id === 'ER016')?.status,
      'rejected_pass1'
    );
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Missing-event search plans use concise 2-word Elden Ring Freesound queries, automatic 2-word simplification, and block modern household slop', () => {
  assert.equal(simplifyFreesoundQuery('bronze temple bell soft'), 'bronze temple');
  assert.equal(simplifyFreesoundQuery('stone slab slide soft'), 'stone slab');
  assert.equal(simplifyFreesoundQuery('stone tap'), null);

  const eldenEvents = [
    'ui_click',
    'ui_select',
    'ui_open',
    'ui_close',
    'ui_tab',
    'ui_toggle_on',
    'ui_toggle_off',
    'ui_slider',
    'ui_save',
    'pause',
    'resume',
    'break_start',
    'break_end',
    'theme_switch',
    'deepfocus_enter',
    'notification',
  ] as const;

  for (const ev of eldenEvents) {
    const plan = getMissingEventSearchPlan('eldenring', ev);
    assert.ok(plan.freesoundQueries.length >= 3, `${ev} should have >=3 queries`);
    assert.ok(
      plan.freesoundQueries[0].split(/\s+/).length <= 2,
      `${ev} primary Freesound query must be concise (<=2 words), got "${plan.freesoundQueries[0]}"`
    );
    assert.equal(
      plan.bigSoundBankQueries.includes('click'),
      false,
      `${ev} BigSoundBank queries for Elden Ring must not use generic "click"`
    );
  }

  for (const badTitle of [
    'Apple Magic Mouse, Single Click',
    'Microwave Bell',
    '1 pendulum chime',
    'Wheelbarrow of limestone, reversed',
  ]) {
    const res = evaluateAntiSlop(badTitle, '', 'eldenring');
    assert.equal(res.blocked, true, `Expected Elden Ring anti-slop to block "${badTitle}"`);
  }
});

test('Soundtrack Slice Selector detects silence-split phrases, renders preview WAV, masters Class C OST slice with personalUseOnly=true, and writes [soundtrack] in CREDITS/manifest', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'soundtrack-slice-test-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();

    // Build a 14-second synthetic OST WAV with 3 distinct musical phrases separated by quiet pauses
    const sr = TARGET_SAMPLE_RATE;
    const totalSamples = sr * 14;
    const ostPcm = new Float32Array(totalSamples);
    const writePhrase = (startSec: number, endSec: number, freq: number) => {
      const sIdx = Math.floor(startSec * sr);
      const eIdx = Math.floor(endSec * sr);
      for (let i = sIdx; i < eIdx; i++) {
        const t = (i - sIdx) / sr;
        const env = Math.min(1, t / 0.04) * Math.exp(-Math.max(0, t - 0.5) * 0.8);
        ostPcm[i] = 0.45 * env * Math.sin(2 * Math.PI * freq * t);
      }
    };
    writePhrase(0.4, 3.6, 220);
    writePhrase(5.0, 8.6, 293.66);
    writePhrase(10.0, 13.4, 329.63);

    const ostWavPath = path.join(tmpRoot, 'rdr2_unshaken_ost.wav');
    await writePcm16Wav(ostWavPath, ostPcm, sr, 1);
    const ostBuf = await fs.readFile(ostWavPath);

    const ing = await store.ingestUploadedFiles(
      'rdr2',
      [{ originalname: 'rdr2_unshaken_ost.wav', buffer: ostBuf, mimetype: 'audio/wav' }],
      {
        originType: 'original_soundtrack',
        sourceClass: 'C',
        licenseInfo: 'RDR2 OST Archive / personalUseOnly',
        categoryHint: 'start',
        eventHint: 'start',
      }
    );
    assert.equal(ing.ingested.length, 1);
    const ostCandId = ing.ingested[0].id;
    assert.equal(ing.ingested[0].sourceClass, 'C');
    assert.equal(ing.ingested[0].catalogSection, 'game_own');

    // Silence-split suggestions
    const sugRes = await store.getCandidateSilenceSuggestions('rdr2', ostCandId, 'start');
    assert.ok(sugRes.suggestions.length >= 2, `Expected >=2 silence suggestions, got ${sugRes.suggestions.length}`);
    const firstSug = sugRes.suggestions[0];
    assert.ok(firstSug.durationSec >= 0.4 && firstSug.durationSec <= 12);

    // Direct DSP silence detector sanity
    const decoded = await decodeToFloat32Pcm(ostWavPath, sr, 1);
    const dspSug = detectSilenceSliceSuggestions(
      decoded,
      sr,
      1,
      ing.ingested[0].dsp,
      'theme_switch'
    );
    assert.ok(dspSug.length >= 1);

    // Live slice preview buffer must produce valid WAV header
    const previewWav = await store.renderCandidateSlicePreview(
      'rdr2',
      ostCandId,
      firstSug.startSec,
      firstSug.endSec,
      10,
      80
    );
    assert.equal(previewWav.subarray(0, 4).toString('ascii'), 'RIFF');

    // One-click assignment to 'theme_switch'
    const assigned = await store.assignCandidateSliceToEvent('rdr2', ostCandId, {
      eventId: 'theme_switch',
      startSec: firstSug.startSec,
      endSec: firstSug.endSec,
      fadeInMs: 10,
      fadeOutMs: 80,
      preserveNaturalDecay: true,
    });

    assert.equal(assigned.asset.eventId, 'theme_switch');
    assert.equal(assigned.asset.personalUseOnly, true);
    assert.equal(assigned.asset.isSoundtrackSlice, true);
    assert.equal(assigned.asset.assetRole, 'soundtrack');
    assert.equal(assigned.asset.sourceClass, 'C');
    assert.equal(assigned.asset.verification.passed, true);

    // Export ZIP and verify CREDITS.txt + manifest.json mark it as [soundtrack] & personalUseOnly=true
    const { buffer: zipBuf, verification } = await store.exportZip('rdr2');
    assert.equal(verification.valid, true);
    const zip = new AdmZip(zipBuf);
    const creditsText = zip.readAsText('CREDITS.txt');
    const manifest = JSON.parse(zip.readAsText('manifest.json')) as {
      entries: Array<{ outputFilename: string; isSoundtrackSlice?: boolean; assetRole?: string; personalUseOnly?: boolean }>;
    };
    assert.ok(creditsText.includes('[soundtrack]'), 'CREDITS.txt must mark Class C slice as [soundtrack]');
    assert.ok(creditsText.includes('personalUseOnly=true'), 'CREDITS.txt must enforce personalUseOnly=true');
    const manifestEntry = manifest.entries.find(
      (e) => e.outputFilename === assigned.asset.outputFilename
    );
    assert.ok(manifestEntry);
    assert.equal(manifestEntry.isSoundtrackSlice, true);
    assert.equal(manifestEntry.assetRole, 'soundtrack');
    assert.equal(manifestEntry.personalUseOnly, true);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('assignCandidateSliceToEvent auto-fills open start/end slots 01→02→03, preserves multi-slice OST tracks, respects explicit slot replacement, and fills gaps', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'multi-slot-assign-test-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();

    const sr = TARGET_SAMPLE_RATE;
    const makeWav = async (filename: string, durSec: number, freq: number) => {
      const total = Math.floor(sr * durSec);
      const pcm = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        const t = i / sr;
        const env = Math.min(1, t / 0.02) * Math.exp(-t * 0.5);
        pcm[i] = 0.4 * env * Math.sin(2 * Math.PI * freq * t);
      }
      const p = path.join(tmpRoot, filename);
      await writePcm16Wav(p, pcm, sr, 1);
      return fs.readFile(p);
    };

    const ostBuf = await makeWav('er_ost_long.wav', 14.0, 220);
    const clickBuf = await makeWav('er_click.wav', 0.15, 740);
    const refBuf = await makeWav('er_ref.wav', 1.2, 330);

    const ostIng = await store.ingestUploadedFiles(
      'eldenring',
      [{ originalname: 'er_ost_long.wav', buffer: ostBuf, mimetype: 'audio/wav' }],
      {
        originType: 'original_soundtrack',
        sourceClass: 'C',
        licenseInfo: 'Elden Ring OST / personalUseOnly',
        categoryHint: 'start',
        eventHint: 'start',
      }
    );
    const clickIng = await store.ingestUploadedFiles(
      'eldenring',
      [{ originalname: 'er_click.wav', buffer: clickBuf, mimetype: 'audio/wav' }],
      {
        originType: 'licensed_alternative',
        sourceClass: 'D',
        licenseInfo: 'Creative Commons 0',
        categoryHint: 'auto',
        eventHint: 'ui_click',
      }
    );
    const refIng = await store.ingestUploadedFiles(
      'eldenring',
      [{ originalname: 'er_ref.wav', buffer: refBuf, mimetype: 'audio/wav' }],
      {
        originType: 'original_game',
        sourceClass: 'B',
        licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE',
        categoryHint: 'start',
        isReference: true,
      }
    );

    const ostId = ostIng.ingested[0].id;
    const clickId = clickIng.ingested[0].id;
    assert.ok(refIng.ingested[0].isReference);

    // 1. Auto-assign 1st slice to start -> MUST go to slot 01
    const s1 = await store.assignCandidateSliceToEvent('eldenring', ostId, {
      eventId: 'start',
      startSec: 0.2,
      endSec: 3.4,
      fadeInMs: 10,
      fadeOutMs: 60,
      preserveNaturalDecay: true,
    });
    assert.equal(s1.asset.slotIndex, 1);
    assert.equal(s1.asset.outputFilename, 'eldenring_start_01.wav');

    // 2. Explicit assign to slot 03 (leaving slot 02 empty!) -> MUST go to slot 03 without shifting
    const s3 = await store.assignCandidateSliceToEvent('eldenring', ostId, {
      eventId: 'start',
      variantIndex: 3,
      startSec: 5.0,
      endSec: 8.2,
      fadeInMs: 10,
      fadeOutMs: 60,
      preserveNaturalDecay: true,
    });
    assert.equal(s3.asset.slotIndex, 3);
    assert.equal(s3.asset.outputFilename, 'eldenring_start_03.wav');

    // 3. Auto-assign next slice to start -> MUST detect gap and fill slot 02, preserving 01 & 03!
    const s2 = await store.assignCandidateSliceToEvent('eldenring', ostId, {
      eventId: 'start',
      startSec: 9.4,
      endSec: 12.6,
      fadeInMs: 10,
      fadeOutMs: 60,
      preserveNaturalDecay: true,
    });
    assert.equal(s2.asset.slotIndex, 2);
    assert.equal(s2.asset.outputFilename, 'eldenring_start_02.wav');

    // 4. Also assign a slice from the SAME OST to end_01
    const e1 = await store.assignCandidateSliceToEvent('eldenring', ostId, {
      eventId: 'end',
      startSec: 1.0,
      endSec: 4.5,
      fadeInMs: 10,
      fadeOutMs: 80,
      preserveNaturalDecay: true,
    });
    assert.equal(e1.asset.slotIndex, 1);
    assert.equal(e1.asset.outputFilename, 'eldenring_end_01.wav');

    const startFinalsBefore = store
      .getState()
      .themes.eldenring.finals.filter((f) => f.eventId === 'start')
      .sort((a, b) => a.slotIndex - b.slotIndex);
    assert.deepEqual(
      startFinalsBefore.map((f) => f.outputFilename),
      ['eldenring_start_01.wav', 'eldenring_start_02.wav', 'eldenring_start_03.wav']
    );
    assert.ok(Math.abs(startFinalsBefore[0].trimStartSec - 0.2) < 0.15);
    assert.ok(Math.abs(startFinalsBefore[1].trimStartSec - 9.4) < 0.15);
    assert.ok(Math.abs(startFinalsBefore[2].trimStartSec - 5.0) < 0.15);

    // 5. Explicit replacement on variantIndex 2 replaces ONLY start_02, keeping 01 and 03 intact
    const s2Replaced = await store.assignCandidateSliceToEvent('eldenring', ostId, {
      eventId: 'start',
      variantIndex: 2,
      startSec: 7.5,
      endSec: 10.2,
      fadeInMs: 12,
      fadeOutMs: 70,
      preserveNaturalDecay: true,
    });
    assert.equal(s2Replaced.asset.slotIndex, 2);
    const startAfterReplace = store
      .getState()
      .themes.eldenring.finals.filter((f) => f.eventId === 'start')
      .sort((a, b) => a.slotIndex - b.slotIndex);
    assert.equal(startAfterReplace.length, 3);
    assert.ok(Math.abs(startAfterReplace[0].trimStartSec - 0.2) < 0.15);
    assert.ok(Math.abs(startAfterReplace[1].trimStartSec - 7.5) < 0.15);
    assert.ok(Math.abs(startAfterReplace[2].trimStartSec - 5.0) < 0.15);

    // 6. Unrelated Pass-1 JSON import on ui_click MUST preserve all 3 OST start slots + end_01!
    const batches = await store.rebuildPass1Reels('eldenring');
    const pass1BatchId = batches[0].batchId;
    const pass1Import = await store.importPass1AnalysisAndMaster(
      'eldenring',
      JSON.stringify({
        batchId: pass1BatchId,
        themeId: 'eldenring',
        scope: 'PREMIUM',
        selections: [
          {
            batchId: pass1BatchId,
            candidateId: clickId,
            themeId: 'eldenring',
            eventId: 'ui_click',
            sourceClass: 'D',
            referenceIds: ['REF001'],
            referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED',
            overallScore: 88,
            confidence: 0.9,
            sourceStartSec: 0,
            sourceEndSec: 0.08,
            decision: 'ACCEPT',
            aestheticReason: 'Clean micro UI click.',
          },
        ],
      })
    );
    assert.equal(pass1Import.ok, true);
    const finalsAfterPass1 = store.getState().themes.eldenring.finals;
    assert.equal(finalsAfterPass1.filter((f) => f.eventId === 'start').length, 3);
    assert.equal(finalsAfterPass1.filter((f) => f.eventId === 'end').length, 1);
    assert.equal(finalsAfterPass1.filter((f) => f.eventId === 'ui_click').length, 1);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Catalog V5 Politeness & Security: blocks SSRF/unlisted redirect hops, obeys robots.txt & 429 Retry-After, caches queries, and rejects HTTP 200 HTML disguised .wav', async () => {
  // 1. robots.txt parsing & path disallow
  const robots = parseRobotsTxt('User-agent: *\nDisallow: /private/\nCrawl-delay: 1\n');
  assert.equal(isPathAllowedByRobots('/private/sfx.mp3', robots), false);
  assert.equal(isPathAllowedByRobots('/public/sfx.mp3', robots), true);
  assert.equal(robots.crawlDelayMs, 1000);
  assert.equal(parseRetryAfterMs('3'), 3000);

  // 2. Mocked fetch testing manual redirect SSRF hop block, 429 Retry-After, HTML .wav rejection, and cache hit
  let hitCount = 0;
  const oggHeader = Buffer.alloc(64);
  oggHeader.write('OggS', 0, 'ascii');

  const client = new PoliteHttpClient({
    minDelayMsPerHost: 1,
    fetchImpl: (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/robots.txt')) {
        return new Response('User-agent: *\nAllow: /\n', { status: 200 });
      }
      if (url === 'https://archive.org/download/redirect-ssrf-test.mp3') {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://127.0.0.1/internal-secret.wav' },
        });
      }
      if (url === 'https://archive.org/download/redirect-unlisted-test.mp3') {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://evil-unlisted.example.org/payload.mp3' },
        });
      }
      if (url === 'https://archive.org/download/rate-limited.mp3') {
        return new Response('Too many requests', {
          status: 429,
          headers: { 'Retry-After': '0' },
        });
      }
      if (url === 'https://bigsoundbank.com/UPLOAD/wav/0164.wav') {
        return new Response('<!DOCTYPE html><html><body>Wait 3 seconds...</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'audio/wav' },
        });
      }
      if (url === 'https://static.zhincore.eu/cp/sfx/123.ogg') {
        hitCount++;
        return new Response(oggHeader, {
          status: 206,
          headers: { 'Content-Type': 'audio/ogg', 'Content-Range': 'bytes 0-63/4096' },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch,
  });

  // SSRF 127.0.0.1 redirect hop MUST fail
  const ssrfHop = await client.request('https://archive.org/download/redirect-ssrf-test.mp3');
  assert.equal(ssrfHop.ok, false);
  assert.ok(ssrfHop.finalUrl.includes('127.0.0.1'));

  // Unlisted external domain redirect hop MUST fail
  const unlistedHop = await client.request('https://archive.org/download/redirect-unlisted-test.mp3');
  assert.equal(unlistedHop.ok, false);
  assert.ok(unlistedHop.finalUrl.includes('evil-unlisted.example.org'));

  // 429 Retry-After capture
  const rateRes = await client.request('https://archive.org/download/rate-limited.mp3');
  assert.equal(rateRes.ok, false);
  assert.equal(rateRes.status, 429);
  assert.equal(rateRes.retryAfterMs, 0);

  // HTTP 200 HTML disguised .wav MUST fail magic-byte gate
  const htmlWavProbe = await client.probeRemoteAudioHeader('https://bigsoundbank.com/UPLOAD/wav/0164.wav');
  assert.equal(htmlWavProbe.valid, false);
  assert.equal(htmlWavProbe.detectedFormat, 'html');

  // Query cache hits second time without invoking fetchImpl
  const firstProbe = await client.probeRemoteAudioHeader('https://static.zhincore.eu/cp/sfx/123.ogg');
  const secondProbe = await client.probeRemoteAudioHeader('https://static.zhincore.eu/cp/sfx/123.ogg');
  assert.equal(firstProbe.valid, true);
  assert.equal(firstProbe.totalBytes, 4096);
  assert.equal(secondProbe.valid, true);
  assert.equal(hitCount, 1);
});

test('Catalog V5 Storage Policy: AudioCacheManager evicts LRU cache beyond maxBytes, preserves user uploads, and backups exclude remote cache', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'v5-cache-backup-test-'));
  try {
    // 1. Bounded LRU eviction test
    const cacheMgr = new AudioCacheManager(tmpRoot, { maxBytes: 512 * 1024 });
    const oldBuf = Buffer.alloc(320 * 1024, 0x41);
    const newBuf = Buffer.alloc(320 * 1024, 0x42);

    const recOld = await cacheMgr.putEntry({
      gameCode: 'cyberpunk',
      candidateId: 'CP001',
      ext: '.ogg',
      scope: 'full',
      buffer: oldBuf,
    });
    await new Promise((r) => setTimeout(r, 15));
    const recNew = await cacheMgr.putEntry({
      gameCode: 'cyberpunk',
      candidateId: 'CP002',
      ext: '.ogg',
      scope: 'full',
      buffer: newBuf,
    });

    const stats = await cacheMgr.getStats();
    assert.ok(stats.usedBytes <= 512 * 1024, `Expected LRU cache <= 512KB, got ${stats.usedBytes}`);
    assert.ok(stats.evictedCount >= 1);
    const oldExists = await fs.access(cacheMgr.getCacheFilePath(recOld.relativePath)).then(() => true).catch(() => false);
    const newExists = await fs.access(cacheMgr.getCacheFilePath(recNew.relativePath)).then(() => true).catch(() => false);
    assert.equal(oldExists, false, 'Oldest LRU entry must be evicted');
    assert.equal(newExists, true, 'Most recent entry must remain cached');

    // 2. Backup exclusion of remote metadata candidates vs inclusion of user uploads
    const store = new PipelineStore(tmpRoot);
    await store.init();
    const userWavPath = path.join(tmpRoot, 'my_custom_click.wav');
    await createSynthWav(userWavPath, 0.25, 48000, 1, 620, 0.01, 0.2, 0.0, 0.5);
    const userBuf = await fs.readFile(userWavPath);
    const ing = await store.ingestUploadedFiles(
      'cyberpunk',
      [{ originalname: 'my_custom_click.wav', buffer: userBuf, mimetype: 'audio/wav' }],
      {
        originType: 'user_upload',
        sourceClass: 'D',
        licenseInfo: 'User own upload',
        categoryHint: 'auto',
        eventHint: 'ui_click',
      }
    );
    assert.equal(ing.ingested.length, 1);
    assert.equal(ing.ingested[0].isUserUploaded, true);

    // Inject remote metadata-only candidate AND a cached partial audio file
    const cpState = store.getState().themes.cyberpunk;
    cpState.candidates.push({
      id: 'CP099',
      gameCode: 'cyberpunk',
      targetCategoryHint: 'start',
      targetEventHint: 'start',
      matchedEventIds: ['start'],
      originType: 'original_game',
      sourceClass: 'A',
      isReference: false,
      personalUseOnly: true,
      isMetadataOnly: true,
      isUserUploaded: false,
      cacheStatus: 'cached_full',
      sourceReliabilityBadge: 'verified_original',
      catalogSection: 'game_own',
      sourceName: 'Cyberpunk SoundDB',
      sourceTitle: 'ui_jingle_new_area',
      sourceAuthor: 'CDPR',
      sourceUrl: 'https://sounddb.zhincore.eu/sounds/99',
      audioDownloadUrl: 'https://static.zhincore.eu/cp/sfx/99.ogg',
      licenseInfo: 'PROPRIETARY_GAME_AUDIO',
      licenseVerified: false,
      originalFilename: '99.ogg',
      storedFilename: 'CP099_ui_jingle_new_area.ogg',
      mimeType: 'audio/ogg',
      fileSizeBytes: 12000,
      dsp: {
        durationSec: 2.0,
        sampleRateHz: 48000,
        channels: 1,
        dcOffset: 0,
        peakLinear: 0.5,
        peakDbfs: -6,
        rmsDbfs: -18,
        perceptualLufsApprox: -18,
        silenceRatio: 0,
        activeStartSec: 0,
        activeEndSec: 2.0,
        transientTimestampsSec: [],
        waveformPeaks: [],
        hasNaN: false,
        isSilent: false,
      },
      segments: [],
      status: 'collected',
      createdAt: new Date().toISOString(),
    });

    const est = await store.getBackupSizeEstimate();
    assert.equal(est.userUploadCount, 1);
    assert.ok(est.excludedCandidateCacheBytes > 0);
    assert.ok(est.metadataOnlyCandidateCount >= 1);
    assert.ok(est.totalEstimatedZipBytes > 0);

    const backupZipBuf = await store.exportWorkspaceBackupZip();
    const backupZip = new AdmZip(backupZipBuf);
    const entryNames = backupZip.getEntries().map((e) => e.entryName);
    assert.ok(
      entryNames.some((n) => n === `candidates/cyberpunk/${ing.ingested[0].storedFilename}`),
      'User upload file MUST be in backup ZIP'
    );
    assert.equal(
      entryNames.some((n) => n.includes('CP099') && n.startsWith('candidates/')),
      false,
      'Remote metadata-only / cached candidates MUST NOT be bundled in backup ZIP'
    );

    // Restoring backup preserves metadata-only CP099 via workspace_state.json!
    const tmpRestore = await fs.mkdtemp(path.join(os.tmpdir(), 'v5-restore-meta-'));
    try {
      const store2 = new PipelineStore(tmpRestore);
      await store2.init();
      await store2.restoreWorkspaceBackupZip(backupZipBuf);
      const restoredCands = store2.getState().themes.cyberpunk.candidates;
      assert.ok(restoredCands.some((c) => c.id === ing.ingested[0].id));
      assert.ok(restoredCands.some((c) => c.id === 'CP099' && c.audioDownloadUrl === 'https://static.zhincore.eu/cp/sfx/99.ogg'));
    } finally {
      await fs.rm(tmpRestore, { recursive: true, force: true });
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Catalog V5 Matrix & Auto-Suggest: computes 44x6 coverage statuses and auto-suggests ONLY game_own (A/B/C) while leaving soundboard/stock manual', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'v5-matrix-autosuggest-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();
    const rdr2Ws = store.getState().themes.rdr2;

    // Add 6 game_own ui_click? No — add 1 game_own for 'start' and ONLY soundboard/stock for 'ui_click'
    const baseDsp = {
      durationSec: 2.2,
      sampleRateHz: 48000,
      channels: 2,
      dcOffset: 0,
      peakLinear: 0.5,
      peakDbfs: -6,
      rmsDbfs: -18,
      perceptualLufsApprox: -18,
      silenceRatio: 0,
      activeStartSec: 0,
      activeEndSec: 2.2,
      transientTimestampsSec: [],
      waveformPeaks: [],
      hasNaN: false,
      isSilent: false,
    };

    rdr2Ws.candidates.push(
      {
        id: 'RD001',
        gameCode: 'rdr2',
        targetCategoryHint: 'start',
        targetEventHint: 'start',
        matchedEventIds: ['start'],
        originType: 'original_soundtrack',
        sourceClass: 'C',
        catalogSection: 'game_own',
        isReference: false,
        personalUseOnly: true,
        isMetadataOnly: true,
        sourceName: 'Archive.org OST',
        sourceTitle: 'Outlaws From The West',
        sourceAuthor: 'Rockstar',
        sourceAlbum: 'The Music of Red Dead Redemption 2 (Original Score)',
        sourcePublisher: 'Lakeshore Records',
        sourceUrl: 'https://archive.org/details/rdr2-ost',
        audioDownloadUrl: 'https://archive.org/download/rdr2-ost/outlaws.mp3',
        licenseInfo: 'Soundtrack',
        licenseVerified: false,
        originalFilename: 'outlaws.mp3',
        storedFilename: 'RD001_outlaws.mp3',
        mimeType: 'audio/mpeg',
        fileSizeBytes: 500000,
        dsp: { ...baseDsp, durationSec: 120 },
        segments: [],
        status: 'collected',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'RD002',
        gameCode: 'rdr2',
        targetCategoryHint: 'auto',
        targetEventHint: 'ui_click',
        matchedEventIds: ['ui_click'],
        originType: 'uncertain_rights',
        sourceClass: 'F',
        catalogSection: 'community_soundboard',
        sourceReliabilityBadge: 'soundboard_unverified',
        isReference: false,
        personalUseOnly: true,
        isMetadataOnly: true,
        sourceName: 'MyInstants Soundboard',
        sourceTitle: 'RDR2 Click Soundboard',
        sourceAuthor: 'Community',
        sourceUrl: 'https://www.myinstants.com/en/search/?name=rdr2',
        audioDownloadUrl: 'https://www.myinstants.com/media/sounds/honor.mp3',
        licenseInfo: 'Soundboard',
        licenseVerified: false,
        originalFilename: 'honor.mp3',
        storedFilename: 'RD002_honor.mp3',
        mimeType: 'audio/mpeg',
        fileSizeBytes: 12000,
        dsp: { ...baseDsp, durationSec: 0.2 },
        segments: [],
        status: 'collected',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'RD003',
        gameCode: 'rdr2',
        targetCategoryHint: 'auto',
        targetEventHint: 'ui_click',
        matchedEventIds: ['ui_click'],
        originType: 'licensed_alternative',
        sourceClass: 'D',
        catalogSection: 'similar_stock',
        sourceReliabilityBadge: 'licensed_stock',
        isReference: false,
        personalUseOnly: false,
        isMetadataOnly: true,
        sourceName: 'Mixkit SFX',
        sourceTitle: 'Paper click',
        sourceAuthor: 'Mixkit',
        sourceUrl: 'https://mixkit.co/free-sound-effects/paper/',
        audioDownloadUrl: 'https://assets.mixkit.co/active_storage/sfx/1103/1103-preview.mp3',
        licenseInfo: 'Mixkit Free',
        licenseVerified: true,
        originalFilename: '1103.mp3',
        storedFilename: 'RD003_1103.mp3',
        mimeType: 'audio/mpeg',
        fileSizeBytes: 9000,
        dsp: { ...baseDsp, durationSec: 0.18 },
        segments: [],
        status: 'collected',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'RD004',
        gameCode: 'rdr2',
        targetCategoryHint: 'start',
        targetEventHint: 'start',
        matchedEventIds: ['start'],
        originType: 'original_game',
        sourceClass: 'A',
        catalogSection: 'game_own',
        sourceReliabilityBadge: 'verified_original',
        isReference: false,
        personalUseOnly: true,
        isMetadataOnly: true,
        sourceName: 'RDR2 UI Gamerip',
        sourceTitle: 'Honor_Start_Chime',
        sourceAuthor: 'Rockstar',
        sourceUrl: 'https://archive.org/details/rdr2-ui',
        audioDownloadUrl: 'https://archive.org/download/rdr2-ui/honor_start.mp3',
        licenseInfo: 'PROPRIETARY_GAME_AUDIO',
        licenseVerified: false,
        originalFilename: 'honor_start.mp3',
        storedFilename: 'RD004_honor_start.mp3',
        mimeType: 'audio/mpeg',
        fileSizeBytes: 32000,
        dsp: { ...baseDsp, durationSec: 2.2 },
        segments: [],
        status: 'collected',
        createdAt: new Date().toISOString(),
      }
    );

    const matrix = buildCoverageMatrix(store.getState().themes);
    assert.equal(matrix.rows.length, 44);
    assert.equal(matrix.themes.length, 6);

    const startRow = matrix.rows.find((r) => r.eventId === 'start')!;
    assert.equal(startRow.cells.rdr2.status, 'YETERSİZ');
    assert.equal(startRow.cells.rdr2.candidateCount, 2);
    assert.equal(startRow.cells.rdr2.needsSliceCount, 1);
    assert.equal(startRow.cells.rdr2.bestDurationSec, 2.2);
    assert.equal(startRow.cells.rdr2.targetThreshold, 8);
    assert.equal(startRow.cells.rdr2.sourceBreakdown.gameOwn, 2);

    const gtaErrorRow = matrix.rows.find((r) => r.eventId === 'error')!;
    assert.equal(gtaErrorRow.cells.gta6.status, 'BULUNAMADI');
    assert.ok(gtaErrorRow.cells.gta6.reasonTr?.includes('GTA VI'));

    // Auto-Suggest Rule 2 + Aşama 1b Rule 5 check:
    // Short game_own RD004 goes to picks; 120s OST RD001 goes to needsSliceSuggestions (NOT picks);
    // Soundboard (RD002) and Stock (RD003) stay excluded from auto-suggest picks.
    const plan = computeRecommendedSelectionsForTheme(rdr2Ws, 'PREMIUM');
    assert.ok(plan.picks.some((p) => p.eventId === 'start' && p.candidateId === 'RD004'));
    assert.equal(
      plan.picks.some((p) => p.candidateId === 'RD001'),
      false,
      '>15s OST RD001 MUST NOT be auto-picked into slots without slicing'
    );
    assert.ok(
      plan.needsSliceSuggestions.some(
        (s) => s.candidateId === 'RD001' && s.status === 'parça seçimi gerekli'
      ),
      '>15s OST RD001 MUST appear in needsSliceSuggestions'
    );
    assert.equal(
      plan.picks.some((p) => p.candidateId === 'RD002' || p.candidateId === 'RD003'),
      false,
      'Soundboard (RD002) and Stock (RD003) MUST NEVER be auto-suggested'
    );
    assert.ok(plan.emptyNoGameOwnEvents.includes('ui_click'));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Catalog V5 Aşama 1b Matrix: separates source-based YETERLİ labels, fills ALİAS İLE DOLU, ignores >15s OST on micro/functional events', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'v5-matrix-1b-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();
    const witcher3Ws = store.getState().themes.witcher3;
    const baseDsp = {
      durationSec: 0.25,
      sampleRateHz: 48000,
      channels: 1,
      dcOffset: 0,
      peakLinear: 0.5,
      peakDbfs: -6,
      rmsDbfs: -18,
      perceptualLufsApprox: -18,
      silenceRatio: 0,
      activeStartSec: 0,
      activeEndSec: 0.25,
      transientTimestampsSec: [],
      waveformPeaks: [],
      hasNaN: false,
      isSilent: false,
    };

    // 1. Add 8 short game_own candidates for 'start' -> YETERLİ (oyun sesi)
    for (let i = 1; i <= 8; i++) {
      witcher3Ws.candidates.push({
        id: `PP${String(i).padStart(3, '0')}`,
        gameCode: 'witcher3',
        targetCategoryHint: 'start',
        targetEventHint: 'start',
        matchedEventIds: ['start'],
        originType: 'original_game',
        sourceClass: 'A',
        catalogSection: 'game_own',
        isReference: false,
        personalUseOnly: true,
        sourceName: 'Game Rip',
        sourceTitle: `Paper Start ${i}`,
        sourceAuthor: 'Tester',
        sourceUrl: `local://start_${i}`,
        licenseInfo: 'Proprietary',
        licenseVerified: false,
        originalFilename: `s${i}.wav`,
        storedFilename: `PP_s${i}.wav`,
        mimeType: 'audio/wav',
        fileSizeBytes: 10000,
        dsp: { ...baseDsp, durationSec: 2.0 },
        segments: [],
        status: 'collected',
        createdAt: new Date().toISOString(),
      });
    }

    // 2. Add 5 stock candidates for 'ui_open' -> YETERLİ (yalnızca stok/soundboard), AND 'ui_dropdown' (alias -> ui_open) MUST be ALİAS İLE DOLU!
    for (let i = 9; i <= 13; i++) {
      witcher3Ws.candidates.push({
        id: `PP${String(i).padStart(3, '0')}`,
        gameCode: 'witcher3',
        targetCategoryHint: 'auto',
        targetEventHint: 'ui_open',
        matchedEventIds: ['ui_open'],
        originType: 'licensed_alternative',
        sourceClass: 'D',
        catalogSection: 'similar_stock',
        isReference: false,
        personalUseOnly: false,
        sourceName: 'Kenney CC0',
        sourceTitle: `Kenney Open ${i}`,
        sourceAuthor: 'Kenney',
        sourceUrl: `local://open_${i}`,
        licenseInfo: 'CC0',
        licenseVerified: true,
        originalFilename: `o${i}.ogg`,
        storedFilename: `PP_o${i}.ogg`,
        mimeType: 'audio/ogg',
        fileSizeBytes: 5000,
        dsp: { ...baseDsp, durationSec: 0.35 },
        segments: [],
        status: 'collected',
        createdAt: new Date().toISOString(),
      });
    }

    // 3. Add a 240s OST tagged with 'ui_click', 'pause', AND 'end':
    // MUST NOT count on ui_click or pause; MUST count ONLY on 'end' with needsSliceCount=1 and bestDurationSec=undefined
    witcher3Ws.candidates.push({
      id: 'PP099',
      gameCode: 'witcher3',
      targetCategoryHint: 'end',
      targetEventHint: 'end',
      matchedEventIds: ['end', 'ui_click', 'pause'],
      originType: 'original_soundtrack',
      sourceClass: 'C',
      catalogSection: 'game_own',
      isReference: false,
      personalUseOnly: true,
      sourceName: 'Archive OST',
      sourceTitle: 'Long 4-min Track',
      sourceAuthor: 'Composer',
      sourceUrl: 'local://long_ost',
      licenseInfo: 'Soundtrack',
      licenseVerified: false,
      originalFilename: 'long.mp3',
      storedFilename: 'PP099_long.mp3',
      mimeType: 'audio/mpeg',
      fileSizeBytes: 4000000,
      dsp: { ...baseDsp, durationSec: 240 },
      segments: [],
      status: 'collected',
      createdAt: new Date().toISOString(),
    });

    const matrix = buildCoverageMatrix(store.getState().themes);
    const startCell = matrix.rows.find((r) => r.eventId === 'start')!.cells.witcher3;
    assert.equal(startCell.status, 'YETERLİ (oyun sesi)');
    assert.equal(startCell.bestDurationSec, 2.0);

    const openCell = matrix.rows.find((r) => r.eventId === 'ui_open')!.cells.witcher3;
    assert.equal(openCell.status, 'YETERLİ (yalnızca stok/soundboard)');
    assert.equal(openCell.candidateCount, 5);

    const dropdownCell = matrix.rows.find((r) => r.eventId === 'ui_dropdown')!.cells.witcher3;
    assert.equal(dropdownCell.status, 'ALİAS İLE DOLU');
    assert.equal(dropdownCell.aliasTargetEventId, 'ui_open');
    assert.equal(dropdownCell.aliasStatusLabelTr, 'ALİAS İLE DOLU (→ui_open)');

    const clickCell = matrix.rows.find((r) => r.eventId === 'ui_click')!.cells.witcher3;
    assert.equal(clickCell.candidateCount, 0, '>15s OST MUST NOT count toward ui_click');
    assert.equal(clickCell.status, 'BULUNAMADI');

    const pauseCell = matrix.rows.find((r) => r.eventId === 'pause')!.cells.witcher3;
    assert.equal(pauseCell.candidateCount, 0, '>15s OST MUST NOT count toward pause');

    const endCell = matrix.rows.find((r) => r.eventId === 'end')!.cells.witcher3;
    assert.equal(endCell.candidateCount, 1);
    assert.equal(endCell.needsSliceCount, 1);
    assert.equal(endCell.bestDurationSec, undefined, 'bestDurationSec MUST ignore un-sliced >15s OST');

    const pSum = matrix.summaries.witcher3;
    assert.equal(pSum.sufficientGameCount, 1);
    assert.equal(pSum.sufficientStockOnlyCount, 1);
    assert.ok(pSum.aliasCoveredCount >= 1);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Catalog V5 Aşama 1b Security: safeExtractAudioZipPackage blocks zip-slip, nested archives, and fake magic bytes', () => {
  const validOgg = Buffer.alloc(96);
  validOgg.write('OggS', 0, 'ascii');
  const zip = new AdmZip();
  zip.addFile('Audio/click_001.ogg', validOgg);
  zip.addFile('xx_evil_escape.ogg', validOgg);
  zip.addFile('Audio/nested_payload.zip', Buffer.from('PK\x03\x04fakezip'));
  zip.addFile('Audio/fake_html.ogg', Buffer.from('<html><body>not audio</body></html>'));
  zip.addFile('license.txt', Buffer.from('CC0'));

  // AdmZip strips ../ inside addFile(), so patch both local header & central directory occurrences cleanly
  const rawZipStr = zip.toBuffer().toString('latin1').replace(/xx_evil_escape\.ogg/g, '../evil_escape.ogg');
  const res = safeExtractAudioZipPackage(Buffer.from(rawZipStr, 'latin1'));
  assert.equal(res.entries.length, 1);
  assert.equal(res.entries[0].basename, 'click_001.ogg');
  assert.equal(res.skippedNonAudio, 1);
  assert.ok(res.blockedEntries.some((b) => b.startsWith('zip-slip:')));
  assert.ok(res.blockedEntries.some((b) => b.startsWith('nested-or-exec:')));
  assert.ok(res.blockedEntries.some((b) => b.startsWith('bad-magic:')));
});

test('Catalog V5 Aşama 1b Narrow robots.txt Policy & Adapter sourceTotals', async () => {
  // 1. Wikimedia Allow override precedence over Disallow: /w/
  const wmRobots = parseRobotsTxt('User-agent: *\nAllow: /w/api.php?action=mobileview&\nDisallow: /w/\n');
  assert.equal(isPathAllowedByRobots('/w/api.php?action=query', wmRobots), false);
  assert.equal(isPathAllowedByRobots('/w/api.php?action=mobileview&page=Foo', wmRobots), true);

  const oggBuf = Buffer.alloc(64);
  oggBuf.write('OggS', 0, 'ascii');
  const mp3Buf = Buffer.alloc(64);
  mp3Buf.write('ID3', 0, 'ascii');

  const client = new PoliteHttpClient({
    minDelayMsPerHost: 1,
    fetchImpl: (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://freesound.org/robots.txt') {
        return new Response('User-agent: *\nDisallow: /search/\n', { status: 200 });
      }
      if (url === 'https://bigsoundbank.com/robots.txt' || url === 'https://lasonotheque.org/robots.txt') {
        return new Response('User-agent: *\nDisallow: /UPLOAD/\n', { status: 200 });
      }
      if (url === 'https://commons.wikimedia.org/robots.txt') {
        return new Response('User-agent: *\nDisallow: /w/\n', { status: 200 });
      }
      if (url === 'https://upload.wikimedia.org/robots.txt') {
        return new Response('User-agent: *\nDisallow: /wikipedia/commons/archive/\n', { status: 200 });
      }
      if (url.startsWith('https://commons.wikimedia.org/w/api.php')) {
        return new Response(
          JSON.stringify({
            continue: { gsroffset: 10 },
            query: {
              pages: {
                '1': {
                  title: 'File:Desk_bell_ping.ogg',
                  imageinfo: [
                    {
                      url: 'https://upload.wikimedia.org/wikipedia/commons/1/11/Desk_bell_ping.ogg',
                      descriptionurl: 'https://commons.wikimedia.org/wiki/File:Desk_bell_ping.ogg',
                      mime: 'audio/ogg',
                      size: 8000,
                      duration: 1.4,
                      extmetadata: { LicenseShortName: { value: 'CC0' } },
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://upload.wikimedia.org/wikipedia/commons/1/11/Desk_bell_ping.ogg') {
        return new Response(oggBuf, {
          status: 206,
          headers: { 'Content-Type': 'audio/ogg', 'Content-Range': 'bytes 0-63/8000' },
        });
      }
      if (url.startsWith('https://bigsoundbank.com/sound-') || url.startsWith('https://lasonotheque.org/detail-')) {
        return new Response(
          '<html><head><title>Turned Page</title></head><body><p>License: CC0 / public domain</p><a href="/UPLOAD/mp3/0164.mp3">MP3</a></body></html>',
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }
      if (url === 'https://bigsoundbank.com/UPLOAD/mp3/0164.mp3') {
        return new Response(mp3Buf, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch,
  });

  // bulk_scan MUST obey Disallow: /search/ and Disallow: /UPLOAD/ -> HTTP 451
  const fsBulk = await client.request('https://freesound.org/search/?q=click', { requestMode: 'bulk_scan' });
  assert.equal(fsBulk.status, 451);
  assert.equal(fsBulk.robotsDisallowed, true);

  const bsbUploadBulk = await client.request('https://bigsoundbank.com/UPLOAD/mp3/0164.mp3', { requestMode: 'bulk_scan' });
  assert.equal(bsbUploadBulk.status, 451);

  // user_click allows direct audio file URL (/UPLOAD/mp3/0164.mp3) while still blocking /search/ HTML
  const bsbClick = await client.request('https://bigsoundbank.com/UPLOAD/mp3/0164.mp3', { requestMode: 'user_click' });
  assert.equal(bsbClick.ok, true);
  assert.equal(bsbClick.status, 200);
  const fsClick = await client.request('https://freesound.org/search/?q=click', { requestMode: 'user_click' });
  assert.equal(fsClick.status, 451);

  // Run catalog adapters with wikimedia + freesound_html + bigsoundbank using mocked client
  const scanRes = await runCatalogV5Scan('paper', {
    adapters: ['wikimedia', 'freesound_html', 'bigsoundbank'],
    httpClient: client,
    maxPerAdapter: 10,
    page: 1,
  });
  assert.ok(scanRes.candidates.some((c) => c.sourceName === 'Wikimedia Commons' && c.estimatedDurationSec === 1.4));
  assert.ok(scanRes.candidates.some((c) => c.sourceName === 'BigSoundBank (CC0)'));
  assert.ok(scanRes.unreachableSources.some((u) => u.adapterId === 'freesound_html' && u.httpStatus === 451));
  assert.equal(scanRes.sourceTotalsByAdapter.wikimedia?.hasMore, true);
  assert.equal(scanRes.sourceTotalsByAdapter.bigsoundbank?.reportedTotalCount, 3);
});

test('Catalog V5 1c Verification: franchise_other_game stays out of gameOwn & auto-suggest, matrix marks alias dolu & cap tavan: ≥N, preference toggles work', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'v5-1c-series-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();
    const ds2Ws = store.getState().themes.ds2;

    const baseDsp = {
      durationSec: 3.0,
      sampleRateHz: 48000,
      channels: 2,
      dcOffset: 0,
      peakLinear: 0.5,
      peakDbfs: -6,
      rmsDbfs: -18,
      perceptualLufsApprox: -18,
      silenceRatio: 0,
      activeStartSec: 0,
      activeEndSec: 3.0,
      transientTimestampsSec: [],
      waveformPeaks: [],
      hasNaN: false,
      isSilent: false,
    };

    // DS1 candidate mislabeled as C/game_own in stale state -> MUST still classify as franchise_other_game & stay excluded from auto-suggest!
    ds2Ws.candidates.push(
      {
        id: 'DS008',
        gameCode: 'ds2',
        targetCategoryHint: 'start',
        targetEventHint: 'start',
        matchedEventIds: ['start'],
        originType: 'original_soundtrack',
        sourceClass: 'C',
        catalogSection: 'game_own',
        isReference: false,
        personalUseOnly: true,
        isMetadataOnly: true,
        sourceName: 'Archive.org (OST / Gamerip)',
        sourceTitle: 'Death Stranding Ringtones/Wallpapers — ds_ringtone_bridge',
        sourceAuthor: 'Kojima Productions',
        sourceUrl: 'https://archive.org/details/Death_Stranding_Ringtones_Wallpapers',
        audioDownloadUrl: 'https://archive.org/download/Death_Stranding_Ringtones_Wallpapers/ds_ringtone.mp3',
        licenseInfo: 'Soundtrack',
        licenseVerified: false,
        originalFilename: 'ds_ringtone.mp3',
        storedFilename: 'DS008_ds_ringtone.mp3',
        mimeType: 'audio/mpeg',
        fileSizeBytes: 50000,
        dsp: { ...baseDsp, durationSec: 3.2 },
        segments: [],
        status: 'collected',
        createdAt: new Date().toISOString(),
      },
      // Genuine DS2 candidate
      {
        id: 'DS001',
        gameCode: 'ds2',
        targetCategoryHint: 'start',
        targetEventHint: 'theme_switch',
        matchedEventIds: ['theme_switch'],
        originType: 'original_soundtrack',
        sourceClass: 'C',
        catalogSection: 'game_own',
        isReference: false,
        personalUseOnly: true,
        isMetadataOnly: true,
        sourceName: 'Archive.org (OST / Gamerip)',
        sourceTitle: 'DHV Magellan Horn & Jingle Sounds — 01_DHVMagellanHorn_Original',
        sourceAuthor: 'Kojima Productions',
        sourceUrl: 'https://archive.org/details/dhv-magellan-horn-jingle-sounds',
        audioDownloadUrl: 'https://archive.org/download/dhv-magellan-horn-jingle-sounds/01.mp3',
        licenseInfo: 'Soundtrack',
        licenseVerified: false,
        originalFilename: '01.mp3',
        storedFilename: 'DS001_magellan.mp3',
        mimeType: 'audio/mpeg',
        fileSizeBytes: 80000,
        dsp: { ...baseDsp, durationSec: 4.1 },
        segments: [],
        status: 'collected',
        createdAt: new Date().toISOString(),
      }
    );

    // Stock candidate for ui_open so ui_dropdown reports explicit "alias dolu"
    ds2Ws.candidates.push({
      id: 'DS090',
      gameCode: 'ds2',
      targetCategoryHint: 'auto',
      targetEventHint: 'ui_open',
      matchedEventIds: ['ui_open'],
      originType: 'licensed_alternative',
      sourceClass: 'D',
      catalogSection: 'similar_stock',
      isReference: false,
      personalUseOnly: false,
      sourceName: 'Mixkit SFX',
      sourceTitle: 'Minimal panel open',
      sourceAuthor: 'Mixkit',
      sourceUrl: 'https://mixkit.co/free-sound-effects/interface/',
      licenseInfo: 'CC0',
      licenseVerified: true,
      originalFilename: 'open.mp3',
      storedFilename: 'DS090_open.mp3',
      mimeType: 'audio/mpeg',
      fileSizeBytes: 12000,
      dsp: { ...baseDsp, durationSec: 0.4 },
      segments: [],
      status: 'collected',
      createdAt: new Date().toISOString(),
    });

    ds2Ws.catalogScan = {
      scanId: 'scan1',
      gameCode: 'ds2',
      status: 'completed',
      completedSteps: 1,
      totalSteps: 1,
      page: 1,
      addedCount: 35,
      skippedCachedCount: 0,
      linkOnlyCount: 0,
      errorCount: 0,
      httpErrorSummary: {},
      httpErrors: [],
      sourceTotalsByAdapter: {
        archive_org: {
          adapterId: 'archive_org',
          label: 'Archive.org (OST & Gamerip)',
          fetchedCount: 35,
          reportedTotalCount: 23,
          page: 1,
          hasMore: true,
          capLimit: 35,
          isCapped: true,
          capLabel: 'tavan: ≥35',
        },
      },
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      cursor: {
        gameCode: 'ds2',
        adapters: ['archive_org'],
        nextAdapterIndex: 1,
        completedAdapters: ['archive_org'],
        page: 1,
      },
    };

    const matrix = buildCoverageMatrix(store.getState().themes);
    assert.equal(matrix.summaries.ds2.gameOwnTotal, 1);
    assert.equal(matrix.summaries.ds2.otherGameCount, 1);
    assert.equal(matrix.summaries.ds2.sourceTotals.otherGame, 1);
    assert.equal(matrix.summaries.ds2.sourceTotalsByAdapter?.archive_org?.capLabel, 'tavan: ≥35');

    const startCell = matrix.rows.find((r) => r.eventId === 'start')!.cells.ds2;
    assert.equal(startCell.sourceBreakdown.gameOwn, 0);
    assert.equal(startCell.sourceBreakdown.otherGame, 1);

    const dropdownCell = matrix.rows.find((r) => r.eventId === 'ui_dropdown')!.cells.ds2;
    assert.equal(dropdownCell.isAliasCovered, true);
    assert.equal(dropdownCell.aliasBadgeText, 'alias dolu');

    const plan = computeRecommendedSelectionsForTheme(ds2Ws, 'COMPLETE');
    assert.equal(
      plan.picks.some((p) => p.candidateId === 'DS008'),
      false,
      'DS1 candidate DS008 MUST NEVER be auto-suggested for DS2'
    );
    assert.ok(
      plan.picks.some((p) => p.candidateId === 'DS001' && p.eventId === 'theme_switch'),
      'Genuine DS2 Magellan DS001 should be auto-suggested'
    );

    // Preference toggles (favorite / reject) never delete or hide candidate
    await store.setCandidatePreference('ds2', 'DS008', { isFavorite: true });
    assert.equal(ds2Ws.candidates.find((c) => c.id === 'DS008')?.isFavorite, true);
    await store.setCandidatePreference('ds2', 'DS008', { isRejected: true });
    assert.equal(ds2Ws.candidates.find((c) => c.id === 'DS008')?.isRejected, true);
    assert.equal(ds2Ws.candidates.find((c) => c.id === 'DS008')?.isFavorite, false);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Aşama 3: filename/path guessing, ±3 dB class gain offsets remastering, and portable choice re-application', async () => {
  // 1. Folder/ZIP path & UI naming convention guessing
  assert.equal(guessEventFromFilename('UI/Menu/menu_open.wav', 'cyberpunk'), 'ui_open');
  assert.equal(guessEventFromFilename('Audio/Nav/nav_up_01.ogg', 'rdr2'), 'ui_hover');
  assert.equal(guessEventFromFilename('Buttons/accept_confirm.wav', 'witcher3'), 'ui_select');
  assert.equal(guessEventFromFilename('HUD/tabChange.wav', 'ds2'), 'ui_tab');
  assert.equal(guessEventFromFilename('System/toggleOn.flac', 'paper'), 'ui_toggle_on');
  assert.equal(guessEventFromFilename('Session/quest_complete_v2.wav', 'eldenring'), 'end');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sc-asama3-offsets-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();

    // Synthesize a local click WAV and upload it with relativePath
    const clickPath = path.join(tmpRoot, 'raw_click.wav');
    await createSynthWav(clickPath, 0.25, 48000, 1, 980, 0.01, 0.16, 0, 0.55);
    const clickBuf = await fs.readFile(clickPath);

    const ingestRes = await store.ingestUploadedFiles(
      'cyberpunk',
      [{ originalname: 'menu_open.wav', buffer: clickBuf, mimetype: 'audio/wav' }],
      {
        originType: 'user_upload',
        licenseInfo: 'Local test upload',
        categoryHint: 'auto',
        eventHint: 'auto',
        relativePathsByFile: { 'menu_open.wav': 'UI/Menu/menu_open.wav' },
      }
    );
    assert.equal(ingestRes.ingested.length, 1);
    const cand = ingestRes.ingested[0];
    assert.equal(cand.targetEventHint, 'ui_open');
    assert.ok(cand.sourceUrl, 'Uploaded candidate should carry a portable sourceUrl');

    // Assign to ui_open (interaction class, base relativeGainDb = -11 dB)
    const firstAssign = await store.assignCandidateSliceToEvent('cyberpunk', cand.id, {
      eventId: 'ui_open',
      variantIndex: 1,
      startSec: 0,
      endSec: 0.22,
    });
    assert.equal(firstAssign.asset.eventClass, 'interaction');
    assert.equal(firstAssign.asset.relativeGainDb, -11);

    // Apply +2.5 dB offset to interaction class and remaster
    const offsetRes = await store.setClassGainOffsetsAndApply(
      'cyberpunk',
      { interaction: 2.5, micro: -1.5 },
      true
    );
    assert.equal(offsetRes.remasteredCount, 1);
    assert.equal(offsetRes.classGainOffsetsDb.interaction, 2.5);
    assert.equal(offsetRes.classGainOffsetsDb.micro, -1.5);

    const updatedFinal = store.getState().themes.cyberpunk.finals[0];
    assert.equal(updatedFinal.relativeGainDb, -8.5);
    assert.ok(updatedFinal.verification.peakDbfs <= -3.0, 'Peak ceiling <= -3 dBFS must remain enforced');

    // Mark favorite and export portable choices JSON
    await store.setCandidatePreference('cyberpunk', cand.id, { isFavorite: true });
    const exported = store.exportPortableChoices('cyberpunk');
    const cpChoices = exported.themes.cyberpunk!;
    assert.equal(cpChoices.classGainOffsetsDb?.interaction, 2.5);
    assert.equal(cpChoices.favoriteUrls.length, 1);
    assert.equal(cpChoices.slotSelections.length, 1);

    // Simulate container reset: fresh PipelineStore with empty finals, re-ingested candidate matching sourceUrl
    const resetRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sc-asama3-reset-'));
    try {
      const storeAfterReset = new PipelineStore(resetRoot);
      await storeAfterReset.init();
      const ws = storeAfterReset.getState().themes.cyberpunk;
      const rehydratedPath = path.join(resetRoot, 'candidates', 'cyberpunk', cand.storedFilename);
      await fs.mkdir(path.dirname(rehydratedPath), { recursive: true });
      await fs.writeFile(rehydratedPath, clickBuf);
      ws.candidates.push({
        ...cand,
        id: 'CP_RESCAN_01',
        isFavorite: false,
        isRejected: false,
      });

      const reapply = await storeAfterReset.reapplyPortableChoices('cyberpunk', cpChoices);
      assert.equal(reapply.matchedFavorites, 1);
      assert.equal(reapply.appliedSlots, 1);
      assert.equal(reapply.skippedSlots.length, 0);
      assert.equal(storeAfterReset.getState().themes.cyberpunk.finals.length, 1);
      assert.equal(storeAfterReset.getState().themes.cyberpunk.candidates[0].isFavorite, true);
      assert.equal(storeAfterReset.getState().themes.cyberpunk.classGainOffsetsDb?.interaction, 2.5);
    } finally {
      await fs.rm(resetRoot, { recursive: true, force: true });
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Aşama 3 Acceptance E2E: Cyberpunk 16+ events selection, Class C OST slice >15s guard, single-theme 3.1.0 ZIP & WAV verification', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sc-asama3-e2e-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();
    const ws = store.getState().themes.cyberpunk;
    const candDir = path.join(tmpRoot, 'candidates', 'cyberpunk');
    await fs.mkdir(candDir, { recursive: true });

    const eventPlans: Array<{
      eventId: SoundEventId;
      durationSec: number;
      activeEnd: number;
      freqHz: number;
      sliceStart?: number;
      sliceEnd?: number;
      isOst?: boolean;
    }> = [
      // micro
      { eventId: 'ui_click', durationSec: 0.25, activeEnd: 0.16, freqHz: 1120 },
      { eventId: 'ui_hover', durationSec: 0.20, activeEnd: 0.13, freqHz: 1380 },
      { eventId: 'ui_tab', durationSec: 0.28, activeEnd: 0.19, freqHz: 940 },
      // interaction
      { eventId: 'ui_open', durationSec: 0.48, activeEnd: 0.36, freqHz: 620 },
      { eventId: 'ui_close', durationSec: 0.45, activeEnd: 0.34, freqHz: 480 },
      { eventId: 'ui_select', durationSec: 0.35, activeEnd: 0.26, freqHz: 880 },
      { eventId: 'ui_toggle_on', durationSec: 0.32, activeEnd: 0.24, freqHz: 1020 },
      { eventId: 'ui_toggle_off', durationSec: 0.32, activeEnd: 0.24, freqHz: 710 },
      { eventId: 'ui_slider', durationSec: 0.22, activeEnd: 0.14, freqHz: 1250 },
      { eventId: 'ui_save', durationSec: 0.65, activeEnd: 0.52, freqHz: 540 },
      // functional
      { eventId: 'pause', durationSec: 0.85, activeEnd: 0.68, freqHz: 410 },
      { eventId: 'resume', durationSec: 0.85, activeEnd: 0.70, freqHz: 580 },
      { eventId: 'break_start', durationSec: 1.40, activeEnd: 1.15, freqHz: 390 },
      { eventId: 'break_end', durationSec: 1.35, activeEnd: 1.10, freqHz: 470 },
      // signature (includes long Class C OST for start + shorter motifs)
      {
        eventId: 'start',
        durationSec: 22.0,
        activeEnd: 19.5,
        freqHz: 260,
        sliceStart: 2.0,
        sliceEnd: 8.5,
        isOst: true,
      },
      { eventId: 'end', durationSec: 3.4, activeEnd: 2.9, freqHz: 330 },
      { eventId: 'theme_switch', durationSec: 3.1, activeEnd: 2.6, freqHz: 310 },
      { eventId: 'app_welcome', durationSec: 2.8, activeEnd: 2.3, freqHz: 440 },
    ];

    let ostCandidateId = '';

    for (let i = 0; i < eventPlans.length; i++) {
      const plan = eventPlans[i];
      const storedFilename = `cp_e2e_${i}_${plan.eventId}.wav`;
      const wavFile = path.join(candDir, storedFilename);
      await createSynthWav(wavFile, plan.durationSec, 48000, 1, plan.freqHz, 0.02, plan.activeEnd, 0, 0.65);
      const buf = await fs.readFile(wavFile);
      const samples = await decodeToFloat32Pcm(wavFile, 48000, 1);
      const dsp = analyzePcmSignal(samples, 48000, 1);
      const sha = computeSha256Hex(buf);
      const candId = `CP_E2E_${String(i + 1).padStart(2, '0')}`;
      if (plan.isOst) ostCandidateId = candId;

      const cand: CandidateAudio = {
        id: candId,
        gameCode: 'cyberpunk',
        targetCategoryHint: plan.eventId === 'end' ? 'end' : 'start',
        targetEventHint: plan.eventId,
        sourceName: plan.isOst ? 'Archive.org OST: Cyberpunk 2077 Official Score' : 'Cyberpunk Game Rip Local',
        sourceTitle: plan.isOst ? 'V (Official OST Long Track)' : `Cyberpunk ${plan.eventId} authentic SFX`,
        sourceAuthor: 'CDPR',
        sourceUrl: `https://archive.org/download/cp2077_e2e/${plan.eventId}_${i}.wav`,
        originType: plan.isOst ? 'original_soundtrack' : 'original_game',
        sourceClass: plan.isOst ? 'C' : 'B',
        catalogSection: 'game_own',
        licenseInfo: plan.isOst ? 'Official Soundtrack · Kişisel kullanım' : 'Game rip · Kişisel kullanım',
        licenseVerified: false,
        personalUseOnly: true,
        sourceFormat: 'WAV 48kHz',
        originalFilename: storedFilename,
        storedFilename,
        mimeType: 'audio/wav',
        fileSizeBytes: buf.length,
        sha256: sha,
        dsp,
        segments: [{ index: 1, offsetSec: 0, durationSec: plan.durationSec }],
        status: 'collected',
        createdAt: new Date().toISOString(),
        isReference: !plan.isOst,
      };
      ws.candidates.push(cand);
    }

    // Verify >15s slice assignment on Class C OST is blocked
    await assert.rejects(
      () =>
        store.assignCandidateSliceToEvent('cyberpunk', ostCandidateId, {
          eventId: 'start',
          variantIndex: 1,
          startSec: 0,
          endSec: 16.5,
        }),
      /izin verilen azami sınırı/i
    );

    // Assign all 18 events validly
    for (let i = 0; i < eventPlans.length; i++) {
      const plan = eventPlans[i];
      const candId = `CP_E2E_${String(i + 1).padStart(2, '0')}`;
      const assigned = await store.assignCandidateSliceToEvent('cyberpunk', candId, {
        eventId: plan.eventId,
        variantIndex: 1,
        startSec: plan.sliceStart ?? 0,
        endSec: plan.sliceEnd ?? Math.min(plan.durationSec, plan.durationSec - 0.01),
        fadeInMs: plan.isOst ? 120 : 12,
        fadeOutMs: plan.isOst ? 450 : 60,
        preserveNaturalDecay: true,
      });
      if (plan.isOst) {
        assert.equal(assigned.asset.personalUseOnly, true);
        assert.equal(assigned.asset.assetRole, 'soundtrack');
        assert.equal(assigned.asset.isSoundtrackSlice, true);
      }
    }

    assert.equal(ws.finals.length, 18);

    // Export single-theme ZIP for Cyberpunk
    const zipResult = await store.exportZip('cyberpunk');
    assert.ok(zipResult.buffer.length > 1000);
    assert.equal(zipResult.manifest.schemaVersion, '3.1.0');
    assert.equal(zipResult.manifest.entries.length, 18);

    const zip = new AdmZip(zipResult.buffer);
    const manifestEntry = zip.getEntry('manifest.json');
    const creditsEntry = zip.getEntry('CREDITS.txt');
    assert.ok(manifestEntry, 'manifest.json must exist in ZIP');
    assert.ok(creditsEntry, 'CREDITS.txt must exist in ZIP');

    const manifest = JSON.parse(manifestEntry.getData().toString('utf8'));
    assert.equal(manifest.schemaVersion, '3.1.0');
    assert.equal(manifest.entries.length, 18);
    assert.deepEqual(Object.keys(manifest.missingEventIdsByTheme), ['cyberpunk']);

    for (const entry of manifest.entries) {
      assert.equal(entry.gameCode, 'cyberpunk');
      assert.equal(entry.relativePlaybackGainDb, 0, `${entry.eventId} must bake gain into WAV (relativePlaybackGainDb=0)`);
      assert.equal(typeof entry.embeddedGainDb, 'number');
      assert.equal(entry.sampleRateHz, 48000);
      assert.equal(entry.bitDepth, 16);
      assert.match(entry.relativePath, /^cyberpunk\/cyberpunk_[a-z0-9_]+_01\.wav$/);
      if (entry.eventId === 'start') {
        assert.equal(entry.personalUseOnly, true);
        assert.equal(entry.assetRole, 'soundtrack');
      }
    }

    const creditsText = creditsEntry.getData().toString('utf8');
    assert.match(creditsText, /\[soundtrack\]/i);
    assert.match(creditsText, /personalUseOnly/i);

    // Verify EVERY exported WAV entry physically
    const wavEntries = zip.getEntries().filter((e) => e.entryName.endsWith('.wav'));
    assert.equal(wavEntries.length, 18);
    for (let idx = 0; idx < wavEntries.length; idx++) {
      const ze = wavEntries[idx];
      const extracted = path.join(tmpRoot, `verify_${idx}.wav`);
      await fs.writeFile(extracted, ze.getData());
      const v = await verifyWavFile(extracted);
      assert.equal(v.report.passed, true, `${ze.entryName} failed verification: ${v.report.issues.join(', ')}`);
      assert.equal(v.report.sampleRateHz, 48000);
      assert.equal(v.report.bitDepth, 16);
      assert.ok(v.report.peakDbfs <= -3.0, `${ze.entryName} peak ${v.report.peakDbfs} exceeds -3.0 dBFS ceiling`);
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Fix 1 & 2: lazy _audio_cache OST slice remasters with ±3 dB without ENOENT, preserves fadeIn/fadeOut, records classBalanceDb in manifest, and keeps identical SHA on repeat apply', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fix12-lazy-cache-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();
    const ws = store.getState().themes.cyberpunk;

    // Create source OST file ONLY in _audio_cache/cyberpunk/CP_LAZY_01_full.wav + cache_index.json (NOT in candidates/)
    const cacheDir = path.join(tmpRoot, '_audio_cache', 'cyberpunk');
    await fs.mkdir(cacheDir, { recursive: true });
    const cachedFullPath = path.join(cacheDir, 'CP_LAZY_01_full.wav');
    await createSynthWav(cachedFullPath, 24.0, 48000, 2, 260, 0.2, 22.5, 0, 0.55);
    const cachedBuf = await fs.readFile(cachedFullPath);
    const cachedSha = computeSha256Hex(cachedBuf);
    const nowIso = new Date().toISOString();
    await fs.writeFile(
      path.join(tmpRoot, '_audio_cache', 'index.json'),
      JSON.stringify(
        {
          version: 1,
          evictedCount: 0,
          entries: {
            'cyberpunk:CP_LAZY_01': {
              key: 'cyberpunk:CP_LAZY_01',
              gameCode: 'cyberpunk',
              candidateId: 'CP_LAZY_01',
              relativePath: 'cyberpunk/CP_LAZY_01_full.wav',
              scope: 'full',
              bytes: cachedBuf.length,
              sha256: cachedSha,
              cachedAt: nowIso,
              lastAccessedAt: nowIso,
            },
          },
        },
        null,
        2
      ),
      'utf-8'
    );
    const samples = await decodeToFloat32Pcm(cachedFullPath, 48000, 2);
    const dsp = analyzePcmSignal(samples, 48000, 2);

    ws.candidates.push({
      id: 'CP_LAZY_01',
      gameCode: 'cyberpunk',
      targetCategoryHint: 'start',
      targetEventHint: 'start',
      matchedEventIds: ['start'],
      originType: 'original_soundtrack',
      sourceClass: 'C',
      catalogSection: 'game_own',
      officialOstVerified: true,
      isReference: false,
      personalUseOnly: true,
      isMetadataOnly: false,
      isUserUploaded: false,
      cacheStatus: 'cached_full',
      sourceName: 'Archive.org (OST / Gamerip)',
      sourceTitle: 'Cyberpunk 2077 Original Score — The Rebel Path',
      sourceAuthor: 'P.T. Adamczyk',
      sourceUrl: 'https://archive.org/details/cyberpunk-2077-original-score_202609',
      audioDownloadUrl: 'https://archive.org/download/cyberpunk-2077-original-score_202609/rebel_path.wav',
      licenseInfo: 'Official Soundtrack · personalUseOnly',
      licenseVerified: false,
      sourceFormat: 'WAV 48kHz',
      originalFilename: 'rebel_path.wav',
      storedFilename: 'CP_LAZY_01_rebel_path.wav',
      mimeType: 'audio/wav',
      fileSizeBytes: cachedBuf.length,
      sha256: cachedSha,
      dsp,
      segments: [{ index: 1, offsetSec: 0, durationSec: 24.0 }],
      status: 'collected',
      createdAt: new Date().toISOString(),
    });

    // Assign slice with non-default fadeOutMs=75 (in [30..80]) and fadeInMs=28 (in [5..35])
    const assigned = await store.assignCandidateSliceToEvent('cyberpunk', 'CP_LAZY_01', {
      eventId: 'start',
      variantIndex: 1,
      startSec: 2.0,
      endSec: 6.0,
      fadeInMs: 28,
      fadeOutMs: 75,
      preserveNaturalDecay: true,
    });
    assert.equal(assigned.asset.appliedFadeInMs, 28);
    assert.equal(assigned.asset.appliedFadeOutMs, 75);

    // Apply +2 dB signature offset: under 4-0a ceiling contract, signature base is 0 dB (-3 dBFS ceiling),
    // so requestedClassBalanceDb=2, effectiveClassBalanceDb=0, classBalanceDb=0, embeddedGainDb=0 (never +2!)
    const res1 = await store.setClassGainOffsetsAndApply('cyberpunk', { signature: 2 }, true);
    assert.equal(res1.remasteredCount, 1);

    const cappedAsset = store.getState().themes.cyberpunk.finals.find((f) => f.eventId === 'start')!;
    assert.equal(cappedAsset.appliedFadeInMs, 28, 'fadeInMs must be preserved');
    assert.equal(cappedAsset.appliedFadeOutMs, 75, 'fadeOutMs must be preserved (not reset to default)');
    assert.equal(cappedAsset.requestedClassBalanceDb, 2);
    assert.equal(cappedAsset.effectiveClassBalanceDb, 0);
    assert.equal(cappedAsset.classBalanceDb, 0);
    assert.equal(cappedAsset.relativeGainDb, 0);
    assert.ok(cappedAsset.verification.peakDbfs <= -3.0);

    const cappedZipOut = await store.exportZip('cyberpunk');
    assert.equal(cappedZipOut.verification.valid, true);
    const cappedEntry = cappedZipOut.manifest.entries.find((e) => e.eventId === 'start')!;
    assert.equal(cappedEntry.requestedClassBalanceDb, 2);
    assert.equal(cappedEntry.effectiveClassBalanceDb, 0);
    assert.equal(cappedEntry.classBalanceDb, 0);
    assert.equal(cappedEntry.embeddedGainDb, 0);
    assert.equal(cappedEntry.relativePlaybackGainDb, 0);

    // Apply -2 dB negative signature offset -> applies cleanly within <= 0 dB ceiling & preserves fades
    const resNeg = await store.setClassGainOffsetsAndApply('cyberpunk', { signature: -2 }, true);
    assert.equal(resNeg.remasteredCount, 1);

    const updatedAsset = store.getState().themes.cyberpunk.finals.find((f) => f.eventId === 'start')!;
    assert.equal(updatedAsset.appliedFadeInMs, 28, 'fadeInMs must be preserved');
    assert.equal(updatedAsset.appliedFadeOutMs, 75, 'fadeOutMs must be preserved (not reset to default)');
    assert.equal(updatedAsset.relativeGainDb, -2);
    assert.equal(updatedAsset.classBalanceDb, -2);
    assert.equal(updatedAsset.effectiveClassBalanceDb, -2);
    assert.ok(updatedAsset.verification.peakDbfs <= -3.0);

    // Verify manifest & exported ZIP include classBalanceDb=-2, embeddedGainDb=-2, relativePlaybackGainDb=0
    const zipOut = await store.exportZip('cyberpunk');
    assert.equal(zipOut.verification.valid, true);
    const entry = zipOut.manifest.entries.find((e) => e.eventId === 'start')!;
    assert.equal(entry.classBalanceDb, -2);
    assert.equal(entry.effectiveClassBalanceDb, -2);
    assert.equal(entry.embeddedGainDb, -2);
    assert.equal(entry.relativePlaybackGainDb, 0);

    // Re-applying identical offset MUST yield exact same WAV SHA-256 (remastered from raw cached source, never double-applied)
    const shaBeforeSecondApply = updatedAsset.sha256;
    const res2 = await store.setClassGainOffsetsAndApply('cyberpunk', { signature: -2 }, true);
    assert.equal(res2.remasteredCount, 1);
    const updatedAsset2 = store.getState().themes.cyberpunk.finals.find((f) => f.eventId === 'start')!;
    assert.equal(updatedAsset2.sha256, shaBeforeSecondApply);

    // Persistence across PipelineStore reload restores classGainOffsetsDb cleanly
    const reloaded = new PipelineStore(tmpRoot);
    await reloaded.init();
    assert.equal(reloaded.getState().themes.cyberpunk.classGainOffsetsDb?.signature, -2);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Fix 6: computeRecommendedSelectionsForTheme excludes arcade/car/weapon mismatched candidates & unverified Class F while allowing manual assignment', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fix6-semantic-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();
    const ws = store.getState().themes.cyberpunk;
    const candDir = path.join(tmpRoot, 'candidates', 'cyberpunk');
    await fs.mkdir(candDir, { recursive: true });

    const makeShortSfx = async (id: string, title: string, eventId: SoundEventId) => {
      const fn = `${id}_${title}.wav`;
      const p = path.join(candDir, fn);
      await createSynthWav(p, 0.28, 48000, 1, 680, 0.01, 0.22, 0, 0.55);
      const buf = await fs.readFile(p);
      const pcm = await decodeToFloat32Pcm(p, 48000, 1);
      const dsp = analyzePcmSignal(pcm, 48000, 1);
      return {
        id,
        gameCode: 'cyberpunk' as const,
        targetCategoryHint: 'auto' as const,
        targetEventHint: eventId,
        matchedEventIds: [eventId],
        matchedKeywords: [eventId],
        originType: 'original_game' as const,
        sourceClass: 'A' as const,
        catalogSection: 'game_own' as const,
        isReference: false,
        personalUseOnly: true,
        isUserUploaded: false,
        isMetadataOnly: false,
        sourceName: 'Cyberpunk SoundDB',
        sourceTitle: title,
        sourceAuthor: 'CDPR',
        sourceUrl: `https://sounddb.zhincore.eu/sounds/${id}`,
        licenseInfo: 'PROPRIETARY_GAME_AUDIO',
        licenseVerified: false,
        sourceFormat: 'WAV',
        originalFilename: fn,
        storedFilename: fn,
        mimeType: 'audio/wav',
        fileSizeBytes: buf.length,
        sha256: computeSha256Hex(buf),
        dsp,
        segments: [{ index: 1, offsetSec: 0, durationSec: 0.28 }],
        status: 'collected' as const,
        createdAt: new Date().toISOString(),
      };
    };

    ws.candidates.push(
      await makeShortSfx('CP034', 'ui_arcade_game_run_and_gun_pause', 'pause'),
      await makeShortSfx('CP071', 'ui_auto_drive_start', 'break_start'),
      await makeShortSfx('CP072', 'ui_jingle_car_call', 'break_end'),
      await makeShortSfx('CP062', 'ui_menu_item_weapon_equip', 'ui_save'),
      await makeShortSfx('CP090', 'ui_menu_open_clean', 'ui_open')
    );

    const plan = computeRecommendedSelectionsForTheme(ws, 'COMPLETE');
    const pickedIds = new Set(plan.picks.map((p) => p.candidateId));
    assert.equal(pickedIds.has('CP034'), false, 'arcade/gun pause must drop from auto-suggest');
    assert.equal(pickedIds.has('CP071'), false, 'auto_drive car sound must drop from auto-suggest');
    assert.equal(pickedIds.has('CP072'), false, 'car_call must drop from auto-suggest');
    assert.equal(pickedIds.has('CP062'), false, 'weapon_equip must drop from auto-suggest');
    assert.equal(pickedIds.has('CP090'), true, 'clean ui_menu_open must still be auto-suggested');

    // Manual assignment MUST NEVER be blocked!
    const manualAssigned = await store.assignCandidateSliceToEvent('cyberpunk', 'CP034', {
      eventId: 'pause',
      variantIndex: 1,
      preserveNaturalDecay: true,
    });
    assert.equal(manualAssigned.asset.candidateId, 'CP034');
    assert.equal(manualAssigned.asset.eventId, 'pause');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Fix 3 & 7: SoundDB uses per_page=10 + UI queries and Archive adapter classifies verified CDPR OST as C while downgrading CP039 to F', async () => {
  const requestedUrls: string[] = [];
  const fakeOggHeader = Buffer.concat([Buffer.from('OggS\x00\x02'), Buffer.alloc(40, 0)]);

  const fakeClient = {
    async request(url: string) {
      requestedUrls.push(url);
      if (url.startsWith('https://sounddb.zhincore.eu/v1/search/sounds')) {
        return {
          ok: true,
          status: 200,
          fromCache: false,
          contentType: 'application/json',
          buffer: Buffer.from(
            JSON.stringify({
              totalCount: 15,
              items: [
                {
                  id: '99110011',
                  events: { PLAY: [{ name: 'ui_menu_onpress_01', tags: ['ui'] }] },
                },
              ],
            })
          ),
        };
      }
      if (url.startsWith('https://archive.org/advancedsearch.php')) {
        return {
          ok: true,
          status: 200,
          fromCache: false,
          contentType: 'application/json',
          buffer: Buffer.from(
            JSON.stringify({
              response: {
                numFound: 2,
                docs: [
                  { identifier: 'cyberpunk-2077-soundtrack-cd-flac', title: 'Cyberpunk 2077 Original Score' },
                  { identifier: 'cyberpunk-2077-unreleased-ost-the-rebel-path-cello-version', title: 'Cyberpunk 2077 Unreleased OST - The Rebel Path (Cello Version)' },
                ],
              },
            })
          ),
        };
      }
      if (url.includes('cyberpunk-2077-soundtrack-cd-flac')) {
        return {
          ok: true,
          status: 200,
          fromCache: false,
          contentType: 'application/json',
          buffer: Buffer.from(
            JSON.stringify({
              metadata: {
                title: 'Cyberpunk 2077 Original Score',
                creator: 'P.T. Adamczyk, Marcin Przybylowicz',
                uploader: 'official_archiver',
              },
              files: [{ name: '01_V.mp3', format: 'VBR MP3', size: '5000000', length: '185.0' }],
            })
          ),
        };
      }
      if (url.includes('cyberpunk-2077-unreleased-ost-the-rebel-path-cello-version')) {
        return {
          ok: true,
          status: 200,
          fromCache: false,
          contentType: 'application/json',
          buffer: Buffer.from(
            JSON.stringify({
              metadata: {
                title: 'Cyberpunk 2077 Unreleased OST - The Rebel Path (Cello Version)',
                uploader: 'skkyday@gmail.com',
              },
              files: [{ name: 'rebel_cello.mp3', format: 'VBR MP3', size: '4000000', length: '188.0' }],
            })
          ),
        };
      }
      return { ok: false, status: 404, fromCache: false, contentType: 'text/plain', buffer: Buffer.alloc(0) };
    },
    async probeRemoteAudioHeader(url: string) {
      return {
        valid: true,
        status: 206,
        contentType: url.endsWith('.ogg') ? 'audio/ogg' : 'audio/mpeg',
        detectedFormat: url.endsWith('.ogg') ? 'ogg' : 'mp3',
        totalBytes: 500000,
        buffer: url.endsWith('.ogg') ? fakeOggHeader : Buffer.from('ID3'),
      };
    },
  } as unknown as PoliteHttpClient;

  const sdbRes = await scanCyberpunkSoundDbAdapter({
    gameCode: 'cyberpunk',
    maxResults: 20,
    page: 1,
    usedIds: [],
    existingUrls: new Set(),
    existingSoundIds: new Set(),
    httpClient: fakeClient,
    errorMap: new Map(),
    httpCounts: {},
  });
  const sdbUrls = requestedUrls.filter((u) => u.includes('sounddb.zhincore.eu'));
  assert.ok(sdbUrls.length >= 3);
  assert.ok(sdbUrls.every((u) => u.includes('per_page=10')), 'Every SoundDB query must use per_page=10');
  assert.ok(sdbUrls.some((u) => u.includes('q=ui_menu')));
  assert.ok(sdbUrls.some((u) => u.includes('q=ui_jingle')));
  assert.ok(sdbUrls.some((u) => u.includes('q=ui_hacking')));
  assert.ok(sdbRes.candidates.length >= 1);

  const archRes = await scanArchiveOrgAdapter({
    gameCode: 'cyberpunk',
    maxResults: 20,
    page: 1,
    usedIds: [],
    existingUrls: new Set(),
    existingSoundIds: new Set(),
    httpClient: fakeClient,
    errorMap: new Map(),
    httpCounts: {},
  });

  const officialCand = archRes.candidates.find((c) => c.sourceUrl.includes('soundtrack-cd-flac'));
  const unofficialCello = archRes.candidates.find((c) => c.sourceUrl.includes('cello-version'));
  assert.ok(officialCand);
  assert.ok(unofficialCello);
  assert.equal(officialCand.sourceClass, 'C');
  assert.equal(officialCand.catalogSection, 'game_own');
  assert.equal(officialCand.officialOstVerified, true);

  assert.equal(unofficialCello.sourceClass, 'F');
  assert.equal(unofficialCello.catalogSection, 'community_soundboard');
  assert.equal(unofficialCello.officialOstVerified, false);
  assert.match(unofficialCello.sourceReliabilityLabel ?? '', /Resmî olduğu doğrulanmadı/i);
  assert.equal(unofficialCello.eligibleForAutoSelect, false);
});

test('Aşama 4-0b & 4.1: Ajv Draft 2020-12 validates generated 3.1.0 & legacy manifests, rejects +2 embeddedGainDb, and FlowComplianceAudit detects blocking vs warning issues', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asama4-ajv-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();
    const candDir = path.join(tmpRoot, 'candidates', 'witcher3');
    await fs.mkdir(candDir, { recursive: true });

    // Create a short micro SFX for witcher3 ui_click and an OST track for start
    const clickWav = path.join(candDir, 'PP001_witcher3_click.wav');
    await createSynthWav(clickWav, 0.14, 48000, 1, 920, 0.01, 0.11, 0, 0.45);
    const clickBuf = await fs.readFile(clickWav);
    const clickDsp = analyzePcmSignal(await decodeToFloat32Pcm(clickWav, 48000, 1), 48000, 1);

    const ostWav = path.join(candDir, 'PP002_witcher3_ost.wav');
    await createSynthWav(ostWav, 18.0, 48000, 2, 330, 0.15, 16.5, 0, 0.5);
    const ostBuf = await fs.readFile(ostWav);
    const ostDsp = analyzePcmSignal(await decodeToFloat32Pcm(ostWav, 48000, 2), 48000, 2);

    const ws = store.getState().themes.witcher3;
    ws.candidates.push(
      {
        id: 'PP001',
        gameCode: 'witcher3',
        targetCategoryHint: 'auto',
        targetEventHint: 'ui_click',
        matchedEventIds: ['ui_click'],
        originType: 'licensed_alternative',
        sourceClass: 'D',
        catalogSection: 'game_own',
        isReference: false,
        personalUseOnly: false,
        isMetadataOnly: false,
        isUserUploaded: false,
        sourceName: 'Kenney CC0',
        sourceTitle: 'Paper Click 01',
        sourceAuthor: 'Kenney',
        sourceUrl: 'https://kenney.nl/assets/interface-sounds',
        licenseInfo: 'CC0 1.0 Public Domain',
        licenseVerified: true,
        sourceFormat: 'WAV 48kHz',
        originalFilename: 'witcher3_click.wav',
        storedFilename: 'PP001_witcher3_click.wav',
        mimeType: 'audio/wav',
        fileSizeBytes: clickBuf.length,
        sha256: computeSha256Hex(clickBuf),
        dsp: clickDsp,
        segments: [{ index: 1, offsetSec: 0, durationSec: 0.14 }],
        status: 'collected',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'PP002',
        gameCode: 'witcher3',
        targetCategoryHint: 'start',
        targetEventHint: 'start',
        matchedEventIds: ['start'],
        originType: 'original_soundtrack',
        sourceClass: 'C',
        catalogSection: 'game_own',
        officialOstVerified: true,
        isReference: false,
        personalUseOnly: true,
        isMetadataOnly: false,
        isUserUploaded: false,
        sourceName: 'Archive.org (OST / Gamerip)',
        sourceTitle: 'Paper Acoustic Opening Theme',
        sourceAuthor: 'Paper Ensemble',
        sourceUrl: 'https://archive.org/details/witcher3-acoustic-theme',
        licenseInfo: 'Official Soundtrack · Kişisel kullanım',
        licenseVerified: false,
        sourceFormat: 'WAV 48kHz',
        originalFilename: 'witcher3_ost.wav',
        storedFilename: 'PP002_witcher3_ost.wav',
        mimeType: 'audio/wav',
        fileSizeBytes: ostBuf.length,
        sha256: computeSha256Hex(ostBuf),
        dsp: ostDsp,
        segments: [{ index: 1, offsetSec: 0, durationSec: 18.0 }],
        status: 'collected',
        createdAt: new Date().toISOString(),
      }
    );

    // Verify Signature OST Slice Recommendations on `start`
    const recs = await store.suggestSignatureOstSlices('witcher3', 'start');
    assert.ok(recs.length >= 1, 'Expected verified Class C OST slice recommendation');
    assert.equal(recs[0].candidateId, 'PP002');
    assert.ok(recs[0].sliceDurationSec <= 15 && recs[0].sliceDurationSec >= 0.2);

    // Assign ui_click and micro +2 offset, plus a short slice on `start` (triggers out-of-window warning, non-blocking)
    await store.assignCandidateSliceToEvent('witcher3', 'PP001', {
      eventId: 'ui_click',
      variantIndex: 1,
    });
    await store.setClassGainOffsetsAndApply('witcher3', { micro: 2 }, true);
    await store.assignCandidateSliceToEvent('witcher3', 'PP002', {
      eventId: 'start',
      variantIndex: 1,
      startSec: 0.2,
      endSec: 2.5,
      fadeInMs: 12,
      fadeOutMs: 60,
    });

    // Run Flow Compliance Audit
    const { report, manifest } = await store.runFlowComplianceCheck(['witcher3'], 'ESSENTIAL');
    assert.equal(report.ajvValid, true, `Ajv errors: ${report.ajvErrors.join('; ')}`);
    assert.equal(report.blockingErrors.length, 0);
    assert.equal(report.canDownload, true);
    assert.ok(report.warnings.some((w) => w.code === 'MISSING_EVENTS'));
    assert.equal(report.personalUseOnlySummary.commercialSafeCount, 1);
    assert.equal(report.personalUseOnlySummary.personalUseOnlyCount, 1);

    const microEntry = manifest.entries.find((e) => e.eventId === 'ui_click')!;
    assert.equal(microEntry.classBalanceDb, 2);
    assert.equal(microEntry.effectiveClassBalanceDb, 2);
    assert.equal(microEntry.embeddedGainDb, -15);
    assert.equal(microEntry.relativePlaybackGainDb, 0);

    // Legacy 3.1.0 manifest without classBalanceDb fields MUST remain valid under Ajv
    const legacyManifest = JSON.parse(JSON.stringify(manifest)) as typeof manifest;
    for (const e of legacyManifest.entries) {
      delete e.classBalanceDb;
      delete e.effectiveClassBalanceDb;
      delete e.requestedClassBalanceDb;
    }
    const legacyAjv = validateManifestWithAjv(legacyManifest);
    assert.equal(legacyAjv.valid, true, `Legacy manifest failed Ajv: ${legacyAjv.errors.join('; ')}`);

    // Invalid manifest with embeddedGainDb: +2 MUST be rejected by Ajv
    const invalidManifest = JSON.parse(JSON.stringify(manifest)) as typeof manifest;
    invalidManifest.entries[0].embeddedGainDb = 2;
    const invalidAjv = validateManifestWithAjv(invalidManifest);
    assert.equal(invalidAjv.valid, false);
    assert.ok(invalidAjv.errors.some((e) => e.includes('embeddedGainDb')));

    // Missing/corrupt WAV on disk causes red blocking error (canDownload=false)
    const masteredClickPath = store.getMasteredFilePath('witcher3', 'witcher3_ui_click_01.wav');
    await fs.writeFile(masteredClickPath, Buffer.from('NOT_A_WAV'));
    const brokenAudit = await runFlowComplianceAudit({
      state: store.getState(),
      includedThemes: ['witcher3'],
      scope: 'ESSENTIAL',
      resolveMasteredFilePath: (asset) =>
        store.getMasteredFilePath(asset.gameCode, asset.outputFilename),
    });
    assert.equal(brokenAudit.report.canDownload, false);
    assert.ok(brokenAudit.report.blockingErrors.some((e) => e.code === 'CORRUPT_WAV'));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Auto-suggest enforces global uniqueness across events/opposing pairs and allows Paper verified organic stock across core events', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uniqueness-paper-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();
    const cpWs = store.getState().themes.cyberpunk;
    const baseDsp = (dur: number) => ({
      durationSec: dur,
      sampleRateHz: 48000,
      channels: 2,
      dcOffset: 0,
      peakLinear: 0.5,
      peakDbfs: -6,
      rmsDbfs: -18,
      perceptualLufsApprox: -18,
      silenceRatio: 0,
      activeStartSec: 0,
      activeEndSec: dur,
      transientTimestampsSec: [0.02],
      waveformPeaks: [0.2, 0.5, 0.1],
      hasNaN: false,
      isSilent: false,
    });

    // Only ONE candidate matching BOTH ui_open and ui_close (and start/end)
    cpWs.candidates.push(
      {
        id: 'CP012',
        gameCode: 'cyberpunk',
        targetCategoryHint: 'start',
        targetEventHint: 'start',
        matchedEventIds: ['start', 'end', 'theme_switch', 'ui_open', 'ui_close'],
        originType: 'original_game',
        sourceClass: 'A',
        catalogSection: 'game_own',
        sourceName: 'Cyberpunk SoundDB',
        sourceTitle: 'Shared UI Jingle',
        sourceAuthor: 'CDPR',
        sourceUrl: 'https://sounddb.redmodding.org/cp012',
        licenseInfo: 'Game rip · personalUseOnly',
        licenseVerified: false,
        originalFilename: 'cp012.wav',
        storedFilename: 'CP012.wav',
        mimeType: 'audio/wav',
        fileSizeBytes: 10000,
        dsp: baseDsp(2.094),
        segments: [],
        status: 'collected',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'CP013',
        gameCode: 'cyberpunk',
        targetCategoryHint: 'start',
        targetEventHint: 'start',
        matchedEventIds: ['start', 'theme_switch'],
        originType: 'original_game',
        sourceClass: 'A',
        catalogSection: 'game_own',
        sourceName: 'Cyberpunk SoundDB',
        sourceTitle: 'Distinct Start Cue',
        sourceAuthor: 'CDPR',
        sourceUrl: 'https://sounddb.redmodding.org/cp013',
        licenseInfo: 'Game rip · personalUseOnly',
        licenseVerified: false,
        originalFilename: 'cp013.wav',
        storedFilename: 'CP013.wav',
        mimeType: 'audio/wav',
        fileSizeBytes: 10000,
        dsp: baseDsp(2.2),
        segments: [],
        status: 'collected',
        createdAt: new Date().toISOString(),
      }
    );

    const cpPlan = computeRecommendedSelectionsForTheme(cpWs, 'COMPLETE');
    const pickedIds = cpPlan.picks.map((p) => p.candidateId);
    assert.equal(new Set(pickedIds).size, pickedIds.length, 'Auto-suggest MUST NOT reuse any candidate across slots/events');

    // Paper theme: verified organic CC0 stock works across start/end/pause/resume/break_start/break_end
    const paperWs = {...store.getState().themes.rdr2,gameCode:'paper' as const,candidates:[] as CandidateAudio[]};
    const makePaperCand = (id: string, title: string, ev: any, dur: number, lic = 'CC0 / Public Domain', verified = true) => ({
      id,
      gameCode: 'paper' as const,
      targetCategoryHint: 'auto' as const,
      targetEventHint: ev,
      matchedEventIds: [ev],
      originType: 'licensed_alternative' as const,
      sourceClass: 'D' as const,
      catalogSection: 'similar_stock' as const,
      sourceName: 'LaSonotheque (CC0)',
      sourceTitle: title,
      sourceAuthor: 'Joseph SARDIN',
      sourceUrl: `https://lasonotheque.org/${id}`,
      licenseInfo: lic,
      licenseVerified: verified,
      originalFilename: `${id}.mp3`,
      storedFilename: `${id}.mp3`,
      mimeType: 'audio/mpeg',
      fileSizeBytes: 8000,
      dsp: baseDsp(dur),
      segments: [],
      status: 'collected' as const,
      createdAt: new Date().toISOString(),
    });
    paperWs.candidates.push(
      makePaperCand('PP001', 'Soft paper piano chime start', 'start', 2.1),
      makePaperCand('PP002', 'Warm wood desk bell end', 'end', 2.2),
      makePaperCand('PP003', 'Paper page turn pause', 'pause', 0.8),
      makePaperCand('PP004', 'Felt book close resume', 'resume', 0.9),
      makePaperCand('PP005', 'Ceramic glass tap break start', 'break_start', 1.2),
      makePaperCand('PP006', 'Soft desk chime break end', 'break_end', 1.3),
      makePaperCand('PP007', 'Electronic synth laser beep', 'ui_click', 0.12),
      makePaperCand('PP008', 'Paper pencil tick', 'ui_click', 0.12, 'Lisans metni sayfada bulunamadı', false)
    );
    const paperPlan = computeRecommendedSelectionsForTheme(paperWs, 'COMPLETE');
    const paperPickedIds = new Set(paperPlan.picks.map((p) => p.candidateId));
    assert.ok(paperPickedIds.has('PP001'));
    assert.ok(paperPickedIds.has('PP002'));
    assert.ok(paperPickedIds.has('PP003'));
    assert.ok(paperPickedIds.has('PP004'));
    assert.ok(paperPickedIds.has('PP005'));
    assert.ok(paperPickedIds.has('PP006'));
    assert.ok(!paperPickedIds.has('PP007'), 'Paper negative electronic/synth keyword must not auto-select');
    assert.ok(!paperPickedIds.has('PP008'), 'Unverified Paper license must not auto-select');
    assert.equal(paperPlan.picks.length, paperPickedIds.size, 'Paper picks must be globally unique');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('License proof honesty & FlowCompliance duplicate warnings: missing license HTML removes CC0 claim, CC-BY gets CREDITS attribution, duplicate finals emit yellow warning', async () => {
  const { PoliteHttpClient } = await import('./politenessClient');
  const { buildCreditsText } = await import('./zipPackager');
  const client = new PoliteHttpClient({
    minDelayMsPerHost: 0,
    fetchImpl: (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
      if (url.startsWith('https://lasonotheque.org/detail-')) {
        // Deliberately NO license text in HTML
        return new Response('<html><head><title>Page</title></head><body><a href="/UPLOAD/mp3/0164.mp3">MP3</a></body></html>', { status: 200 });
      }
      if (url.includes('opengameart.org/art-search-advanced')) {
        return new Response('<html><body><a href="/content/cc-by-paper">Item</a></body></html>', { status: 200 });
      }
      if (url.endsWith('/content/cc-by-paper')) {
        return new Response(
          '<html><body><span class="username">AliceAudio</span><div class="license-name">CC-BY 3.0</div><a href="https://opengameart.org/sites/default/files/paper_ccby.ogg">file</a></body></html>',
          { status: 200 }
        );
      }
      if (url.endsWith('/paper_ccby.ogg')) {
        return new Response(Buffer.concat([Buffer.from('OggS'), Buffer.alloc(60, 1)]), {
          status: 206,
          headers: { 'Content-Type': 'audio/ogg', 'Content-Range': 'bytes 0-63/4000' },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch,
  });

  const scan = await runCatalogV5Scan('paper', {
    adapters: ['lasonotheque', 'opengameart'],
    httpClient: client,
    maxPerAdapter: 10,
    page: 1,
  });
  const lsCand = scan.candidates.find((c) => c.sourceName.includes('LaSonotheque'));
  assert.ok(lsCand);
  assert.equal(lsCand.sourceName, 'LaSonotheque', 'Must NOT claim CC0 when HTML lacks license text');
  assert.equal(lsCand.licenseVerified, false);
  assert.ok(!/cc0/i.test(lsCand.licenseInfo));

  const ogaCand = scan.candidates.find((c) => c.sourceName.includes('OpenGameArt'));
  assert.ok(ogaCand);
  assert.equal(ogaCand.licenseVerified, true);
  assert.equal(ogaCand.attributionRequired, true);
  assert.equal(ogaCand.sourceAuthor, 'AliceAudio');
  assert.match(ogaCand.licenseInfo, /CC-BY 3\.0/i);

  const credits = buildCreditsText({
    schemaVersion: '3.1.0',
    packId: 'test',
    packVersion: '3.1.0',
    generatedAt: new Date().toISOString(),
    engine: 'test',
    analysisMode: 'external-gemini-playground-neon',
    scope: 'ESSENTIAL',
    totalFiles: 1,
    targetTotalFiles: 1,
    missingEventIdsByTheme: {},
    playbackContract: {
      profiles: {
        CALM: { allowedClasses: ['micro'], hoverEnabled: false, masterVolumeMultiplier: 1 },
        PREMIUM: { allowedClasses: ['micro'], hoverEnabled: false, masterVolumeMultiplier: 1 },
        IMMERSIVE: { allowedClasses: ['micro'], hoverEnabled: false, masterVolumeMultiplier: 1 },
      },
      preloadOnThemeSwitch: true,
      maxPeakCeilingDbfs: -3,
    },
    entries: [
      {
        gameCode: 'paper',
        category: 'micro',
        eventId: 'ui_click',
        eventClass: 'micro',
        variantIndex: 1,
        outputFilename: 'paper_ui_click_01.wav',
        relativePath: 'paper/paper_ui_click_01.wav',
        sourceName: 'OpenGameArt (CC-BY 3.0)',
        sourceUrl: 'https://opengameart.org/content/cc-by-paper',
        originType: 'licensed_alternative',
        sourceClass: 'D',
        licenseInfo: 'CC-BY 3.0 (OpenGameArt sayfasında doğrulandı · atıf gerekli)',
        licenseVerified: true,
        personalUseOnly: false,
        originalFile: 'paper_ccby.ogg',
        trimStartSec: 0,
        trimEndSec: 0.2,
        durationSec: 0.2,
        actualDurationSec: 0.2,
        tailCutDetected: false,
        sampleRateHz: 48000,
        bitDepth: 16,
        channels: 1,
        relativePlaybackGainDb: 0,
        embeddedGainDb: -17,
        eventPriority: 1,
        cooldownMs: 35,
        polyphonyPolicy: 'throttle',
        loudnessMetrics: { peakDbfs: -20, rmsDbfs: -28, perceptualLufsApprox: -27, clippedSampleCount: 0 },
        externalNeonEvaluation: {
          batchId: 'test',
          candidateId: 'PP001',
          score: 85,
          confidence: 0.9,
          referenceMatchStatus: 'UNVERIFIED_IDENTITY',
          aestheticReason: 'test',
          appliedFadeInMs: 5,
          appliedFadeOutMs: 10,
        },
      },
    ],
  });
  assert.match(credits, /\[ATIF GEREKLİ\]/);
  assert.match(credits, /opengameart\.org\/content\/cc-by-paper/);

  // FlowComplianceAudit emits yellow warning (canDownload stays true) for duplicate CP012 slots
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dup-compliance-'));
  try {
    const store = new PipelineStore(tmpRoot);
    await store.init();
    const candDir = path.join(tmpRoot, 'candidates', 'cyberpunk');
    await fs.mkdir(candDir, { recursive: true });
    const wavPath = path.join(candDir, 'CP012.wav');
    await createSynthWav(wavPath, 2.094, 48000, 1, 440, 0, 2.094, 0, 0.4);
    store.getState().themes.cyberpunk.candidates.push({
      id: 'CP012',
      gameCode: 'cyberpunk',
      targetCategoryHint: 'start',
      originType: 'original_game',
      sourceClass: 'A',
      sourceName: 'Cyberpunk SoundDB',
      sourceTitle: 'Shared CP012',
      sourceAuthor: 'CDPR',
      sourceUrl: 'https://sounddb.redmodding.org/cp012',
      licenseInfo: 'Game rip · personalUseOnly',
      licenseVerified: false,
      originalFilename: 'CP012.wav',
      storedFilename: 'CP012.wav',
      mimeType: 'audio/wav',
      fileSizeBytes: 1000,
      dsp: {
        durationSec: 2.094,
        sampleRateHz: 48000,
        channels: 1,
        dcOffset: 0,
        peakLinear: 0.4,
        peakDbfs: -8,
        rmsDbfs: -15,
        perceptualLufsApprox: -15,
        silenceRatio: 0,
        activeStartSec: 0,
        activeEndSec: 2.094,
        transientTimestampsSec: [0.01],
        waveformPeaks: [0.4],
        hasNaN: false,
        isSilent: false,
      },
      segments: [],
      status: 'collected',
      createdAt: new Date().toISOString(),
    });
    await store.assignCandidateSliceToEvent('cyberpunk', 'CP012', { eventId: 'start', variantIndex: 2 });
    await store.assignCandidateSliceToEvent('cyberpunk', 'CP012', { eventId: 'end', variantIndex: 1 });
    await store.assignCandidateSliceToEvent('cyberpunk', 'CP012', { eventId: 'theme_switch', variantIndex: 1 });
    const { report } = await store.runFlowComplianceCheck(['cyberpunk'], 'ESSENTIAL');
    assert.equal(report.canDownload, true, 'Duplicate warning MUST NOT block download');
    assert.ok(report.warnings.some((w) => w.code === 'OPPOSING_PAIR_SAME_AUDIO'));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Paper themeSourceRole primary_organic passes Ajv draft 2020-12, preserves legacy manifests, and rejects invalid role values', () => {
  const baseEntry = {
    gameCode: 'paper',
    category: 'micro',
    eventId: 'ui_click',
    eventClass: 'micro',
    variantIndex: 1,
    outputFilename: 'paper_ui_click_01.wav',
    relativePath: 'paper/paper_ui_click_01.wav',
    sha256: 'a'.repeat(64),
    sourceName: 'Kenney (OpenGameArt)',
    sourceUrl: 'https://opengameart.org/content/interface-sounds',
    originType: 'licensed_alternative',
    sourceClass: 'D',
    licenseInfo: 'CC0',
    licenseVerified: true,
    personalUseOnly: false,
    actualDurationSec: 0.1,
    sampleRateHz: 48000,
    bitDepth: 16,
    channels: 1,
    relativePlaybackGainDb: 0,
    embeddedGainDb: -17,
    eventPriority: 1,
    cooldownMs: 30,
    polyphonyPolicy: 'throttle',
    loudnessMetrics: {
      peakDbfs: -3.2,
      rmsDbfs: -20,
      perceptualLufsApprox: -20,
      clippedSampleCount: 0,
    },
    externalNeonEvaluation: {
      batchId: 'batch-paper',
      candidateId: 'PA001',
      score: 90,
      confidence: 0.9,
      referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED',
      aestheticReason: 'Organik tıklama',
    },
  };

  const makeManifest = (entry: Record<string, unknown>) => ({
    schemaVersion: '3.1.0',
    packId: 'paper-pack',
    packVersion: '1.0.0',
    generatedAt: '2026-12-19T10:00:00.000Z',
    engine: 'flow-sound-curator',
    analysisMode: 'external-gemini-playground-neon',
    scope: 'ESSENTIAL',
    totalFiles: 1,
    targetTotalFiles: 1,
    missingEventIdsByTheme: { paper: [] },
    playbackContract: {
      profiles: {
        CALM: { allowedClasses: ['signature'], hoverEnabled: false, masterVolumeMultiplier: 0.7 },
        PREMIUM: { allowedClasses: ['micro', 'interaction', 'functional', 'signature'], hoverEnabled: true, masterVolumeMultiplier: 1.0 },
        IMMERSIVE: { allowedClasses: ['micro', 'interaction', 'functional', 'signature'], hoverEnabled: true, masterVolumeMultiplier: 1.1 },
      },
      preloadOnThemeSwitch: true,
      maxPeakCeilingDbfs: -3.0,
    },
    entries: [entry],
  });

  // 1) With themeSourceRole: 'primary_organic' -> valid
  const withRole = validateManifestWithAjv(
    makeManifest({ ...baseEntry, themeSourceRole: 'primary_organic' })
  );
  assert.equal(withRole.valid, true, `themeSourceRole primary_organic failed: ${withRole.errors.join('; ')}`);

  // 2) Legacy manifest without themeSourceRole -> still valid
  const legacy = validateManifestWithAjv(makeManifest(baseEntry));
  assert.equal(legacy.valid, true, `legacy Paper manifest failed: ${legacy.errors.join('; ')}`);

  // 3) Invalid themeSourceRole -> rejected
  const invalid = validateManifestWithAjv(
    makeManifest({ ...baseEntry, themeSourceRole: 'unsupported_role' })
  );
  assert.equal(invalid.valid, false);
});

test('Manifest officialVerified boolean passes Ajv draft 2020-12 for C- unverified commercial OST entries and rejects invalid type', () => {
  const makeManifest = (entry: Record<string, unknown>) => ({
    schemaVersion: '3.1.0',
    packId: 'rdr2-pack',
    packVersion: '1.0.0',
    generatedAt: '2026-12-19T10:00:00.000Z',
    engine: 'flow-sound-curator',
    analysisMode: 'external-gemini-playground-neon',
    scope: 'ESSENTIAL',
    totalFiles: 1,
    targetTotalFiles: 1,
    missingEventIdsByTheme: { rdr2: [] },
    playbackContract: {
      profiles: {
        CALM: { allowedClasses: ['signature'], hoverEnabled: false, masterVolumeMultiplier: 0.7 },
        PREMIUM: { allowedClasses: ['micro', 'interaction', 'functional', 'signature'], hoverEnabled: true, masterVolumeMultiplier: 1.0 },
        IMMERSIVE: { allowedClasses: ['micro', 'interaction', 'functional', 'signature'], hoverEnabled: true, masterVolumeMultiplier: 1.1 },
      },
      preloadOnThemeSwitch: true,
      maxPeakCeilingDbfs: -3.0,
    },
    entries: [entry],
  });

  const ostEntry = {
    gameCode: 'rdr2',
    category: 'start',
    eventId: 'start',
    eventClass: 'signature',
    variantIndex: 1,
    outputFilename: 'rdr2_start_01.wav',
    relativePath: 'rdr2/rdr2_start_01.wav',
    sha256: 'b'.repeat(64),
    sourceName: 'Archive.org (the-music-of-red-dead-redemption-2)',
    sourceUrl: 'https://archive.org/details/the-music-of-red-dead-redemption-2',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    officialVerified: false,
    licenseInfo: 'COMMERCIAL_OST_UNVERIFIED_UPLOADER (personalUseOnly)',
    licenseVerified: false,
    personalUseOnly: true,
    actualDurationSec: 1.7,
    sampleRateHz: 48000,
    bitDepth: 16,
    channels: 2,
    relativePlaybackGainDb: 0,
    embeddedGainDb: 0,
    eventPriority: 4,
    cooldownMs: 250,
    polyphonyPolicy: 'exclusive',
    loudnessMetrics: {
      peakDbfs: -3.0,
      rmsDbfs: -14,
      perceptualLufsApprox: -14,
      clippedSampleCount: 0,
    },
    externalNeonEvaluation: {
      batchId: 'batch-rdr2',
      candidateId: 'RD001',
      score: 90,
      confidence: 0.9,
      referenceMatchStatus: 'UNVERIFIED_IDENTITY',
      aestheticReason: 'OST kesiti',
    },
  };

  const withFlag = validateManifestWithAjv(makeManifest(ostEntry));
  assert.equal(withFlag.valid, true, `officialVerified: false failed Ajv: ${withFlag.errors.join('; ')}`);

  const withoutFlag = { ...ostEntry };
  delete (withoutFlag as { officialVerified?: boolean }).officialVerified;
  assert.equal(validateManifestWithAjv(makeManifest(withoutFlag)).valid, true);

  const invalidType = validateManifestWithAjv(
    makeManifest({ ...ostEntry, officialVerified: 'false' })
  );
  assert.equal(invalidType.valid, false);
});




