import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Loader2, Play, RotateCcw, Square, Volume2 } from 'lucide-react';
import {
  EVENT_IMPORTANCE_MASTERING,
  FLOW_PLAYBACK_PROFILES,
  SOUND_EVENT_MAP,
  getScopeEvents, SOUND_EVENTS,
} from '../shared/taxonomy';
import { computeEffectiveClassBalance } from '../shared/rules';
import type {
  CurationScope,
  EventImportanceClass,
  FinalSoundAsset,
  FlowPlaybackProfile,
  GameCode,
  SoundEventId,
} from '../shared/types';

interface InteractionSimulatorProps {
  gameCode: GameCode;
  gameName: string;
  scope: CurationScope;
  finals: FinalSoundAsset[];
  classGainOffsetsDb?: Partial<Record<EventImportanceClass, number>>;
  autoPlayFamilyPreview?: boolean;
  onFamilyPreviewConsumed?: () => void;
  onRefreshState?: () => Promise<void>;
  onNotify?: (notice: { tone: 'info' | 'error' | 'success'; text: string; detail?: string }) => void;
}

interface SimulatorControl {
  id: string;
  label: string;
  eventId: SoundEventId;
  variantIndex?: 1 | 2 | 3;
}

const SIMULATOR_CONTROLS: SimulatorControl[] = [
  { id: 'sim-start-1', label: 'Focus Start 01', eventId: 'start', variantIndex: 1 },
  { id: 'sim-start-2', label: 'Focus Start 02', eventId: 'start', variantIndex: 2 },
  { id: 'sim-start-3', label: 'Focus Start 03', eventId: 'start', variantIndex: 3 },
  { id: 'sim-end-1', label: 'Focus Complete 01', eventId: 'end', variantIndex: 1 },
  { id: 'sim-end-2', label: 'Focus Complete 02', eventId: 'end', variantIndex: 2 },
  { id: 'sim-end-3', label: 'Focus Complete 03', eventId: 'end', variantIndex: 3 },
  { id: 'sim-pause', label: 'Duraklat (Pause)', eventId: 'pause' },
  { id: 'sim-resume', label: 'Devam Et (Resume)', eventId: 'resume' },
  { id: 'sim-break-start', label: 'Mola Başlat', eventId: 'break_start' },
  { id: 'sim-break-end', label: 'Mola Bitir', eventId: 'break_end' },
  { id: 'sim-cycle-complete', label: 'Döngü Tamamlandı', eventId: 'cycle_complete' },
  { id: 'sim-long-break', label: 'Uzun Mola', eventId: 'long_break' },
  { id: 'sim-theme', label: 'Tema Mührü', eventId: 'theme_switch' },
  { id: 'sim-deep', label: 'Derin Odak', eventId: 'deepfocus_enter' },
  { id: 'sim-open', label: 'Panel Aç', eventId: 'ui_open' },
  { id: 'sim-close', label: 'Panel Kapat', eventId: 'ui_close' },
  { id: 'sim-tab', label: 'Sekme Değiştir', eventId: 'ui_tab' },
  { id: 'sim-click', label: 'Buton Tıkla', eventId: 'ui_click' },
  { id: 'sim-select', label: 'Seçim Onayı', eventId: 'ui_select' },
  { id: 'sim-save', label: 'Kaydet', eventId: 'ui_save' },
  { id: 'sim-error', label: 'Hata Uyarısı', eventId: 'error' },
  { id: 'sim-notif', label: 'Yumuşak Bildirim', eventId: 'notification' },
];

for(const event of SOUND_EVENTS){
 if(!SIMULATOR_CONTROLS.some(control=>control.eventId===event.id)){
   SIMULATOR_CONTROLS.push({id:'sim-'+event.id,label:event.labelTr,eventId:event.id});
 }
}
const REALISTIC_SEQUENCE: Array<{ eventId: SoundEventId; labelTr: string; delayMs: number }> = [
  { eventId: 'ui_click', labelTr: 'Buton Tıkı', delayMs: 0 },
  { eventId: 'ui_open', labelTr: 'Panel Açılışı', delayMs: 420 },
  { eventId: 'ui_tab', labelTr: 'Sekme Geçişi', delayMs: 920 },
  { eventId: 'start', labelTr: 'Odak Başlangıcı', delayMs: 1450 },
  { eventId: 'break_start', labelTr: 'Mola Başlangıcı', delayMs: 3600 },
  { eventId: 'end', labelTr: 'Oturum Tamamlandı', delayMs: 5300 },
];

