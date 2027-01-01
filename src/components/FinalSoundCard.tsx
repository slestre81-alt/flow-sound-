import { useState } from 'react';
import { AlertTriangle, Download, Lock } from 'lucide-react';
import {
  evaluateDurationWindowStatus,
  isKenneyDigitalPack,
  shouldPreferFullJingleForEvent,
} from '../shared/rules';
import { EVENT_IMPORTANCE_MASTERING, SOUND_EVENT_MAP } from '../shared/taxonomy';
import type { CandidateAudio, FinalSoundAsset } from '../shared/types';
import { WaveformPlayer } from './WaveformPlayer';

interface FinalSoundCardProps {
  asset: FinalSoundAsset;
  candidate?: CandidateAudio;
  duplicateWarning?: string;
  activeAudioId: string | null;
  progressRatio: number;
  onTogglePlay: (id: string, audioUrl: string) => void;
  onSeek: (id: string, audioUrl: string, ratio: number) => void;
}

export function FinalSoundCard({
  asset,
  candidate,
  duplicateWarning,
  activeAudioId,
  progressRatio,
  onTogglePlay,
  onSeek,
}: FinalSoundCardProps) {
  const [abMode, setAbMode] = useState<'mastered' | 'raw'>('mastered');

  const masteredUrl = `/api/audio/mastered/${asset.gameCode}/${encodeURIComponent(asset.outputFilename)}`;
  const isLocalDirectRaw =
    candidate &&
    (candidate.isUserUploaded === true ||
      (!candidate.isMetadataOnly &&
        candidate.cacheStatus !== 'cached_full' &&
        candidate.cacheStatus !== 'cached_partial' &&
        !candidate.audioDownloadUrl &&
        Boolean(candidate.storedFilename)));
  const rawUrl =
    isLocalDirectRaw && candidate?.storedFilename
      ? `/api/audio/candidate/${asset.gameCode}/${encodeURIComponent(candidate.storedFilename)}`
      : `/api/catalog/candidate/${asset.gameCode}/${encodeURIComponent(
          asset.candidateId
        )}/audio?mode=preview`;

  const activeUrl = abMode === 'mastered' ? masteredUrl : rawUrl;
  const activePeaks =
    abMode === 'mastered'
      ? asset.waveformPeaks
      : candidate?.dsp.waveformPeaks && candidate.dsp.waveformPeaks.length > 0
      ? candidate.dsp.waveformPeaks
      : asset.waveformPeaks;
  const activeDurationSec =
    abMode === 'mastered'
      ? asset.verification.measuredDurationSec
      : candidate?.dsp.durationSec && candidate.dsp.durationSec > 0
      ? candidate.dsp.durationSec
      : asset.verification.measuredDurationSec;
  const activePlayerId = abMode === 'mastered' ? asset.id : `${asset.id}_raw`;

  const downloadUrl = `${masteredUrl}?download=1`;
  const channelLabel = asset.verification.channels === 2 ? 'Stereo' : 'Mono';

  const eventId = asset.eventId ?? asset.category;
  const eventSpec = SOUND_EVENT_MAP[eventId];
  const eventClass = asset.eventClass ?? eventSpec.importance;
  const relativeGainDb =
    asset.relativeGainDb ?? EVENT_IMPORTANCE_MASTERING[eventClass].relativeGainDb;
  const sourceClass = asset.sourceClass ?? 'F';
  const refStatus = asset.neonAnalysis.referenceMatchStatus ?? 'UNVERIFIED_IDENTITY';

  const originLabel =
    asset.originType === 'original_game'
      ? 'Orijinal Oyun'
      : asset.originType === 'original_soundtrack'
      ? 'Orijinal OST'
      : asset.originType === 'user_upload'
      ? 'Yerel Yükleme'
      : asset.originType === 'uncertain_rights'
      ? 'Hak Durumu Belirsiz'
      : 'Lisanslı Alternatif';

  const isShortSource =
    asset.qualityTag === 'KAYNAK_KISA' ||
    asset.sourceTooShort ||
    asset.reviewStatus === 'NEEDS_REVIEW';

  const hasTailCut = Boolean(asset.tailCutDetected || asset.verification.tailCutDetected);
  const durWindow = evaluateDurationWindowStatus(asset.verification.measuredDurationSec, eventId);
  const isUnverifiedCommercialOst =
    sourceClass === 'C' &&
    (asset.officialVerified === false ||
      candidate?.officialVerified === false ||
      candidate?.officialOstVerified === false);
  const isPaperDigitalFallback =
    asset.gameCode === 'paper' &&
    isKenneyDigitalPack({
      sourceName: asset.sourceName,
      sourceUrl: asset.sourceUrl,
      sourceTitle: asset.sourceTitle,
    });
  const fullJinglePref = shouldPreferFullJingleForEvent({
    eventId,
    durationSec: asset.verification.measuredDurationSec,
    tailCutDetected: hasTailCut,
  });
  const outOfDurationLabel =
    fullJinglePref.badgeLabel ??
    (durWindow.tier === 'outside' || durWindow.tier === 'acceptable'
      ? durWindow.badgeText ??
        (durWindow.direction === 'short' ? 'hedef süreden kısa' : 'hedef süreden uzun')
      : null);

  const reviewStatusLabel = isShortSource
    ? 'KAYNAK_KISA · NEEDS_REVIEW'
    : asset.pass2Review
    ? asset.pass2Review.passed
      ? '2. Aşama Estetik Onaylı'
      : 'Revizyon Uygulandı'
    : 'WAV Teknik Doğrulandı';

  return (
    <article className="rounded-lg border border-[#212633] bg-[#12151C] p-5 transition-colors hover:border-[#2F374A]">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#8D97AB]">
            <span className="font-mono-tabular text-[#D99B38]">{asset.outputFilename}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular text-[#CBD5E1]">
              {eventId} ({EVENT_IMPORTANCE_MASTERING[eventClass].labelTr}, {relativeGainDb} dB
              {typeof asset.classBalanceDb === 'number' && asset.classBalanceDb !== 0
                ? `, denge ${asset.classBalanceDb > 0 ? '+' : ''}${asset.classBalanceDb} dB`
                : ''}
              )
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular text-[#9AA4B8]">
              {asset.id} ← {asset.candidateId}
            </span>
            <span aria-hidden="true">·</span>
            <span
              className={
                isUnverifiedCommercialOst
                  ? 'text-[#F59E0B]'
                  : asset.licenseVerified
                  ? 'text-[#A7B2C6]'
                  : 'text-[#F59E0B]'
              }
            >
              {isUnverifiedCommercialOst
                ? 'Sınıf C- · ticari OST kaydı (yayıncı doğrulanmadı)'
                : `Sınıf ${sourceClass} · ${originLabel}`}
            </span>
            {asset.themeSourceRole === 'primary_organic' && (
              <>
                <span aria-hidden="true">·</span>
                <span
                  className="text-[#86EFAC]"
                  title={asset.organicEvidence ?? 'Doğrulanmış organik kayıt'}
                >
                  Organik Referans / Birincil Tema Kaynağı
                </span>
              </>
            )}
            {isPaperDigitalFallback && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#F59E0B]">
                  Dijital arayüz sesi, organik değil · dijital yedek
                </span>
              </>
            )}
            {(asset.isSoundtrackSlice || asset.assetRole === 'soundtrack') && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular text-[#D99B38]">
                  soundtrack · personalUseOnly
                </span>
              </>
            )}
            {asset.sourceReliabilityLabel && !asset.isSoundtrackSlice && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#9AA4B8]">{asset.sourceReliabilityLabel}</span>
              </>
            )}
            {asset.isLocked && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 font-semibold text-[#F1C97A]">
                  <Lock className="h-3 w-3" />
                  Kilitli
                </span>
              </>
            )}
            {asset.familyStatus === 'out_of_family' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-[#F59E0B]">aile dışı</span>
              </>
            )}
            {asset.stockFallbackNote ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-[#E0B36B]">{asset.stockFallbackNote}</span>
              </>
            ) : asset.isStockFallback ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-[#E0B36B]">stok</span>
              </>
            ) : null}
            <span aria-hidden="true">·</span>
            <span className={isShortSource ? 'font-medium text-[#F59E0B]' : 'text-[#4ADE80]'}>
              {reviewStatusLabel}
            </span>
          </div>
          <h3 className="mt-1.5 truncate text-base font-semibold text-[#F1F5F9]">
            {asset.sourceTitle}
          </h3>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2.5">
          {/* Mastered vs Raw A/B Comparison Toggle */}
          <div
            role="group"
            aria-label={`${asset.outputFilename} A/B dinleme modu`}
            className="inline-flex h-9 items-center rounded-md border border-[#2B3140] bg-[#0B0D11] p-0.5 text-xs"
          >
            <button
              type="button"
              onClick={() => setAbMode('mastered')}
              className={`rounded px-2.5 py-1 font-medium transition-colors ${
                abMode === 'mastered'
                  ? 'bg-[#D99B38] font-semibold text-[#0B0D11]'
                  : 'text-[#8D97AB] hover:text-[#F1F5F9]'
              }`}
            >
              Mastered
            </button>
            <button
              type="button"
              onClick={() => setAbMode('raw')}
              className={`rounded px-2.5 py-1 font-medium transition-colors ${
                abMode === 'raw'
                  ? 'bg-[#1F2636] font-semibold text-[#F1F5F9]'
                  : 'text-[#8D97AB] hover:text-[#F1F5F9]'
              }`}
            >
              Ham Kaynak
            </button>
          </div>

          <div className="text-right">
            <div className="font-mono-tabular text-sm font-semibold text-[#F1F5F9]">
              {asset.neonAnalysis.score.toFixed(1)}
              <span className="text-xs font-normal text-[#7B869B]">/100</span>
            </div>
            <div className="font-mono-tabular text-[11px] text-[#7B869B]">
              Güven {Math.round(asset.neonAnalysis.confidence * 100)}%
            </div>
          </div>

          <a
            href={downloadUrl}
            download={asset.outputFilename}
            aria-label={`${asset.outputFilename} indir`}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] transition-colors hover:border-[#3E475C] hover:bg-[#1D222E] whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            WAV
          </a>
        </div>
      </div>

      <div className="mt-4">
        <WaveformPlayer
          id={activePlayerId}
          label={abMode === 'mastered' ? `${asset.outputFilename} (Mastered)` : `${asset.sourceTitle} (Ham)`}
          audioUrl={activeUrl}
          peaks={activePeaks}
          durationSec={activeDurationSec}
          activeAudioId={activeAudioId}
          progressRatio={progressRatio}
          onTogglePlay={onTogglePlay}
          onSeek={onSeek}
        />
      </div>

      {/* Explicit Final Preview Telemetry: Effective Peak, Duration, Duplicate, Vocal, KAYNAK_KISA & Decay Cut Warnings */}
      {(isShortSource || hasTailCut || outOfDurationLabel || duplicateWarning || asset.vocalStatus === 'vocal' || asset.vocalStatus === 'possible_vocal' || ((asset.isSoundtrackSlice || asset.originType === 'original_soundtrack') && (!asset.vocalStatus || asset.vocalStatus === 'unknown'))) && (
        <div className="mt-3 flex flex-wrap gap-2 text-xs">
          {duplicateWarning && (
            <div className="inline-flex items-center gap-1.5 rounded border border-[#6E4D1B] bg-[#1C160D] px-2.5 py-1 text-[#FCD34D]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#D99B38]" />
              <span>{duplicateWarning}</span>
            </div>
          )}
          {(asset.vocalStatus === 'vocal' || asset.vocalStatus === 'possible_vocal') && (
            <div className="inline-flex items-center gap-1.5 rounded border border-[#6E4D1B] bg-[#1C160D] px-2.5 py-1 text-[#FCD34D]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#D99B38]" />
              <span>
                {asset.vocalStatus === 'vocal' ? 'Vokalli' : 'Vokal olabilir'}
                {asset.vocalReason ? ` (${asset.vocalReason})` : ''}
              </span>
            </div>
          )}
          {(asset.isSoundtrackSlice || asset.originType === 'original_soundtrack') &&
            (!asset.vocalStatus || asset.vocalStatus === 'unknown') && (
              <div className="inline-flex items-center gap-1.5 rounded border border-[#6E4D1B] bg-[#1C160D] px-2.5 py-1 text-[#E0B36B]">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#D99B38]" />
                <span>vokal durumu bilinmiyor, dinleyerek kontrol et</span>
              </div>
            )}
          {outOfDurationLabel && (
            <div className="inline-flex items-center gap-1.5 rounded border border-[#6E4D1B] bg-[#1C160D] px-2.5 py-1 text-[#FCD34D]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#D99B38]" />
              <span>
                {outOfDurationLabel} (ölçülen {asset.verification.measuredDurationSec.toFixed(2)} s ·
                hedef {eventSpec.minPreferredSec}–{eventSpec.maxPreferredSec} s)
              </span>
            </div>
          )}
          {isShortSource && (
            <div className="inline-flex items-center gap-1.5 rounded border border-[#6E4D1B] bg-[#1C160D] px-2.5 py-1 text-[#FCD34D]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#D99B38]" />
              <span>
                KAYNAK_KISA: Ölçülen süre ({asset.verification.measuredDurationSec.toFixed(2)} s) tasarım alt sınırından kısa.
              </span>
            </div>
          )}
          {hasTailCut && (
            <div className="inline-flex items-center gap-1.5 rounded border border-[#5F2227] bg-[#1C1013] px-2.5 py-1 text-[#FCA5A5]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>
                Decay Kesilmesi Tespit Edildi (son 50 ms: {asset.verification.last50MsDbfs?.toFixed(1) ?? '—'} dBFS).
              </span>
            </div>
          )}
        </div>
      )}

      {asset.selectionRationale && (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#CBD5E1]">
          <span>
            <span className="font-medium text-[#D99B38]">Gerekçe:</span> {asset.selectionRationale}
          </span>
          {asset.scoreBreakdown && (
            <span className="font-mono-tabular text-[11px] text-[#9AA4B8]">
              (Kimlik {asset.scoreBreakdown.identityClass}/30 · İşlev{' '}
              {asset.scoreBreakdown.eventFunction}/25 · Konfor {asset.scoreBreakdown.comfort}/20 ·
              Aile {asset.scoreBreakdown.familyFit}/15 · Teknik {asset.scoreBreakdown.technical}/10 ={' '}
              <strong className="text-[#F1F5F9]">{asset.scoreBreakdown.total}/100</strong>)
            </span>
          )}
        </div>
      )}

      <p className="mt-3.5 text-sm leading-relaxed text-[#B6C0D2]">
        {asset.pass2Review?.reviewReason || asset.neonAnalysis.aestheticReason}
      </p>

      {asset.durationDeviationReason && (
        <p className="mt-2 text-xs text-[#E0B36B]">{asset.durationDeviationReason}</p>
      )}

      {asset.neonAnalysis.referenceMatchWarning && (
        <p className="mt-2 text-xs text-[#E0B36B]">
          Referans uyarısı: {asset.neonAnalysis.referenceMatchWarning}
        </p>
      )}

      {!asset.licenseVerified && (
        <p className="mt-2 text-xs text-[#F59E0B]">
          Hak uyarısı: Bu kaynağın ticari/yeniden kullanım lisansı doğrulanamadı ({asset.licenseInfo}).
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-[#1C202B] pt-3 text-xs text-[#8D97AB]">
        <span className="font-mono-tabular">
          {(asset.verification.sampleRateHz / 1000).toFixed(0)} kHz
        </span>
        <span aria-hidden="true">·</span>
        <span className="font-mono-tabular">{asset.verification.bitDepth}-bit PCM</span>
        <span aria-hidden="true">·</span>
        <span>{channelLabel}</span>
        <span aria-hidden="true">·</span>
        <span className="font-mono-tabular text-[#CBD5E1]">
          Süre {asset.verification.measuredDurationSec.toFixed(2)} s
        </span>
        <span aria-hidden="true">·</span>
        <span className="font-mono-tabular text-[#CBD5E1]">
          Efektif Tepe {asset.verification.peakDbfs.toFixed(1)} dBFS
        </span>
        <span aria-hidden="true">·</span>
        <span className="font-mono-tabular">
          LUFS ~{asset.verification.perceptualLufsApprox.toFixed(1)}
        </span>
        <span aria-hidden="true">·</span>
        <span className="font-mono-tabular">
          Kesit {asset.trimStartSec.toFixed(2)}–{asset.trimEndSec.toFixed(2)} s
        </span>
        <span aria-hidden="true">·</span>
        <span className="font-mono-tabular">
          Fade {asset.appliedFadeInMs}/{asset.appliedFadeOutMs} ms
        </span>
        <span aria-hidden="true">·</span>
        <span className="font-mono-tabular">
          {refStatus === 'VERIFIED_REFERENCE_MATCHED'
            ? `Ref Eşleşti (${asset.neonAnalysis.referenceIds?.join(',')})`
            : 'UNVERIFIED_IDENTITY'}
        </span>
        {asset.sha256 && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular" title={asset.sha256}>
              SHA {asset.sha256.slice(0, 8)}
            </span>
          </>
        )}
        <span aria-hidden="true">·</span>
        <span className="truncate max-w-[220px]" title={`${asset.sourceName} — ${asset.licenseInfo}`}>
          {asset.sourceName} ({asset.licenseInfo})
        </span>
      </div>
    </article>
  );
}
