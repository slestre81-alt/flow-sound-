import { computeSha256Hex } from './fileTools';
import fs from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import {
  CALM_ALLOWED_EVENT_IDS,
  CURATION_SCOPES,
  DEFAULT_EXCLUSIVE_CORE_LOCK_MS,
  EVENT_IMPORTANCE_MASTERING,
  FLOW_PLAYBACK_PROFILES,
  SOUND_EVENT_ALIAS_MAP,
  SOUND_EVENT_MAP,
  getScopeEvents,
  resolveManifestCategory,
} from '../shared/taxonomy';
import {
  computeEffectiveClassBalance,
  inferSourceAuthenticityClass,
  resolvePersonalUseOnly,
  resolveThemeSourceRole,
} from '../shared/rules';
import type {
  CurationScope,
  EventImportanceClass,
  FinalSoundAsset,
  GameCode,
  ManifestEntry,
  ManifestFile,
  SoundEventId,
} from '../shared/types';

export function buildManifestObject(
  finals: FinalSoundAsset[],
  scope: CurationScope = 'PREMIUM',
  includedThemes?: GameCode[],
  classGainOffsetsByTheme?: Partial<Record<GameCode, Partial<Record<EventImportanceClass, number>>>>
): ManifestFile {
  const entries: ManifestEntry[] = finals
    .slice()
    .sort((a, b) => a.relativeZipPath.localeCompare(b.relativeZipPath))
    .map((asset) => {
      const eventId: SoundEventId = asset.eventId ?? asset.category;
      const spec = SOUND_EVENT_MAP[eventId];
      const eventClass = asset.eventClass ?? spec.importance;
      const classMastering = EVENT_IMPORTANCE_MASTERING[eventClass];
      const sourceClass = inferSourceAuthenticityClass(
        asset.originType,
        asset.sourceClass,
        asset.sourceName
      );
      const personalUseOnly = resolvePersonalUseOnly({
        gameCode: asset.gameCode,
        sourceClass,
        originType: asset.originType,
        licenseInfo: asset.licenseInfo,
        licenseVerified: asset.licenseVerified,
        explicitPersonalUseOnly: asset.personalUseOnly,
        promotedForFinal: asset.promotedFromReference,
      });
      const refIds = asset.neonAnalysis.referenceIds ?? [];
      const referenceMatchStatus =
        asset.neonAnalysis.referenceMatchStatus ??
        (refIds.length > 0 ? 'VERIFIED_REFERENCE_MATCHED' : 'UNVERIFIED_IDENTITY');

      const tailCutDetected = Boolean(
        asset.tailCutDetected ??
          asset.verification.tailCutDetected ??
          asset.neonAnalysis.tailCutDetected ??
          false
      );

      const requestedSourceDb =
        typeof asset.requestedClassBalanceDb === 'number' &&
        Number.isFinite(asset.requestedClassBalanceDb)
          ? asset.requestedClassBalanceDb
          : typeof classGainOffsetsByTheme?.[asset.gameCode]?.[eventClass] === 'number'
          ? classGainOffsetsByTheme[asset.gameCode]![eventClass]
          : typeof asset.classBalanceDb === 'number' && Number.isFinite(asset.classBalanceDb)
          ? asset.classBalanceDb
          : typeof asset.relativeGainDb === 'number' && Number.isFinite(asset.relativeGainDb)
          ? asset.relativeGainDb - classMastering.relativeGainDb
          : 0;

      const computedBalance = computeEffectiveClassBalance(eventClass, requestedSourceDb);
      const rawEmbedded =
        typeof asset.relativeGainDb === 'number' && Number.isFinite(asset.relativeGainDb)
          ? Math.min(0, Math.max(-24, Math.round(asset.relativeGainDb * 10) / 10))
          : computedBalance.embeddedGainDb;
      const effectiveClassBalanceDb =
        typeof asset.effectiveClassBalanceDb === 'number' &&
        Number.isFinite(asset.effectiveClassBalanceDb)
          ? Math.round((Math.min(0, Math.max(-24, classMastering.relativeGainDb + asset.effectiveClassBalanceDb)) - classMastering.relativeGainDb) * 10) / 10
          : Math.round((rawEmbedded - classMastering.relativeGainDb) * 10) / 10;
      const requestedClassBalanceDb = computedBalance.requestedClassBalanceDb;
      const hasBalanceMetadata =
        effectiveClassBalanceDb !== 0 || requestedClassBalanceDb !== 0;
      const embeddedGainDb = rawEmbedded;
      const classBalanceDb = hasBalanceMetadata ? effectiveClassBalanceDb : undefined;

      return {
        gameCode: asset.gameCode,
        category: resolveManifestCategory(eventId),
        eventId,
        eventGroup: spec.group,
        eventClass,
        variantIndex: asset.slotIndex,
        aliases: asset.aliases && asset.aliases.length > 0 ? asset.aliases : undefined,
        outputFilename: asset.outputFilename,
        relativePath: asset.relativeZipPath,
        sha256: asset.sha256,
        sourceName: asset.sourceName,
        sourceUrl: asset.sourceUrl,
        originType: asset.originType,
        sourceClass,
        themeSourceRole:
          asset.themeSourceRole ??
          resolveThemeSourceRole({
            gameCode: asset.gameCode,
            originType: asset.originType,
            licenseVerified: asset.licenseVerified,
            licenseInfo: asset.licenseInfo,
            sourceName: asset.sourceName,
            sourceUrl: asset.sourceUrl,
            sourceTitle: asset.sourceTitle,
          }),
        officialVerified: asset.officialVerified,
        licenseInfo: asset.licenseInfo,
        licenseVerified: asset.licenseVerified,
        personalUseOnly,
        isSoundtrackSlice:
          Boolean(
            asset.isSoundtrackSlice ||
              sourceClass === 'C' ||
              asset.originType === 'original_soundtrack'
          ) || undefined,
        assetRole:
          asset.assetRole ??
          (asset.isSoundtrackSlice ||
          sourceClass === 'C' ||
          asset.originType === 'original_soundtrack'
            ? 'soundtrack'
            : 'sound_effect'),
        sourceReliabilityBadge: asset.sourceReliabilityBadge,
        sourceReliabilityLabel: asset.sourceReliabilityLabel,
        sourceFormat: asset.sourceFormat,
        isPreview: asset.isPreview,
        originalFile: asset.originalFile,
        trimStartSec: asset.trimStartSec,
        trimEndSec: asset.trimEndSec,
        durationSec: asset.verification.measuredDurationSec,
        actualDurationSec: asset.verification.measuredDurationSec,
        tailCutDetected,
        sourceTooShort: asset.sourceTooShort || undefined,
        qualityTag: asset.qualityTag,
        reviewStatus: asset.reviewStatus ?? (asset.sourceTooShort ? 'NEEDS_REVIEW' : 'OK'),
        sampleRateHz: asset.verification.sampleRateHz,
        bitDepth: asset.verification.bitDepth,
        channels: asset.verification.channels,
        relativePlaybackGainDb: 0,
        embeddedGainDb,
        ...(hasBalanceMetadata
          ? {
              classBalanceDb,
              effectiveClassBalanceDb,
              requestedClassBalanceDb,
            }
          : {}),
        eventPriority: classMastering.level,
        cooldownMs: spec.cooldownMs,
        polyphonyPolicy: spec.polyphonyPolicy,
        coreLockMs:
          spec.polyphonyPolicy === 'exclusive' ? DEFAULT_EXCLUSIVE_CORE_LOCK_MS : undefined,
        loudnessMetrics: {
          peakDbfs: asset.verification.peakDbfs,
          rmsDbfs: asset.verification.rmsDbfs,
          perceptualLufsApprox: asset.verification.perceptualLufsApprox,
          clippedSampleCount: asset.verification.clippedSampleCount,
        },
        externalNeonEvaluation: {
          batchId: asset.neonAnalysis.batchId,
          candidateId: asset.candidateId,
          score: asset.neonAnalysis.score,
          confidence: asset.neonAnalysis.confidence,
          identityScore: asset.neonAnalysis.identityScore,
          familyCoherenceScore: asset.neonAnalysis.familyCoherenceScore,
          functionalScore: asset.neonAnalysis.functionalScore,
          fatigueScore: asset.neonAnalysis.fatigueScore,
          technicalScore: asset.neonAnalysis.technicalScore,
          referenceIds: refIds,
          referenceMatchStatus,
          referenceMatchWarning: asset.neonAnalysis.referenceMatchWarning,
          aestheticReason: asset.neonAnalysis.aestheticReason,
          appliedFadeInMs: asset.appliedFadeInMs,
          appliedFadeOutMs: asset.appliedFadeOutMs,
          tailCutDetected,
          durationDeviationReason: asset.durationDeviationReason,
          pass2Review: asset.pass2Review,
        },
      };
    });

  // Compute honest missing event lists per theme for the selected scope
  const themesInScope = new Set<GameCode>(
    includedThemes && includedThemes.length > 0
      ? includedThemes
      : Array.from(new Set(finals.map((f) => f.gameCode)))
  );
  const scopeEvents = getScopeEvents(scope);
  const missingEventIdsByTheme: Partial<Record<GameCode, SoundEventId[]>> = {};

  for (const gc of themesInScope) {
    const presentEvents = new Set<SoundEventId>();
    for (const e of entries) {
      if (e.gameCode !== gc) continue;
      presentEvents.add(e.eventId);
      if (e.aliases) {
        for (const a of e.aliases) presentEvents.add(a);
      }
    }
    missingEventIdsByTheme[gc] = scopeEvents
      .map((ev) => ev.id)
      .filter(evId=>!presentEvents.has(evId)||Array.from({length:SOUND_EVENT_MAP[evId].variantCount},(_,i)=>i+1).some(n=>!finals.some(f=>f.gameCode===gc&&(f.eventId??f.category)===evId&&f.slotIndex===n)));
  }

  const targetFilesPerTheme = CURATION_SCOPES[scope].targetFileCountPerTheme;
  const themeCount = Math.max(1, themesInScope.size);
  const personalUseOnlyFiles = entries
    .filter((e) => e.personalUseOnly)
    .map((e) => e.relativePath);

  return {
    schemaVersion: '3.1.0',
    packId:
      themesInScope.size === 1
        ? `flow-soundpack-${Array.from(themesInScope)[0]}`
        : 'flow-soundpack-multi-theme',
    packVersion: '3.1.0',
    generatedAt: new Date().toISOString(),
    engine: 'Flow AI Sound Curator V3 (Zero-API AAA Identity Edition)',
    analysisMode: finals.some(f=>f.neonAnalysis.batchId==='local-fx')?'local-fx-mixed':'external-gemini-playground-neon',
    scope,
    totalFiles: entries.length,
    targetTotalFiles: targetFilesPerTheme * themeCount + entries.filter(e=>SOUND_EVENT_MAP[e.eventId].optional).length,
    missingEventIdsByTheme,
    licensingSummary: {
      totalEntries: entries.length,
      commercialSafeCount: entries.length - personalUseOnlyFiles.length,
      personalUseOnlyCount: personalUseOnlyFiles.length,
      personalUseOnlyFiles,
    },
    playbackContract: {
      profiles: {
        CALM: {
          allowedClasses: FLOW_PLAYBACK_PROFILES.CALM.allowedClasses,
          allowedEventIds: [...CALM_ALLOWED_EVENT_IDS],
          hoverEnabled: FLOW_PLAYBACK_PROFILES.CALM.hoverEnabled,
          masterVolumeMultiplier: FLOW_PLAYBACK_PROFILES.CALM.masterVolumeMultiplier,
        },
        PREMIUM: {
          allowedClasses: FLOW_PLAYBACK_PROFILES.PREMIUM.allowedClasses,
          hoverEnabled: FLOW_PLAYBACK_PROFILES.PREMIUM.hoverEnabled,
          masterVolumeMultiplier: FLOW_PLAYBACK_PROFILES.PREMIUM.masterVolumeMultiplier,
        },
        IMMERSIVE: {
          allowedClasses: FLOW_PLAYBACK_PROFILES.IMMERSIVE.allowedClasses,
          hoverEnabled: FLOW_PLAYBACK_PROFILES.IMMERSIVE.hoverEnabled,
          masterVolumeMultiplier: FLOW_PLAYBACK_PROFILES.IMMERSIVE.masterVolumeMultiplier,
        },
      },
      preloadOnThemeSwitch: true,
      maxPeakCeilingDbfs: -3.0,
      aliasMap: { ...SOUND_EVENT_ALIAS_MAP },
    },
    entries,
  };
}

