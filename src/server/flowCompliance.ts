import { computeSha256Hex } from './fileTools';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import {
  computeEffectiveClassBalance,
  evaluateDurationWindowStatus,
  findDuplicateFinalAssignments,
} from '../shared/rules';
import { EVENT_IMPORTANCE_MASTERING, SOUND_EVENT_MAP } from '../shared/taxonomy';
import { GAME_THEME_MAP } from '../shared/themes';
import type {
  AppServerState,
  ComplianceIssueItem,
  CurationScope,
  FinalSoundAsset,
  FlowComplianceReport,
  GameCode,
  ManifestFile,
  SoundEventId,
} from '../shared/types';
import {
  INTEGRATION_SPEC_FILENAME,
  buildCreditsText,
  buildManifestObject,
} from './zipPackager';

type ValidateFn = ((data: unknown) => boolean) & {
  errors?: Array<{ instancePath?: string; message?: string; keyword?: string }> | null;
};

let cachedValidator: ValidateFn | null = null;

function getManifestValidator(): ValidateFn {
  if (cachedValidator) return cachedValidator;
  const schemaPath = path.resolve(process.cwd(), 'SOUND_PACK_MANIFEST_SCHEMA.json');
  const rawSchema = JSON.parse(fsSync.readFileSync(schemaPath, 'utf-8')) as Record<string, unknown>;
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  cachedValidator = ajv.compile(rawSchema) as ValidateFn;
  return cachedValidator;
}

/**
 * Validates any v3.1.0 manifest object against `/SOUND_PACK_MANIFEST_SCHEMA.json`
 * using Ajv JSON Schema Draft 2020-12 + `ajv-formats`.
 */
export function validateManifestWithAjv(manifest: unknown): {
  valid: boolean;
  errors: string[];
} {
  const validate = getManifestValidator();
  const ok = validate(manifest);
  if (ok) {
    return { valid: true, errors: [] };
  }
  const errors = (validate.errors ?? []).map((err) => {
    const loc = err.instancePath || '/';
    return `${loc} ${err.message ?? 'geçersiz değer'}`.trim();
  });
  return {
    valid: false,
    errors: errors.length > 0 ? errors : ['Bilinmeyen şema doğrulama hatası'],
  };
}

const FILENAME_PATTERN =
  /^(cyberpunk|gta6|rdr2|witcher3|eldenring|ds2|paper)_[a-z0-9_]+_0[1-3]\.wav$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