const FAMILY_PREVIEW_SEQUENCE: Array<{ eventId: SoundEventId; labelTr: string; delayMs: number }> = [
  { eventId: 'ui_click', labelTr: 'Tık', delayMs: 0 },
  { eventId: 'ui_open', labelTr: 'Aç', delayMs: 380 },
  { eventId: 'ui_tab', labelTr: 'Sekme', delayMs: 800 },
  { eventId: 'ui_toggle_on', labelTr: 'Toggle Aç', delayMs: 1220 },
  { eventId: 'ui_toggle_off', labelTr: 'Toggle Kapat', delayMs: 1640 },
  { eventId: 'pause', labelTr: 'Duraklat', delayMs: 2150 },
  { eventId: 'resume', labelTr: 'Devam Et', delayMs: 2950 },
  { eventId: 'start', labelTr: 'Start', delayMs: 3750 },
  { eventId: 'break_start', labelTr: 'Mola Başla', delayMs: 5700 },
  { eventId: 'break_end', labelTr: 'Mola Bitir', delayMs: 7000 },
  { eventId: 'end', labelTr: 'End', delayMs: 8300 },
];

const CLASS_ORDER: EventImportanceClass[] = ['micro', 'interaction', 'functional', 'signature'];

export function InteractionSimulator({
  gameCode,
  gameName,
  scope,
  finals,
  classGainOffsetsDb,
  autoPlayFamilyPreview,
  onFamilyPreviewConsumed,
  onRefreshState,
  onNotify,
}: InteractionSimulatorProps) {
  const [profile, setProfile] = useState<FlowPlaybackProfile>('PREMIUM');
  const [toggleState, setToggleState] = useState(true);
  const [sliderValue, setSliderValue] = useState(5);
  const [hoverSfxActive, setHoverSfxActive] = useState(false);

  const [offsetsDb, setOffsetsDb] = useState<Record<EventImportanceClass, number>>({
    micro: classGainOffsetsDb?.micro ?? 0,
    interaction: classGainOffsetsDb?.interaction ?? 0,
    functional: classGainOffsetsDb?.functional ?? 0,
    signature: classGainOffsetsDb?.signature ?? 0,
  });
  const [savingOffsets, setSavingOffsets] = useState(false);
  const [applyingMastering, setApplyingMastering] = useState(false);
  const [offsetFeedback, setOffsetFeedback] = useState<string | null>(null);

  const [sequenceStepIdx, setSequenceStepIdx] = useState<number | null>(null);
  const [activeSequenceMode, setActiveSequenceMode] = useState<'realistic' | 'family' | null>(null);
  const sequenceTimersRef = useRef<number[]>([]);

  const [lastTriggered, setLastTriggered] = useState<{
    eventId: SoundEventId;
    status: 'played' | 'aliased' | 'muted_by_profile' | 'cooldown' | 'missing';
    detail: string;
  } | null>(null);

  const lastPlayedAtRef = useRef<Record<string, number>>({});
  const audioPoolRef = useRef<HTMLAudioElement[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);

  useEffect(() => {
    setOffsetsDb({
      micro: classGainOffsetsDb?.micro ?? 0,
      interaction: classGainOffsetsDb?.interaction ?? 0,
      functional: classGainOffsetsDb?.functional ?? 0,
      signature: classGainOffsetsDb?.signature ?? 0,
    });
  }, [
    gameCode,
    classGainOffsetsDb?.micro,
    classGainOffsetsDb?.interaction,
    classGainOffsetsDb?.functional,
    classGainOffsetsDb?.signature,
  ]);

  const clearSequenceTimers = useCallback(() => {
    for (const id of sequenceTimersRef.current) {
      window.clearTimeout(id);
    }
    sequenceTimersRef.current = [];
    setSequenceStepIdx(null);
    setActiveSequenceMode(null);
  }, []);

  useEffect(() => {
    lastPlayedAtRef.current = {};
    return () => {
      clearSequenceTimers();
      for (const a of audioPoolRef.current) {
        a.pause();
      }
      audioPoolRef.current = [];
    };
  }, [clearSequenceTimers, gameCode]);

  useEffect(() => {
    return () => {
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx && ctx.state !== 'closed') {
        void ctx.close().catch(() => {});
      }
    };
  }, []);

  const finalsByEventAndSlot = useMemo(() => {
    const map = new Map<string, FinalSoundAsset>();
    const byEvent = new Map<SoundEventId, FinalSoundAsset[]>();
    for (const f of finals) {
      const ev: SoundEventId = f.eventId ?? f.category;
      map.set(`${ev}:${f.slotIndex}`, f);
      const list = byEvent.get(ev) ?? [];
      list.push(f);
      byEvent.set(ev, list);
    }
    return { map, byEvent };
  }, [finals]);

  const resolveAssetForEvent = useCallback(
    (
      eventId: SoundEventId,
      variantIndex?: 1 | 2 | 3
    ): { asset: FinalSoundAsset | null; resolvedViaAlias?: SoundEventId } => {
      if (variantIndex) {
        const exact = finalsByEventAndSlot.map.get(`${eventId}:${variantIndex}`);
        if (exact) return { asset: exact };
        if (SOUND_EVENT_MAP[eventId].variantCount>1) return {asset:null};
      }
      const directList = finalsByEventAndSlot.byEvent.get(eventId);
      if (directList && directList.length > 0) {
        return { asset: directList[0] };
      }
      const spec = SOUND_EVENT_MAP[eventId];
      if (spec.fallbackAliasOf) {
        const aliasList = finalsByEventAndSlot.byEvent.get(spec.fallbackAliasOf);
        if (aliasList && aliasList.length > 0) {
          return { asset: aliasList[0], resolvedViaAlias: spec.fallbackAliasOf };
        }
      }
      return { asset: null };
    },
    [finalsByEventAndSlot]
  );

  const playWithLiveClassOffset = useCallback(
    (url: string, eventClass: EventImportanceClass, profileMultiplier: number, bakedGainDb: number) => {
      const targetOffset = offsetsDb[eventClass] ?? 0;
      const baseClassGain = EVENT_IMPORTANCE_MASTERING[eventClass].relativeGainDb;
      // Only apply delta not already baked into the WAV on disk
      const alreadyBakedDelta = bakedGainDb - baseClassGain;
      const liveDeltaDb = targetOffset - alreadyBakedDelta;
      const linearMultiplier = profileMultiplier * Math.pow(10, liveDeltaDb / 20);

      const audio = new Audio(url);
      if (linearMultiplier <= 1.0) {
        audio.volume = Math.max(0.05, Math.min(1, linearMultiplier));
      } else {
        audio.volume = 1;
        // Use Web Audio GainNode when auditioning positive boost (>1.0) cleanly
        try {
          const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (Ctx) {
            const ctx = audioCtxRef.current ?? new Ctx();
            audioCtxRef.current = ctx;
            if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
            const src = ctx.createMediaElementSource(audio);
            const gainNode = ctx.createGain();
            gainNode.gain.value = Math.min(1.45, linearMultiplier);
            src.connect(gainNode);
            gainNode.connect(ctx.destination);
          }
        } catch {
          // Fallback to max volume 1 cleanly
        }
      }
      if (audioPoolRef.current.length >= 6) {
        const evicted = audioPoolRef.current.shift();
        evicted?.pause();
      }
      audioPoolRef.current.push(audio);
      audio.addEventListener(
        'ended',
        () => {
          audioPoolRef.current = audioPoolRef.current.filter((item) => item !== audio);
        },
        { once: true }
      );
      void audio.play().catch(() => {});
    },
    [offsetsDb]
  );

  const triggerEvent = useCallback(
    (eventId: SoundEventId, variantIndex?: 1 | 2 | 3, ignoreCooldown = false) => {
      const spec = SOUND_EVENT_MAP[eventId];
      const profileCfg = FLOW_PLAYBACK_PROFILES[profile];

      if (
        !profileCfg.allowedClasses.includes(spec.importance) ||
        (profileCfg.allowedEventIds && !profileCfg.allowedEventIds.includes(eventId))
      ) {
        setLastTriggered({
          eventId,
          status: 'muted_by_profile',
          detail: `${profileCfg.labelTr} profilinde "${eventId}" olayı sessizdir.`,
        });
        return;
      }
      if (eventId === 'ui_hover' && !profileCfg.hoverEnabled && !hoverSfxActive) {
        setLastTriggered({
          eventId,
          status: 'muted_by_profile',
          detail: 'Hover sesi Flow varsayılanında kapalıdır (Immersive seçin veya açın).',
        });
        return;
      }

      const now = performance.now();
      const lastTime = lastPlayedAtRef.current[eventId] ?? 0;
      if (!ignoreCooldown && now - lastTime < spec.cooldownMs) {
        setLastTriggered({
          eventId,
          status: 'cooldown',
          detail: `${spec.cooldownMs} ms hız sınırı nedeniyle atlandı.`,
        });
        return;
      }

      const { asset, resolvedViaAlias } = resolveAssetForEvent(eventId, variantIndex);
      if (!asset) {
        setLastTriggered({
          eventId,
          status: 'missing',
          detail: `MISSING — ${gameCode}_${eventId}_01.wav henüz üretilmedi.`,
        });
        return;
      }

      lastPlayedAtRef.current[eventId] = now;

      if (spec.polyphonyPolicy === 'exclusive') {
        for (const a of audioPoolRef.current) {
          a.pause();
        }
      }

      const url = `/api/audio/mastered/${asset.gameCode}/${encodeURIComponent(asset.outputFilename)}`;
      const bakedGainDb =
        asset.relativeGainDb ?? EVENT_IMPORTANCE_MASTERING[spec.importance].relativeGainDb;
      playWithLiveClassOffset(url, spec.importance, profileCfg.masterVolumeMultiplier, bakedGainDb);

      const activeBalance = computeEffectiveClassBalance(spec.importance, offsetsDb[spec.importance]);
      const effectivePreviewDb = activeBalance.embeddedGainDb;
      const candidateTag = `${asset.candidateId}${asset.promotedFromReference ? ' · TERFİ' : ''}${
        asset.reviewStatus === 'NEEDS_REVIEW' ? ' · KAYNAK_KISA' : ''
      }`;
      setLastTriggered({
        eventId,
        status: resolvedViaAlias ? 'aliased' : 'played',
        detail: resolvedViaAlias
          ? `${candidateTag} · ${asset.sourceTitle} → ${asset.outputFilename} (alias ← ${resolvedViaAlias}, ${effectivePreviewDb} dB, cooldown ${spec.cooldownMs} ms)`
          : `${candidateTag} · ${asset.sourceTitle} → ${asset.outputFilename} (${effectivePreviewDb} dB, peak ${asset.verification.peakDbfs.toFixed(
              1
            )} dBFS, cooldown ${spec.cooldownMs} ms)`,
      });
    },
    [gameCode, hoverSfxActive, offsetsDb, playWithLiveClassOffset, profile, resolveAssetForEvent]
  );

  const runSequence = useCallback(
    (mode: 'realistic' | 'family') => {
      if (sequenceStepIdx !== null && activeSequenceMode === mode) {
        clearSequenceTimers();
        for (const a of audioPoolRef.current) a.pause();
        return;
      }
      const list = mode === 'family' ? FAMILY_PREVIEW_SEQUENCE : REALISTIC_SEQUENCE;
      clearSequenceTimers();
      setActiveSequenceMode(mode);
      list.forEach((step, idx) => {
        const tid = window.setTimeout(() => {
          setSequenceStepIdx(idx);
          triggerEvent(step.eventId, undefined, true);
          if (idx === list.length - 1) {
            const endTid = window.setTimeout(() => {
              setSequenceStepIdx(null);
              setActiveSequenceMode(null);
            }, 1500);
            sequenceTimersRef.current.push(endTid);
          }
        }, step.delayMs);
        sequenceTimersRef.current.push(tid);
      });
    },
    [activeSequenceMode, clearSequenceTimers, sequenceStepIdx, triggerEvent]
  );

  const handleToggleRealisticSequence = () => runSequence('realistic');
  const handleToggleFamilyPreview = () => runSequence('family');

  useEffect(() => {
    if (autoPlayFamilyPreview && finals.length > 0) {
      runSequence('family');
      onFamilyPreviewConsumed?.();
    }
  }, [autoPlayFamilyPreview, finals.length, onFamilyPreviewConsumed, runSequence]);

  const persistOffsets = async (
    nextOffsets: Record<EventImportanceClass, number>,
    applyToMastered: boolean
  ) => {
    if (applyToMastered) {
      setApplyingMastering(true);
    } else {
      setSavingOffsets(true);
    }
    setOffsetFeedback(null);
    try {
      const res = await fetch(`/api/workspace/${encodeURIComponent(gameCode)}/class-gain-offsets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          offsets: nextOffsets,
          applyToMastered,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sınıf ses ayarı kaydedilemedi.');
      await onRefreshState?.();
      const msg = applyToMastered
        ? `${data.remasteredCount ?? 0} final WAV güncellenmiş sınıf ses dengesiyle yeniden master edildi.`
        : 'Sınıf göreli ses ayarları (±3 dB) kaydedildi.';
      setOffsetFeedback(msg);
      if (applyToMastered) {
        onNotify?.({ tone: 'success', text: msg });
      }
    } catch (err) {
      setOffsetFeedback(err instanceof Error ? err.message : 'Kayıt başarısız.');
    } finally {
      setSavingOffsets(false);
      setApplyingMastering(false);
    }
  };

  const scopeEvents = useMemo(() => getScopeEvents(scope,true), [scope]);
  const readyCount = useMemo(
    () => scopeEvents.filter(ev=>finals.filter(f=>(f.eventId??f.category)===ev.id).length>=ev.variantCount).length,
    [resolveAssetForEvent, scopeEvents]
  );

  return (
    <div className="rounded-lg border border-[#242B3A] bg-[#0E1117] p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#1D2230] pb-3.5">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-[#F1F5F9]">
            <Volume2 className="h-4 w-4 text-[#D99B38]" />
            <span>Oyun İçi Ses Ailesi Simülatörü — {gameName}</span>
          </div>
          <p className="mt-1 text-xs text-[#8D97AB]">
            Tüm butonlar gerçek master yapılmış WAV dosyalarını manifest göreli ses seviyesi, hız
            sınırı (cooldown) ve polifoni kurallarıyla çalar. Kapsam hazırlığı:{' '}
            <span className="font-mono-tabular text-[#E8ECF2]">
              {readyCount}/{scopeEvents.length} olay hazır
            </span>
            .
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={finals.length === 0}
            onClick={handleToggleFamilyPreview}
            className="inline-flex h-8 items-center gap-1.5 rounded border border-[#5B4523] bg-[#1F1A12] px-3 text-xs font-semibold text-[#F1C97A] hover:bg-[#2A2216] disabled:opacity-45 whitespace-nowrap"
          >
            {activeSequenceMode === 'family' && sequenceStepIdx !== null ? (
              <>
                <Square className="h-3 w-3 fill-current" />
                Aile önizlemesini durdur ({sequenceStepIdx + 1}/{FAMILY_PREVIEW_SEQUENCE.length})
              </>
            ) : (
              <>
                <Play className="h-3 w-3 fill-current" />
                Aile önizlemesi
              </>
            )}
          </button>

          <button
            type="button"
            disabled={finals.length === 0}
            onClick={handleToggleRealisticSequence}
            className="inline-flex h-8 items-center gap-1.5 rounded bg-[#D99B38] px-3 text-xs font-semibold text-[#0B0D11] hover:bg-[#E5AE4F] disabled:opacity-45 whitespace-nowrap"
          >
            {activeSequenceMode === 'realistic' && sequenceStepIdx !== null ? (
              <>
                <Square className="h-3 w-3 fill-current" />
                Diziyi Durdur ({sequenceStepIdx + 1}/{REALISTIC_SEQUENCE.length})
              </>
            ) : (
              <>
                <Play className="h-3 w-3 fill-current" />
                Gerçekçi Etkileşim Dizisi Çal
              </>
            )}
          </button>

          <div
            role="group"
            aria-label="Flow çalma profili"
            className="flex items-center gap-1 rounded-md border border-[#212633] bg-[#0B0D11] p-1"
          >
            {(['CALM', 'PREMIUM', 'IMMERSIVE'] as FlowPlaybackProfile[]).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => {
                  setProfile(p);
                  setHoverSfxActive(FLOW_PLAYBACK_PROFILES[p].hoverEnabled);
                }}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  profile === p
                    ? 'bg-[#1F2636] text-[#F1F5F9]'
                    : 'text-[#8D97AB] hover:text-[#E8ECF2]'
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setHoverSfxActive((v) => !v)}
            className={`h-8 rounded border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
              hoverSfxActive
                ? 'border-[#D99B38] bg-[#241E14] text-[#F1C97A]'
                : 'border-[#2B3140] bg-[#141821] text-[#8D97AB]'
            }`}
          >
            Hover SFX: {hoverSfxActive ? 'Açık' : 'Kapalı (Varsayılan)'}
          </button>
        </div>
      </div>

      {/* Live Sequence Timeline */}
      <div className="rounded-md border border-[#212633] bg-[#12151C] px-3.5 py-2.5">
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-[#8D97AB]">
          <span>Gerçekçi Oturum Akışı: Tık → Açılış → Sekme → Start → Mola → End</span>
          <span className="font-mono-tabular">
            {sequenceStepIdx !== null
              ? `Çalınıyor: ${REALISTIC_SEQUENCE[sequenceStepIdx].labelTr}`
              : 'Hazır'}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
          {REALISTIC_SEQUENCE.map((step, idx) => {
            const isCurrent = sequenceStepIdx === idx;
            const hasSound = resolveAssetForEvent(step.eventId).asset !== null;
            return (
              <button
                key={step.eventId}
                type="button"
                onClick={() => triggerEvent(step.eventId, undefined, true)}
                className={`rounded border px-2 py-1 text-left text-[11px] transition-colors ${
                  isCurrent
                    ? 'border-[#D99B38] bg-[#221B11] text-[#F1C97A]'
                    : hasSound
                    ? 'border-[#242B3A] bg-[#0E1117] text-[#CBD5E1] hover:border-[#D99B38]'
                    : 'border-[#1B202C] bg-[#0B0D11] text-[#6B768B]'
                }`}
              >
                <div className="font-mono-tabular font-medium truncate">{step.eventId}</div>
                <div className="truncate text-[10px] opacity-80">{step.labelTr}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Persistent Per-Class Relative Gain Trim (±3 dB) + Apply to Mastering */}
      <div className="rounded-md border border-[#242B3A] bg-[#12151C] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-[#F1F5F9]">
              Sınıf Başına Göreli Ses Dengesi (±3 dB, Kalıcı)
            </h3>
            <p className="text-[11px] text-[#8D97AB]">
              Mikro / etkileşim / işlevsel / imza dengesini kulakla ayarlayın; sonra &quot;Mastering&apos;e Uygula&quot; ile kalıcı WAV&apos;lara işleyin.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={savingOffsets || applyingMastering}
              onClick={() => {
                const reset = { micro: 0, interaction: 0, functional: 0, signature: 0 };
                setOffsetsDb(reset);
                void persistOffsets(reset, false);
              }}
              className="inline-flex h-8 items-center gap-1 rounded border border-[#2B3140] bg-[#161A23] px-2.5 text-xs text-[#CBD5E1] hover:border-[#D99B38] disabled:opacity-45"
            >
              <RotateCcw className="h-3 w-3" />
              Sıfırla
            </button>
            <button
              type="button"
              disabled={savingOffsets || applyingMastering || finals.length === 0}
              onClick={() => void persistOffsets(offsetsDb, true)}
              className="inline-flex h-8 items-center gap-1.5 rounded border border-[#5B4523] bg-[#1F1A12] px-3 text-xs font-semibold text-[#F1C97A] hover:bg-[#2A2216] disabled:opacity-45"
            >
              {applyingMastering ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              Mastering&apos;e Uygula
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {CLASS_ORDER.map((cls) => {
            const spec = EVENT_IMPORTANCE_MASTERING[cls];
            const requested = offsetsDb[cls] ?? 0;
            const bal = computeEffectiveClassBalance(cls, requested);
            const maxSlider = cls === 'signature' ? 0 : 3;
            const isCeilingHit = bal.ceilingLimited || (cls === 'signature' && requested >= 0);
            return (
              <label
                key={cls}
                className={`rounded border px-3 py-2 text-xs space-y-1.5 ${
                  bal.ceilingLimited
                    ? 'border-[#6E4D1B] bg-[#19140B]'
                    : 'border-[#212633] bg-[#0E1117]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#E8ECF2]">{spec.labelTr}</span>
                  <span className="font-mono-tabular text-[11px] text-[#D99B38]">
                    {bal.effectiveClassBalanceDb > 0
                      ? `+${bal.effectiveClassBalanceDb.toFixed(1)}`
                      : bal.effectiveClassBalanceDb.toFixed(1)}{' '}
                    dB ({bal.embeddedGainDb} dB)
                  </span>
                </div>
                <input
                  type="range"
                  aria-label={`${spec.labelTr} göreli ses ayarı`}
                  min={-3}
                  max={maxSlider}
                  step={0.5}
                  value={Math.min(maxSlider, requested)}
                  onChange={(e) => {
                    const nextVal = Math.min(maxSlider, Number(e.target.value));
                    const next = { ...offsetsDb, [cls]: nextVal };
                    setOffsetsDb(next);
                  }}
                  onMouseUp={() => void persistOffsets(offsetsDb, false)}
                  onKeyUp={() => void persistOffsets(offsetsDb, false)}
                  className="w-full accent-[#D99B38]"
                />
                <div className="text-[10px] text-[#8D97AB]">
                  {cls === 'signature'
                    ? 'İmza sınıfı -3.0 dBFS tavanında (yalnızca 0 veya negatif dB).'
                    : 'Aralık: -3.0 .. +3.0 dB'}
                  {bal.ceilingLimited && (
                    <span className="block font-medium text-[#FCD34D]">
                      Tavan sınırı (-3 dBFS): İstenen +{bal.requestedClassBalanceDb.toFixed(1)} dB yerine {bal.effectiveClassBalanceDb.toFixed(1)} dB uygulanır.
                    </span>
                  )}
                  {!bal.ceilingLimited && isCeilingHit && cls === 'signature' && (
                    <span className="block text-[#E0B36B]">
                      Tepe tavanı (0 dB / -3.0 dBFS) sınırında; pozitif artış engellendi.
                    </span>
                  )}
                </div>
              </label>
            );
          })}
        </div>

        {(offsetsDb.signature ?? 0) > 0 && (
          <div className="rounded border border-[#6E4D1B] bg-[#1C160D] px-3 py-2 text-[11px] text-[#FCD34D]">
            Uyarı: İmza sınıfı için istenen +{offsetsDb.signature.toFixed(1)} dB dengesi -3.0 dBFS master tepe tavanını aştığı için WAV’a 0.0 dB olarak uygulanır (effectiveClassBalanceDb: 0, requestedClassBalanceDb: {offsetsDb.signature.toFixed(1)}).
          </div>
        )}

        {offsetFeedback && (
          <div className="text-[11px] text-[#86EFAC]">{offsetFeedback}</div>
        )}
      </div>

      {/* Interactive Toggle & Rate-Limited Slider Controls */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex items-center justify-between gap-3 rounded-md border border-[#212633] bg-[#12151C] px-3.5 py-2.5">
          <div>
            <div className="text-xs font-medium text-[#E8ECF2]">Ayar Anahtarı Testi</div>
            <div className="text-[11px] text-[#7B869B]">
              ui_toggle_on / ui_toggle_off kutuplu mekaniği
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={toggleState}
            onClick={() => {
              const next = !toggleState;
              setToggleState(next);
              triggerEvent(next ? 'ui_toggle_on' : 'ui_toggle_off');
            }}
            className={`h-8 rounded px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
              toggleState
                ? 'bg-[#D99B38] text-[#0B0D11]'
                : 'border border-[#2B3140] bg-[#171C27] text-[#A7B2C6]'
            }`}
          >
            {toggleState ? 'AÇIK (ON)' : 'KAPALI (OFF)'}
          </button>
        </div>

        <div className="flex items-center justify-between gap-4 rounded-md border border-[#212633] bg-[#12151C] px-3.5 py-2.5">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[#E8ECF2]">
              Kaydırıcı Adımı ({sliderValue}/10)
            </div>
            <div className="text-[11px] text-[#7B869B]">ui_slider (40 ms hız sınırlı)</div>
          </div>
          <input
            type="range"
            aria-label="Kaydırıcı simülatörü"
            min={0}
            max={10}
            value={sliderValue}
            onChange={(e) => {
              setSliderValue(Number(e.target.value));
              triggerEvent('ui_slider');
            }}
            className="w-32 accent-[#D99B38]"
          />
        </div>
      </div>

      {/* Main Event Buttons Grid */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-5">
        {SIMULATOR_CONTROLS.map((ctrl) => {
          const { asset, resolvedViaAlias } = resolveAssetForEvent(ctrl.eventId, ctrl.variantIndex);
          const ready = asset !== null;
          return (
            <button
              key={ctrl.id} disabled={!ready}
              type="button"
              title={
                ready
                  ? `${asset.candidateId} · ${asset.sourceTitle} (${asset.outputFilename})`
                  : undefined
              }
              onMouseEnter={() => {
                if (hoverSfxActive && ctrl.id === 'sim-click') {
                  triggerEvent('ui_hover');
                }
              }}
              onClick={() => triggerEvent(ctrl.eventId, ctrl.variantIndex)}
              className={`flex flex-col items-start justify-between rounded border px-3 py-2 text-left transition-colors ${
                ready
                  ? 'border-[#2D3548] bg-[#141923] text-[#F1F5F9] hover:border-[#D99B38] hover:bg-[#191F2C]'
                  : 'border-[#1E232F] bg-[#10131A] text-[#6B768B] hover:border-[#2C3344]'
              }`}
            >
              <span className="text-xs font-medium leading-tight">{ctrl.label}</span>
              {ready ? (
                <span className="font-mono-tabular mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px]">
                  <span
                    className={
                      asset.promotedFromReference ? 'font-semibold text-[#F1C97A]' : 'text-[#CBD5E1]'
                    }
                  >
                    {asset.candidateId}
                  </span>
                  {asset.promotedFromReference && (
                    <span className="text-[#D99B38]">TERFİ</span>
                  )}
                  {asset.reviewStatus === 'NEEDS_REVIEW' && (
                    <span className="text-[#FBBF24]">KISA</span>
                  )}
                  <span className="text-[#8D97AB]">
                    {resolvedViaAlias
                      ? `alias:${resolvedViaAlias}`
                      : `${asset.relativeGainDb ?? 0} dB`}
                  </span>
                </span>
              ) : (
                <span className="font-mono-tabular mt-1 text-[10px]">MISSING</span>
              )}
            </button>
          );
        })}
      </div>

      {lastTriggered && (
        <div className="rounded border border-[#212633] bg-[#0B0D11] px-3.5 py-2 text-xs">
          <span className="font-mono-tabular text-[#D99B38]">{lastTriggered.eventId}</span>
          <span aria-hidden="true" className="mx-2 text-[#4B5567]">
            ·
          </span>
          <span
            className={
              lastTriggered.status === 'played' || lastTriggered.status === 'aliased'
                ? 'text-[#86EFAC]'
                : lastTriggered.status === 'missing'
                ? 'text-[#FCA5A5]'
                : 'text-[#CBD5E1]'
            }
          >
            {lastTriggered.detail}
          </span>
        </div>
      )}
    </div>
  );
}