export const INTEGRATION_SPEC_FILENAME = 'FLOW_AUDIO_INTEGRATION_SPEC.md';
export const CREDITS_FILENAME = 'CREDITS.txt';

export function buildCreditsText(manifest: ManifestFile): string {
  const personalEntries = manifest.entries.filter((e) => e.personalUseOnly);
  const openEntries = manifest.entries.filter((e) => !e.personalUseOnly);

  const lines: string[] = [
    `Flow AI Sound Curator — Lisans & Atıf Özeti (${CREDITS_FILENAME})`,
    `Paket Kimliği: ${manifest.packId} | Şema: ${manifest.schemaVersion} | Oluşturulma: ${manifest.generatedAt}`,
    `Toplam Dosya: ${manifest.entries.length} | Açık/Ticari Lisanslı: ${openEntries.length} | Yalnızca Kişisel Kullanım (personalUseOnly): ${personalEntries.length}`,
    '',
    '=== YALNIZCA KİŞİSEL KULLANIM (personalUseOnly: true) ===',
    'Aşağıdaki dosyalar orijinal oyun varlığı (Sınıf A/B/C) veya kişisel kullanım kısıtlı lisans taşır; ticari dağıtıma dahil edilmemelidir:',
  ];

  if (personalEntries.length === 0) {
    lines.push('  (Yok — bu pakette yalnızca kişisel kullanım kısıtlı dosya bulunmuyor.)');
  } else {
    for (const e of personalEntries) {
      const warnSuffix = e.externalNeonEvaluation.referenceMatchWarning
        ? ` | uyarı=${e.externalNeonEvaluation.referenceMatchWarning}`
        : '';
      const isSoundtrack =
        e.isSoundtrackSlice ||
        e.assetRole === 'soundtrack' ||
        e.originType === 'original_soundtrack' ||
        e.sourceClass === 'C';
      const soundtrackTag = isSoundtrack ? ' | [soundtrack]' : '';
      const classLabel =
        e.sourceClass === 'C' && e.officialVerified === false
          ? 'C- (yayıncı doğrulanmadı)'
          : e.sourceClass;
      lines.push(
        `  - ${e.relativePath}${soundtrackTag} | eventId=${e.eventId} | sınıf=${classLabel} | origin=${e.originType} | personalUseOnly=${Boolean(
          e.personalUseOnly
        )} | kaynak=${e.sourceName} | lisans=${e.licenseInfo} | url=${e.sourceUrl}${warnSuffix}`
      );
    }
  }

  lines.push('');
  lines.push('=== LİSANSLI / AÇIK KAYNAK DOSYALAR (personalUseOnly: false) ===');
  if (openEntries.length === 0) {
    lines.push('  (Yok)');
  } else {
    for (const e of openEntries) {
      const warnSuffix = e.externalNeonEvaluation.referenceMatchWarning
        ? ` | uyarı=${e.externalNeonEvaluation.referenceMatchWarning}`
        : '';
      const needsAttribution =
        /cc[- ]by|attribution|oga[- ]by/i.test(e.licenseInfo) &&
        !/\bcc0\b|public domain/i.test(e.licenseInfo);
      const attrTag = needsAttribution ? ' | [ATIF GEREKLİ]' : '';
      lines.push(
        `  - ${e.relativePath}${attrTag} | eventId=${e.eventId} | sınıf=${e.sourceClass} | kaynak=${e.sourceName} | lisans=${e.licenseInfo} | url=${e.sourceUrl}${warnSuffix}`
      );
    }
  }

  const warnedEntries = manifest.entries.filter(
    (e) => Boolean(e.externalNeonEvaluation.referenceMatchWarning)
  );
  if (warnedEntries.length > 0) {
    lines.push('');
    lines.push('=== REFERANS OLAY TÜRÜ UYARILARI (referenceMatchWarning) ===');
    for (const e of warnedEntries) {
      lines.push(`  - ${e.relativePath} (${e.eventId}): ${e.externalNeonEvaluation.referenceMatchWarning}`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

export interface ZipVerificationResult {
  valid: boolean;
  entryCount: number;
  wavFiles: string[];
  manifestPresent: boolean;
  integrationSpecPresent: boolean;
  creditsPresent: boolean;
  manifestEntryCount: number;
  sha256VerifiedCount: number;
  personalUseOnlyCount: number;
  personalUseOnlyFiles: string[];
  totalByteSize: number;
  issues: string[];
}

export async function buildAndVerifyZipArchive(
  finals: FinalSoundAsset[],
  resolveMasteredFilePath: (asset: FinalSoundAsset) => string,
  outputZipPath?: string,
  options: {
    scope?: CurationScope;
    includedThemes?: GameCode[];
    integrationSpecPath?: string;
    classGainOffsetsByTheme?: Partial<Record<GameCode, Partial<Record<EventImportanceClass, number>>>>;
  } = {}
): Promise<{
  buffer: Buffer;
  manifest: ManifestFile;
  verification: ZipVerificationResult;
}> {
  const specPath =
    options.integrationSpecPath ?? path.resolve(process.cwd(), INTEGRATION_SPEC_FILENAME);
  let specData: Buffer;
  try {
    specData = await fs.readFile(specPath);
  } catch (err) {
    throw new Error(
      `ZIP paketleme durduruldu: ${INTEGRATION_SPEC_FILENAME} bulunamadı veya okunamadı (${specPath}): ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
  if (specData.byteLength === 0) {
    throw new Error(
      `ZIP paketleme durduruldu: ${INTEGRATION_SPEC_FILENAME} dosyası boş (${specPath}).`
    );
  }

  const zip = new AdmZip();
  const hydratedFinals: FinalSoundAsset[] = [];

  for (const asset of finals) {
    const filePath = resolveMasteredFilePath(asset);
    const wavData = await fs.readFile(filePath);
    const sha256 = computeSha256Hex(wavData);
    if(asset.sha256 && asset.sha256!==sha256)throw Error(asset.outputFilename+' kayıtlı dosyayla eşleşmiyor.');
    hydratedFinals.push({ ...asset, sha256 });
    zip.addFile(asset.relativeZipPath, wavData);
  }

  const manifest = buildManifestObject(
    hydratedFinals,
    options.scope ?? 'PREMIUM',
    options.includedThemes,
    options.classGainOffsetsByTheme
  );
  const manifestJson = JSON.stringify(manifest, null, 2);
  const creditsText = buildCreditsText(manifest);
  zip.addFile('manifest.json', Buffer.from(manifestJson, 'utf-8'));
  zip.addFile(INTEGRATION_SPEC_FILENAME, specData);
  zip.addFile(CREDITS_FILENAME, Buffer.from(creditsText, 'utf-8'));

  const buffer = zip.toBuffer();
  if (outputZipPath) {
    await fs.mkdir(path.dirname(outputZipPath), { recursive: true });
    await fs.writeFile(outputZipPath, buffer);
  }

  const verification = verifyZipBuffer(
    buffer,
    hydratedFinals.map((f) => f.relativeZipPath)
  );
  return { buffer, manifest, verification };
}

export function verifyZipBuffer(
  zipBuffer: Buffer,
  expectedWavPaths: string[]
): ZipVerificationResult {
  const issues: string[] = [];
  let manifestPresent = false;
  let integrationSpecPresent = false;
  let creditsPresent = false;
  let creditsContent = '';
  let manifestEntryCount = 0;
  let sha256VerifiedCount = 0;
  const personalUseOnlyFiles: string[] = [];
  const wavFiles: string[] = [];

  try {
    const reader = new AdmZip(zipBuffer);
    const entries = reader.getEntries();
    const entryMap = new Map(entries.map((e) => [e.entryName, e]));
    let parsedManifest: ManifestFile | null = null;

    for (const entry of entries) {
      if (entry.isDirectory) continue;
      const data = entry.getData();
      if (entry.entryName === 'manifest.json') {
        manifestPresent = true;
        try {
          parsedManifest = JSON.parse(data.toString('utf-8')) as ManifestFile;
          manifestEntryCount = Array.isArray(parsedManifest.entries)
            ? parsedManifest.entries.length
            : 0;
        } catch {
          issues.push('ZIP içindeki manifest.json ayrıştırılamadı.');
        }
      } else if (entry.entryName === INTEGRATION_SPEC_FILENAME) {
        if (data.byteLength > 0) {
          integrationSpecPresent = true;
        } else {
          issues.push(`ZIP içindeki ${INTEGRATION_SPEC_FILENAME} dosyası boş.`);
        }
      } else if (entry.entryName === CREDITS_FILENAME) {
        if (data.byteLength > 0) {
          creditsPresent = true;
          creditsContent = data.toString('utf-8');
        } else {
          issues.push(`ZIP içindeki ${CREDITS_FILENAME} dosyası boş.`);
        }
      } else if (entry.entryName.endsWith('.wav')) {
        wavFiles.push(entry.entryName);
        if (
          data.byteLength < 44 ||
          data.toString('ascii', 0, 4) !== 'RIFF' ||
          data.toString('ascii', 8, 12) !== 'WAVE'
        ) {
          issues.push(`ZIP içindeki WAV bozuk: ${entry.entryName}`);
        }
      }
    }

    if (!manifestPresent) {
      issues.push('ZIP içinde manifest.json eksik.');
    }
    if (!integrationSpecPresent) {
      issues.push(`ZIP içinde ${INTEGRATION_SPEC_FILENAME} eksik.`);
    }
    if (!creditsPresent) {
      issues.push(`ZIP içinde ${CREDITS_FILENAME} eksik.`);
    }

    // Strict manifest-to-ZIP entry & SHA-256 parity check
    if (parsedManifest && Array.isArray(parsedManifest.entries)) {
      if (parsedManifest.entries.length !== wavFiles.length) {
        issues.push(
          `Manifest uyuşmazlığı: manifest.json ${parsedManifest.entries.length} kayıt içeriyor, ancak ZIP içinde ${wavFiles.length} WAV dosyası var.`
        );
      }
      for (const mEntry of parsedManifest.entries) {
        const expectedPath = mEntry.relativePath || `${mEntry.gameCode}/${mEntry.outputFilename}`;
        if (mEntry.personalUseOnly) {
          personalUseOnlyFiles.push(expectedPath);
          if (creditsPresent && !creditsContent.includes(expectedPath)) {
            issues.push(
              `${CREDITS_FILENAME} içinde yalnızca kişisel kullanım dosyası eksik: ${expectedPath}`
            );
          }
        }
        const zipEntry = entryMap.get(expectedPath);
        if (!zipEntry) {
          issues.push(`Manifestte listelenen dosya ZIP içinde eksik: ${expectedPath}`);
          continue;
        }
        if (mEntry.sha256) {
          const actualSha = computeSha256Hex(zipEntry.getData());
          if (actualSha !== mEntry.sha256) {
            issues.push(`SHA-256 uyuşmazlığı: ${expectedPath}`);
          } else {
            sha256VerifiedCount++;
          }
        }
      }
    }

    for (const expected of expectedWavPaths) {
      if (!entryMap.has(expected)) {
        issues.push(`Beklenen dosya ZIP içinde bulunamadı: ${expected}`);
      }
    }

    return {
      valid: issues.length === 0,
      entryCount: entries.length,
      wavFiles,
      manifestPresent,
      integrationSpecPresent,
      creditsPresent,
      manifestEntryCount,
      sha256VerifiedCount,
      personalUseOnlyCount: personalUseOnlyFiles.length,
      personalUseOnlyFiles,
      totalByteSize: zipBuffer.byteLength,
      issues,
    };
  } catch (err) {
    return {
      valid: false,
      entryCount: 0,
      wavFiles: [],
      manifestPresent: false,
      integrationSpecPresent: false,
      creditsPresent: false,
      manifestEntryCount: 0,
      sha256VerifiedCount: 0,
      personalUseOnlyCount: 0,
      personalUseOnlyFiles: [],
      totalByteSize: zipBuffer.byteLength,
      issues: [`ZIP doğrulama hatası: ${err instanceof Error ? err.message : 'Geçersiz arşiv'}`],
    };
  }
}