export async function runFlowComplianceAudit(params: {
  state: AppServerState;
  includedThemes: GameCode[];
  scope?: CurationScope;
  resolveMasteredFilePath: (asset: FinalSoundAsset) => string;
  integrationSpecPath?: string;
}): Promise<{
  report: FlowComplianceReport;
  manifest: ManifestFile;
}> {
  const themes: GameCode[] =
    params.includedThemes.length > 0
      ? params.includedThemes
      : (Object.keys(params.state.themes) as GameCode[]).filter(
          (gc) => params.state.themes[gc]?.finals.length > 0
        );

  const effectiveThemes: GameCode[] = themes.length > 0 ? themes : ['cyberpunk'];
  const scope: CurationScope =
    params.scope ??
    (effectiveThemes.length === 1
      ? params.state.themes[effectiveThemes[0]]?.selectedScope ?? 'PREMIUM'
      : 'PREMIUM');

  const blockingErrors: ComplianceIssueItem[] = [];
  const warnings: ComplianceIssueItem[] = [];

  const rawFinals = effectiveThemes.flatMap((gc) => params.state.themes[gc]?.finals ?? []);
  const hydratedFinals: FinalSoundAsset[] = [];

  for (const asset of rawFinals) {
    const filePath = params.resolveMasteredFilePath(asset);
    try {
      const buf = await fs.readFile(filePath);
      const actualSha = computeSha256Hex(buf);
      if (
        buf.byteLength < 44 ||
        buf.toString('ascii', 0, 4) !== 'RIFF' ||
        buf.toString('ascii', 8, 12) !== 'WAVE'
      ) {
        blockingErrors.push({
          severity: 'error',
          code: 'CORRUPT_WAV',
          gameCode: asset.gameCode,
          eventId: asset.eventId ?? asset.category,
          relativePath: asset.relativeZipPath,
          message: `${asset.relativeZipPath}: Geçerli RIFF/WAVE başlığı bulunamadı.`,
        });
      }
      if (asset.sha256 && asset.sha256 !== actualSha) {
        blockingErrors.push({
          severity: 'error',
          code: 'SHA256_MISMATCH',
          gameCode: asset.gameCode,
          eventId: asset.eventId ?? asset.category,
          relativePath: asset.relativeZipPath,
          message: `${asset.relativeZipPath}: Diskteki SHA-256 ile kayıtlı SHA-256 uyuşmuyor.`,
        });
      }
      hydratedFinals.push({ ...asset, sha256: actualSha });
    } catch {
      blockingErrors.push({
        severity: 'error',
        code: 'MISSING_WAV_FILE',
        gameCode: asset.gameCode,
        eventId: asset.eventId ?? asset.category,
        relativePath: asset.relativeZipPath,
        message: `${asset.relativeZipPath}: Mastered WAV dosyası diskte bulunamadı.`,
      });
      hydratedFinals.push(asset);
    }
  }

  if (hydratedFinals.length === 0) {
    blockingErrors.push({
      severity: 'error',
      code: 'NO_FINALS',
      message: 'Seçili temalarda paketlenecek hiç final WAV dosyası yok.',
    });
  }

  const classGainOffsetsByTheme = Object.fromEntries(
    effectiveThemes.map((gc) => [gc, params.state.themes[gc]?.classGainOffsetsDb])
  );

  const manifest = buildManifestObject(
    hydratedFinals,
    scope,
    effectiveThemes,
    classGainOffsetsByTheme
  );

  const ajvResult = validateManifestWithAjv(manifest);
  if (!ajvResult.valid) {
    for (const errMsg of ajvResult.errors.slice(0, 12)) {
      blockingErrors.push({
        severity: 'error',
        code: 'AJV_SCHEMA_ERROR',
        message: `Manifest şema hatası: ${errMsg}`,
      });
    }
  }

  // Per-entry technical & contract audit
  const perThemeMap = new Map<
    GameCode,
    {
      gameCode: GameCode;
      themeName: string;
      selectedCount: number;
      missingCoreCount: number;
      idealCount: number;
      outOfWindowCount: number;
      kaynakKisaCount: number;
      personalUseOnlyCount: number;
    }
  >();

  for (const gc of effectiveThemes) {
    perThemeMap.set(gc, {
      gameCode: gc,
      themeName: GAME_THEME_MAP[gc].name,
      selectedCount: 0,
      missingCoreCount: (manifest.missingEventIdsByTheme[gc] ?? []).length,
      idealCount: 0,
      outOfWindowCount: 0,
      kaynakKisaCount: 0,
      personalUseOnlyCount: 0,
    });
  }

  for (const entry of manifest.entries) {
    const themeBucket = perThemeMap.get(entry.gameCode);
    if (themeBucket) {
      themeBucket.selectedCount++;
      if (entry.personalUseOnly) themeBucket.personalUseOnlyCount++;
    }

    if (!FILENAME_PATTERN.test(entry.outputFilename)) {
      blockingErrors.push({
        severity: 'error',
        code: 'BAD_FILENAME',
        gameCode: entry.gameCode,
        eventId: entry.eventId,
        relativePath: entry.relativePath,
        message: `${entry.outputFilename}: Flow dosya adlandırma kalıbına uymuyor.`,
      });
    }

    if (!entry.sha256 || !SHA256_PATTERN.test(entry.sha256)) {
      blockingErrors.push({
        severity: 'error',
        code: 'MISSING_SHA256',
        gameCode: entry.gameCode,
        eventId: entry.eventId,
        relativePath: entry.relativePath,
        message: `${entry.relativePath}: Geçerli 64-karakter SHA-256 özeti eksik.`,
      });
    }

    if (entry.sampleRateHz !== 48000 || entry.bitDepth !== 16) {
      blockingErrors.push({
        severity: 'error',
        code: 'BAD_FORMAT',
        gameCode: entry.gameCode,
        eventId: entry.eventId,
        relativePath: entry.relativePath,
        message: `${entry.relativePath}: 48 kHz 16-bit PCM bekleniyor (bulunan: ${entry.sampleRateHz} Hz / ${entry.bitDepth}-bit).`,
      });
    }

    if (
      entry.loudnessMetrics.peakDbfs > -2.85 ||
      entry.loudnessMetrics.clippedSampleCount > 0
    ) {
      blockingErrors.push({
        severity: 'error',
        code: 'PEAK_CEILING_BREACH',
        gameCode: entry.gameCode,
        eventId: entry.eventId,
        relativePath: entry.relativePath,
        message: `${entry.relativePath}: Tepe ${entry.loudnessMetrics.peakDbfs.toFixed(
          2
        )} dBFS (> -3.0 dBFS) veya klip (${entry.loudnessMetrics.clippedSampleCount}).`,
      });
    }

    if (entry.relativePlaybackGainDb !== 0) {
      blockingErrors.push({
        severity: 'error',
        code: 'NONZERO_PLAYBACK_GAIN',
        gameCode: entry.gameCode,
        eventId: entry.eventId,
        relativePath: entry.relativePath,
        message: `${entry.relativePath}: relativePlaybackGainDb 0 olmalı (bulunan: ${entry.relativePlaybackGainDb}).`,
      });
    }

    const baseGain = EVENT_IMPORTANCE_MASTERING[entry.eventClass].relativeGainDb;
    const expectedBal = computeEffectiveClassBalance(
      entry.eventClass,
      entry.requestedClassBalanceDb ?? entry.classBalanceDb ?? 0
    );
    if (
      entry.embeddedGainDb > 0 ||
      entry.embeddedGainDb < -24 ||
      (entry.effectiveClassBalanceDb !== undefined &&
        Math.abs(entry.embeddedGainDb - (baseGain + entry.effectiveClassBalanceDb)) > 0.15) ||
      (entry.effectiveClassBalanceDb === undefined &&
        entry.classBalanceDb !== undefined &&
        Math.abs(entry.embeddedGainDb - (baseGain + entry.classBalanceDb)) > 0.15) ||
      Math.abs(expectedBal.effectiveClassBalanceDb - (entry.effectiveClassBalanceDb ?? entry.classBalanceDb ?? 0)) > 0.15
    ) {
      blockingErrors.push({
        severity: 'error',
        code: 'GAIN_CONTRACT_MISMATCH',
        gameCode: entry.gameCode,
        eventId: entry.eventId,
        relativePath: entry.relativePath,
        message: `${entry.relativePath}: embeddedGainDb (${entry.embeddedGainDb} dB) sınıf dengesi/tavan sözleşmesiyle tutarsız.`,
      });
    }

    // Yellow warnings (non-blocking)
    const winStatus = evaluateDurationWindowStatus(entry.actualDurationSec, entry.eventId);
    if (winStatus.tier === 'ideal') {
      if (themeBucket) themeBucket.idealCount++;
    } else if (winStatus.tier === 'outside' || winStatus.tier === 'acceptable') {
      if (winStatus.tier === 'outside' && themeBucket) {
        themeBucket.outOfWindowCount++;
      }
      const spec = SOUND_EVENT_MAP[entry.eventId];
      warnings.push({
        severity: 'warning',
        code: winStatus.tier === 'outside' ? 'DURATION_OUT_OF_WINDOW' : 'DURATION_NOT_IDEAL',
        gameCode: entry.gameCode,
        eventId: entry.eventId,
        relativePath: entry.relativePath,
        message: `${entry.relativePath}: Ölçülen süre ${entry.actualDurationSec.toFixed(
          2
        )} s — ${winStatus.badgeText ?? winStatus.labelTr} (ideal: ${spec.minPreferredSec}–${
          spec.maxPreferredSec
        } s).`,
      });
    }

    if (entry.sourceTooShort || entry.qualityTag === 'KAYNAK_KISA' || entry.reviewStatus === 'NEEDS_REVIEW') {
      if (themeBucket) themeBucket.kaynakKisaCount++;
      warnings.push({
        severity: 'warning',
        code: 'KAYNAK_KISA',
        gameCode: entry.gameCode,
        eventId: entry.eventId,
        relativePath: entry.relativePath,
        message: `${entry.relativePath}: KAYNAK_KISA (${entry.actualDurationSec.toFixed(2)} s).`,
      });
    }

    if (entry.tailCutDetected) {
      warnings.push({
        severity: 'warning',
        code: 'TAIL_CUT',
        gameCode: entry.gameCode,
        eventId: entry.eventId,
        relativePath: entry.relativePath,
        message: `${entry.relativePath}: Kuyruk (decay) kesilmesi uyarısı.`,
      });
    }
  }

  // Non-blocking yellow warnings for duplicate candidate/segment usage across slots (including opposing pairs)
  const duplicateMap = findDuplicateFinalAssignments(hydratedFinals);
  const emittedDupPairs = new Set<string>();
  for (const dup of duplicateMap.values()) {
    const pairKey = [
      `${dup.gameCode}:${dup.eventId}:0${dup.slotIndex}`,
      ...dup.sharedWith.map((s) => `${dup.gameCode}:${s.eventId}:0${s.slotIndex}`),
    ]
      .sort()
      .join('|');
    if (emittedDupPairs.has(pairKey)) continue;
    emittedDupPairs.add(pairKey);
    warnings.push({
      severity: 'warning',
      code: dup.isOpposingPair ? 'OPPOSING_PAIR_SAME_AUDIO' : 'DUPLICATE_AUDIO_SOURCE',
      gameCode: dup.gameCode,
      eventId: dup.eventId,
      relativePath: dup.relativeZipPath,
      message: `${GAME_THEME_MAP[dup.gameCode].name}: ${dup.messageTr}`,
    });
  }

  for (const gc of effectiveThemes) {
    const missingIds = manifest.missingEventIdsByTheme[gc] ?? [];
    if (missingIds.length > 0) {
      warnings.push({
        severity: 'warning',
        code: 'MISSING_EVENTS',
        gameCode: gc,
        message: `${GAME_THEME_MAP[gc].name} (${scope}): ${missingIds.length} olay eksik (${missingIds
          .slice(0, 8)
          .join(', ')}${missingIds.length > 8 ? ` +${missingIds.length - 8} daha` : ''}).`,
      });
    }
  }

  // Check FLOW_AUDIO_INTEGRATION_SPEC.md + CREDITS.txt readiness
  const specPath =
    params.integrationSpecPath ?? path.resolve(process.cwd(), INTEGRATION_SPEC_FILENAME);
  let specPresent = false;
  try {
    const specStat = await fs.stat(specPath);
    specPresent = specStat.size > 0;
  } catch {
    specPresent = false;
  }
  if (!specPresent) {
    blockingErrors.push({
      severity: 'error',
      code: 'MISSING_INTEGRATION_SPEC',
      message: `${INTEGRATION_SPEC_FILENAME} dosyası bulunamadı veya boş.`,
    });
  }

  const creditsText = buildCreditsText(manifest);
  const creditsLines = creditsText.split('\n');
  let creditsReady = creditsText.trim().length > 0;
  for (const entry of manifest.entries) {
    if (entry.personalUseOnly && !creditsText.includes(entry.relativePath)) {
      creditsReady = false;
      blockingErrors.push({
        severity: 'error',
        code: 'CREDITS_MISSING_PERSONAL_ENTRY',
        gameCode: entry.gameCode,
        relativePath: entry.relativePath,
        message: `CREDITS.txt içinde personalUseOnly dosyası eksik: ${entry.relativePath}`,
      });
    }
  }

  const personalEntries = manifest.entries.filter((e) => e.personalUseOnly);
  const openEntries = manifest.entries.filter((e) => !e.personalUseOnly);
  const soundtrackCount = manifest.entries.filter(
    (e) =>
      e.isSoundtrackSlice ||
      e.assetRole === 'soundtrack' ||
      e.originType === 'original_soundtrack' ||
      e.sourceClass === 'C'
  ).length;

  const report: FlowComplianceReport = {
    generatedAt: new Date().toISOString(),
    includedThemes: effectiveThemes,
    scope,
    packId: manifest.packId,
    totalFiles: manifest.totalFiles,
    targetTotalFiles: manifest.targetTotalFiles,
    canDownload: blockingErrors.length === 0 && manifest.totalFiles > 0,
    ajvValid: ajvResult.valid,
    ajvErrors: ajvResult.errors,
    blockingErrors,
    warnings,
    missingEventIdsByTheme: manifest.missingEventIdsByTheme,
    personalUseOnlySummary: {
      totalEntries: manifest.entries.length,
      commercialSafeCount: openEntries.length,
      personalUseOnlyCount: personalEntries.length,
      soundtrackCount,
      commercialSafeFiles: openEntries.map((e) => e.relativePath),
      personalUseOnlyFiles: personalEntries.map((e) => e.relativePath),
    },
    creditsSummary: {
      ready: creditsReady,
      lineCount: creditsLines.length,
    },
    specPresent,
    perTheme: Array.from(perThemeMap.values()),
  };

  return { report, manifest };
}
