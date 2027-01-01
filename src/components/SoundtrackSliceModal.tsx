import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ListMusic,
  Loader2,
  Play,
  Plus,
  Scissors,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { SOUND_EVENT_MAP, SOUND_EVENTS } from '../shared/taxonomy';
import type {
  CandidateAudio,
  FinalSoundAsset,
  GameCode,
  SilenceSliceSuggestion,
  SoundEventId,
} from '../shared/types';

interface SoundtrackSliceModalProps {
  open: boolean;
  gameCode: GameCode;
  candidate: CandidateAudio | null;
  finals: FinalSoundAsset[];
  defaultEventId?: SoundEventId;
  defaultSlot?: 'auto' | 1 | 2 | 3;
  defaultStartSec?: number;
  defaultEndSec?: number;
  onClose: () => void;
  onAssigned: (summaryText: string) => void;
}

interface SavedPreviewRange {
  id: string;
  label: string;
  startSec: number;
  endSec: number;
  fadeInMs: number;
  fadeOutMs: number;
}

type NudgeTarget = 'start' | 'end' | 'move';

const MAX_SLICE_ASSIGN_SEC = 15;

export function SoundtrackSliceModal({
  open,
  gameCode,
  candidate,
  finals,
  defaultEventId = 'start',
  defaultSlot = 'auto',
  defaultStartSec,
  defaultEndSec,
  onClose,
  onAssigned,
}: SoundtrackSliceModalProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const draggingHandleRef = useRef<'start' | 'end' | null>(null);
  const hasManualRangeRef = useRef(false);
  const sequenceStopRef = useRef(false);

  const [selectedEventId, setSelectedEventId] = useState<SoundEventId>(defaultEventId);
  const [slotChoice, setSlotChoice] = useState<'auto' | 1 | 2 | 3>(defaultSlot);
  const [startSec, setStartSec] = useState<number>(0);
  const [endSec, setEndSec] = useState<number>(4);
  const [fadeInMs, setFadeInMs] = useState<number>(10);
  const [fadeOutMs, setFadeOutMs] = useState<number>(75);
  const [preserveNaturalDecay, setPreserveNaturalDecay] = useState<boolean>(true);

  // Waveform Zoom & Viewport Pan + Keyboard Nudge
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [viewStartSec, setViewStartSec] = useState<number>(0);
  const [nudgeTarget, setNudgeTarget] = useState<NudgeTarget>('end');

  // Multi-Range Audition Queue
  const [savedRanges, setSavedRanges] = useState<SavedPreviewRange[]>([]);
  const [playingRangeId, setPlayingRangeId] = useState<string | null>(null);
  const [isSequencePlaying, setIsSequencePlaying] = useState(false);

  const [suggestions, setSuggestions] = useState<SilenceSliceSuggestion[]>([]);
  const [liveDurationSec, setLiveDurationSec] = useState<number | null>(null);
  const [livePeaks, setLivePeaks] = useState<number[] | null>(null);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);
  const [previewProgress, setPreviewProgress] = useState(0);
  const [submittingTargetKey, setSubmittingTargetKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const totalDur = Math.max(
    0.1,
    liveDurationSec ??
      (candidate?.dsp.durationSec && candidate.dsp.durationSec > 0
        ? candidate.dsp.durationSec
        : candidate?.estimatedDurationSec ?? 4)
  );

  const viewSpanSec = useMemo(
    () => Math.max(0.2, totalDur / Math.max(1, zoomLevel)),
    [totalDur, zoomLevel]
  );

  const clampedViewStartSec = useMemo(
    () => Math.max(0, Math.min(Math.max(0, totalDur - viewSpanSec), viewStartSec)),
    [totalDur, viewSpanSec, viewStartSec]
  );

  const clampedViewEndSec = Math.min(totalDur, clampedViewStartSec + viewSpanSec);

  const stopPreviewAudio = useCallback(() => {
    sequenceStopRef.current = true;
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
    }
    setIsPreviewPlaying(false);
    setPlayingRangeId(null);
    setIsSequencePlaying(false);
    setPreviewProgress(0);
  }, []);

  useEffect(() => {
    if (!open || !candidate) return;
    const hasPrefilledRange =
      typeof defaultStartSec === 'number' &&
      Number.isFinite(defaultStartSec) &&
      typeof defaultEndSec === 'number' &&
      Number.isFinite(defaultEndSec) &&
      defaultEndSec > defaultStartSec;
    hasManualRangeRef.current = hasPrefilledRange;
    setLiveDurationSec(null);
    setLivePeaks(null);
    setSelectedEventId(defaultEventId);
    setSlotChoice(defaultSlot);
    setZoomLevel(1);
    setViewStartSec(0);
    setSavedRanges([]);
    setErrorMsg(null);
    const seedDur = Math.max(
      0.1,
      candidate.dsp.durationSec > 0 ? candidate.dsp.durationSec : candidate.estimatedDurationSec ?? 4
    );
    if (hasPrefilledRange) {
      setStartSec(Number(Math.max(0, defaultStartSec!).toFixed(2)));
      setEndSec(Number(Math.min(seedDur, defaultEndSec!).toFixed(2)));
      return;
    }
    const initialStart = Math.max(0, Math.min(seedDur - 0.1, candidate.dsp.activeStartSec || 0));
    const targetSpan = Math.min(
      seedDur - initialStart,
      SOUND_EVENT_MAP[defaultEventId].maxPreferredSec
    );
    setStartSec(Number(initialStart.toFixed(2)));
    setEndSec(Number(Math.min(seedDur, initialStart + Math.max(0.25, targetSpan)).toFixed(2)));
  }, [open, candidate?.id, defaultEventId, defaultSlot, defaultStartSec, defaultEndSec]);

  // Keep viewport centered smoothly when zoom changes
  const handleZoomChange = useCallback(
    (nextZoom: number) => {
      const clampedZoom = Math.max(1, Math.min(16, nextZoom));
      setZoomLevel(clampedZoom);
      if (clampedZoom <= 1) {
        setViewStartSec(0);
        return;
      }
      const nextSpan = totalDur / clampedZoom;
      const sliceMid = (startSec + endSec) / 2;
      const nextStart = Math.max(0, Math.min(totalDur - nextSpan, sliceMid - nextSpan / 2));
      setViewStartSec(Number(nextStart.toFixed(2)));
    },
    [endSec, startSec, totalDur]
  );

  const applyNudge = useCallback(
    (deltaSec: number, targetOverride?: NudgeTarget) => {
      const target = targetOverride ?? nudgeTarget;
      hasManualRangeRef.current = true;
      stopPreviewAudio();

      if (target === 'start') {
        setStartSec((prev) =>
          Number(Math.max(0, Math.min(endSec - 0.05, prev + deltaSec)).toFixed(2))
        );
      } else if (target === 'end') {
        setEndSec((prev) =>
          Number(Math.min(totalDur, Math.max(startSec + 0.05, prev + deltaSec)).toFixed(2))
        );
      } else {
        const span = Math.max(0.05, endSec - startSec);
        const nextStart = Math.max(0, Math.min(totalDur - span, startSec + deltaSec));
        setStartSec(Number(nextStart.toFixed(2)));
        setEndSec(Number(Math.min(totalDur, nextStart + span).toFixed(2)));
      }
    },
    [endSec, nudgeTarget, startSec, stopPreviewAudio, totalDur]
  );

  const getEventSlotInfo = (evId: SoundEventId) => {
    const spec = SOUND_EVENT_MAP[evId];
    const occupiedMap = new Map<number, FinalSoundAsset>();
    for (const f of finals) {
      if ((f.eventId ?? f.category) === evId) {
        occupiedMap.set(f.slotIndex, f);
      }
    }
    let nextAutoSlot: number = spec.variantCount;
    for (let s = 1; s <= spec.variantCount; s++) {
      if (!occupiedMap.has(s)) {
        nextAutoSlot = s;
        break;
      }
    }
    const resolved =
      spec.variantCount <= 1
        ? 1
        : slotChoice === 'auto'
        ? nextAutoSlot
        : Math.min(spec.variantCount, slotChoice);
    const payload: 'auto' | 1 | 2 | 3 =
      spec.variantCount <= 1 ? 1 : slotChoice === 'auto' ? 'auto' : (resolved as 1 | 2 | 3);

    return {
      variantCount: spec.variantCount,
      occupiedMap,
      occupiedCount: occupiedMap.size,
      nextAutoSlot,
      resolved,
      payload,
    };
  };

  const startSlotInfo = getEventSlotInfo('start');
  const endSlotInfo = getEventSlotInfo('end');
  const appWelcomeSlotInfo = getEventSlotInfo('app_welcome');
  const selectedSlotInfo = getEventSlotInfo(selectedEventId);

  useEffect(() => {
    if (!open || !candidate) return;
    let active = true;
    setLoadingSuggestions(true);
    fetch(
      `/api/audio/candidate/${encodeURIComponent(gameCode)}/${encodeURIComponent(
        candidate.id
      )}/slice-suggestions?eventId=${encodeURIComponent(selectedEventId)}`
    )
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Öneriler alınamadı.'))))
      .then((data) => {
        if (!active) return;
        const list = Array.isArray(data.suggestions)
          ? (data.suggestions as SilenceSliceSuggestion[])
          : [];
        setSuggestions(list);
        if (
          typeof data.durationSec === 'number' &&
          Number.isFinite(data.durationSec) &&
          data.durationSec > 0
        ) {
          setLiveDurationSec(data.durationSec);
          if (!hasManualRangeRef.current && list.length > 0) {
            setStartSec(list[0].startSec);
            setEndSec(list[0].endSec);
          } else if (!hasManualRangeRef.current) {
            const span = Math.min(data.durationSec, SOUND_EVENT_MAP[selectedEventId].maxPreferredSec);
            setStartSec(0);
            setEndSec(Number(Math.max(0.25, span).toFixed(2)));
          }
        }
        if (Array.isArray(data.peaks) && data.peaks.length > 0) {
          setLivePeaks(data.peaks as number[]);
        }
      })
      .catch((err) => {
        if (active) {
          setSuggestions([]);
          if (err instanceof Error && err.message) {
            setErrorMsg(err.message);
          }
        }
      })
      .finally(() => {
        if (active) setLoadingSuggestions(false);
      });

    return () => {
      active = false;
    };
  }, [open, gameCode, candidate?.id, selectedEventId]);

  useEffect(() => {
    if (!open) {
      stopPreviewAudio();
    }
  }, [open, stopPreviewAudio]);

  useEffect(() => {
    return () => {
      previewAudioRef.current?.pause();
    };
  }, []);

  const playSliceRange = useCallback(
    (
      range: {
        startSec: number;
        endSec: number;
        fadeInMs: number;
        fadeOutMs: number;
      },
      rangeId: string | null = 'current'
    ) => {
      if (!candidate) return Promise.resolve();
      const audio = previewAudioRef.current ?? new Audio();
      previewAudioRef.current = audio;

      const previewUrl = `/api/audio/candidate/${encodeURIComponent(gameCode)}/${encodeURIComponent(
        candidate.id
      )}/slice-preview?startSec=${range.startSec.toFixed(3)}&endSec=${range.endSec.toFixed(
        3
      )}&fadeInMs=${range.fadeInMs}&fadeOutMs=${range.fadeOutMs}&t=${Date.now()}`;

      return new Promise<void>((resolve) => {
        audio.ontimeupdate = () => {
          if (audio.duration && Number.isFinite(audio.duration)) {
            setPreviewProgress(audio.currentTime / audio.duration);
          }
        };
        audio.onended = () => {
          setIsPreviewPlaying(false);
          setPlayingRangeId(null);
          setPreviewProgress(0);
          resolve();
        };
        audio.onerror = () => {
          setIsPreviewPlaying(false);
          setPlayingRangeId(null);
          setPreviewProgress(0);
          resolve();
        };

        audio.pause();
        audio.src = previewUrl;
        audio.currentTime = 0;
        setIsPreviewPlaying(true);
        setPlayingRangeId(rangeId);
        setPreviewProgress(0);
        void audio.play().catch(() => {
          setIsPreviewPlaying(false);
          setPlayingRangeId(null);
          resolve();
        });
      });
    },
    [candidate, gameCode]
  );

  // Keyboard Nudge Shortcuts inside Modal (ArrowLeft/Right + Shift coarse + Alt fine + 1/2/3 + Space)
  useEffect(() => {
    if (!open || !candidate) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        stopPreviewAudio();
        onClose();
        return;
      }

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === '1') {
        setNudgeTarget('start');
      } else if (e.key === '2') {
        setNudgeTarget('end');
      } else if (e.key === '3') {
        setNudgeTarget('move');
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const step = e.altKey ? 0.02 : e.shiftKey ? 0.5 : 0.1;
        applyNudge(e.key === 'ArrowRight' ? step : -step);
      } else if (e.code === 'Space') {
        e.preventDefault();
        if (isPreviewPlaying) {
          stopPreviewAudio();
        } else {
          sequenceStopRef.current = false;
          void playSliceRange({ startSec, endSec, fadeInMs, fadeOutMs }, 'current');
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    applyNudge,
    candidate,
    endSec,
    fadeInMs,
    fadeOutMs,
    isPreviewPlaying,
    onClose,
    open,
    playSliceRange,
    startSec,
    stopPreviewAudio,
  ]);

  // Draw zoomed waveform + draggable [startSec, endSec] handles
  useEffect(() => {
    if (!open || !candidate) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 620;
    const height = canvas.clientHeight || 96;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.scale(dpr, dpr);

    ctx.clearRect(0, 0, width, height);

    const visibleSpan = Math.max(0.1, clampedViewEndSec - clampedViewStartSec);
    const toCanvasX = (sec: number) => ((sec - clampedViewStartSec) / visibleSpan) * width;

    const startX = toCanvasX(startSec);
    const endX = toCanvasX(endSec);

    const visibleStartX = Math.max(0, Math.min(width, startX));
    const visibleEndX = Math.max(0, Math.min(width, endX));
    if (visibleEndX > visibleStartX) {
      ctx.fillStyle = 'rgba(217, 155, 56, 0.16)';
      ctx.fillRect(visibleStartX, 0, Math.max(2, visibleEndX - visibleStartX), height);
    }

    const rawBars = livePeaks && livePeaks.length > 0 ? livePeaks : candidate.dsp.waveformPeaks;
    const bars = rawBars.length > 0 ? rawBars : Array.from({ length: 64 }, () => 0.2);

    const startIdx = Math.max(0, Math.floor((clampedViewStartSec / totalDur) * bars.length));
    const endIdx = Math.min(
      bars.length,
      Math.max(startIdx + 1, Math.ceil((clampedViewEndSec / totalDur) * bars.length))
    );
    const sliceBars = bars.slice(startIdx, endIdx);

    const gap = sliceBars.length > 48 ? 2 : 3;
    const barWidth = Math.max(2, (width - gap * Math.max(0, sliceBars.length - 1)) / Math.max(1, sliceBars.length));
    const centerY = height / 2;

    for (let i = 0; i < sliceBars.length; i++) {
      const amp = Math.max(0.08, Math.min(1, sliceBars[i]));
      const barH = amp * (height - 14);
      const x = i * (barWidth + gap);
      const y = centerY - barH / 2;
      const barSec =
        clampedViewStartSec + ((i + 0.5) / Math.max(1, sliceBars.length)) * visibleSpan;
      const inSlice = barSec >= startSec && barSec <= endSec;
      ctx.fillStyle = inSlice ? '#D99B38' : '#31394C';
      ctx.fillRect(x, y, barWidth, barH);
    }

    // Active end (-50 dBFS tail boundary) marker when visible on discrete tracks
    const activeEnd = candidate.dsp.activeEndSec;
    if (
      activeEnd > 0 &&
      activeEnd < totalDur &&
      activeEnd >= clampedViewStartSec &&
      activeEnd <= clampedViewEndSec
    ) {
      const tailX = toCanvasX(activeEnd);
      ctx.strokeStyle = 'rgba(96, 165, 250, 0.7)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(tailX, 0);
      ctx.lineTo(tailX, height);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (startX >= -4 && startX <= width + 4) {
      ctx.fillStyle = '#4ADE80';
      ctx.fillRect(Math.max(0, Math.min(width - 2, startX - 1)), 0, 2.5, height);
    }
    if (endX >= -4 && endX <= width + 4) {
      ctx.fillStyle = '#F59E0B';
      ctx.fillRect(Math.max(0, Math.min(width - 2, endX - 1)), 0, 2.5, height);
    }

    if (isPreviewPlaying && previewProgress > 0 && playingRangeId === 'current') {
      const playX = startX + previewProgress * Math.max(0, endX - startX);
      if (playX >= 0 && playX <= width) {
        ctx.fillStyle = '#F8FAFC';
        ctx.fillRect(playX, 0, 1.5, height);
      }
    }
  }, [
    open,
    candidate,
    startSec,
    endSec,
    totalDur,
    clampedViewStartSec,
    clampedViewEndSec,
    isPreviewPlaying,
    previewProgress,
    playingRangeId,
    livePeaks,
  ]);

  const updateHandleFromClientX = (clientX: number, which: 'start' | 'end') => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0) return;
    hasManualRangeRef.current = true;
    stopPreviewAudio();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const sec = Number((clampedViewStartSec + ratio * (clampedViewEndSec - clampedViewStartSec)).toFixed(2));
    if (which === 'start') {
      setStartSec(Math.min(sec, Math.max(0, endSec - 0.1)));
    } else {
      setEndSec(Math.max(sec, Math.min(totalDur, startSec + 0.1)));
    }
  };

  const handleCanvasPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const clickSec = clampedViewStartSec + ratio * (clampedViewEndSec - clampedViewStartSec);
    const which = Math.abs(clickSec - startSec) <= Math.abs(clickSec - endSec) ? 'start' : 'end';
    draggingHandleRef.current = which;
    setNudgeTarget(which);
    event.currentTarget.setPointerCapture(event.pointerId);
    updateHandleFromClientX(event.clientX, which);
  };

  const handleCanvasPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draggingHandleRef.current) return;
    updateHandleFromClientX(event.clientX, draggingHandleRef.current);
  };

  const handleCanvasPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (draggingHandleRef.current) {
      draggingHandleRef.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
  };

  const sliceDuration = useMemo(
    () => Math.max(0.05, Number((endSec - startSec).toFixed(2))),
    [startSec, endSec]
  );

  const exceedsHardLimit = sliceDuration > MAX_SLICE_ASSIGN_SEC;

  // Natural decay (-50 dBFS) live indicator assessment
  const decayTailStatus = useMemo(() => {
    if (!candidate) {
      return { tone: 'ok' as const, text: '−50 dBFS doğal decay kuyruğu korunuyor' };
    }
    const activeEnd = candidate.dsp.activeEndSec;
    const isDiscrete = totalDur <= 12 || (activeEnd > 0 && activeEnd < totalDur - 0.3);
    if (!preserveNaturalDecay) {
      return {
        tone: 'warn' as const,
        text: 'Uyarı: Doğal decay koruması kapalı — kuyruk kesilme riski var.',
      };
    }
    if (isDiscrete && activeEnd > startSec + 0.1 && endSec < activeEnd - 0.15) {
      return {
        tone: 'info' as const,
        text: `−50 dBFS doğal kuyruk ${activeEnd.toFixed(
          2
        )} s'de bitiyor (kesit: ${endSec.toFixed(2)} s). Kuyruk koruma aktif: mastering sırasında −50 dBFS sonu korunacak.`,
      };
    }
    return {
      tone: 'ok' as const,
      text: `−50 dBFS doğal decay kuyruğu korunuyor (aktif kuyruk sınırı ${activeEnd.toFixed(2)} s).`,
    };
  }, [candidate, endSec, preserveNaturalDecay, startSec, totalDur]);

  if (!open || !candidate) return null;

  const isClassC =
    candidate.sourceClass === 'C' || candidate.originType === 'original_soundtrack';

  const handleTogglePreview = () => {
    if (isPreviewPlaying && playingRangeId === 'current') {
      stopPreviewAudio();
      return;
    }
    sequenceStopRef.current = false;
    void playSliceRange({ startSec, endSec, fadeInMs, fadeOutMs }, 'current');
  };

  const handleAddRangeToQueue = () => {
    if (savedRanges.length >= 4) return;
    const newItem: SavedPreviewRange = {
      id: `rng_${Date.now()}_${savedRanges.length + 1}`,
      label: `Kesit #${savedRanges.length + 1}`,
      startSec,
      endSec,
      fadeInMs,
      fadeOutMs,
    };
    setSavedRanges((prev) => [...prev, newItem]);
  };

  const handlePlayAllQueuedRanges = async () => {
    if (savedRanges.length === 0) return;
    if (isSequencePlaying) {
      stopPreviewAudio();
      return;
    }
    sequenceStopRef.current = false;
    setIsSequencePlaying(true);
    for (const r of savedRanges) {
      if (sequenceStopRef.current) break;
      await playSliceRange(r, r.id);
      if (sequenceStopRef.current) break;
      await new Promise((res) => setTimeout(res, 220));
    }
    setIsSequencePlaying(false);
    setPlayingRangeId(null);
  };

  const handleAssignSlice = async (
    targetEventId: SoundEventId,
    explicitSlotOverride?: 1 | 2 | 3,
    rangeOverride?: SavedPreviewRange
  ) => {
    const useStart = rangeOverride ? rangeOverride.startSec : startSec;
    const useEnd = rangeOverride ? rangeOverride.endSec : endSec;
    const useFadeIn = rangeOverride ? rangeOverride.fadeInMs : fadeInMs;
    const useFadeOut = rangeOverride ? rangeOverride.fadeOutMs : fadeOutMs;
    const dur = useEnd - useStart;

    if (dur > MAX_SLICE_ASSIGN_SEC) {
      setErrorMsg(
        `Kesit süresi (${dur.toFixed(2)} s) 15.0 sn azami sınırını aşıyor. Lütfen kesiti kısaltın.`
      );
      return;
    }

    setErrorMsg(null);
    const slotInfo = getEventSlotInfo(targetEventId);
    const payloadSlot: 'auto' | 1 | 2 | 3 =
      explicitSlotOverride !== undefined
        ? slotInfo.variantCount > 1
          ? (Math.min(slotInfo.variantCount, explicitSlotOverride) as 1 | 2 | 3)
          : 1
        : slotInfo.payload;
    const submitKey = `${targetEventId}:${payloadSlot}`;
    setSubmittingTargetKey(submitKey);
    try {
      const res = await fetch(
        `/api/themes/${encodeURIComponent(gameCode)}/candidates/${encodeURIComponent(
          candidate.id
        )}/assign-soundtrack-slice`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            eventId: targetEventId,
            variantIndex: payloadSlot,
            startSec: useStart,
            endSec: useEnd,
            fadeInMs: useFadeIn,
            fadeOutMs: useFadeOut,
            preserveNaturalDecay,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Kesit olaya atanamadı.');
      }
      onAssigned(
        `${candidate.id} (${useStart.toFixed(2)}–${useEnd.toFixed(2)} s) → ${
          data.asset?.outputFilename ?? targetEventId
        } olarak master edildi.${
          isClassC ? ' (personalUseOnly: true · [soundtrack])' : ''
        }`
      );
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Atama sırasında hata oluştu.');
    } finally {
      setSubmittingTargetKey(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="slice-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-lg border border-[#2A3142] bg-[#12151C] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#D99B38]">
              <Scissors className="h-3.5 w-3.5" />
              <span>Soundtrack Parça Seçici</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular">{candidate.id}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular text-[#9AA4B8]">
                Toplam {totalDur.toFixed(2)} s · {(candidate.sourceFormat ?? 'audio').toUpperCase()}
              </span>
            </div>
            <h2 id="slice-modal-title" className="mt-1 truncate text-lg font-semibold text-[#F1F5F9]">
              {candidate.sourceTitle}
            </h2>
            <p className="mt-0.5 text-xs text-[#8D97AB]">
              {isClassC
                ? 'Sınıf C OST kesiti: personalUseOnly: true olarak işaretlenir ve CREDITS/manifest çıktısına [soundtrack] etiketiyle yazılır.'
                : `${candidate.sourceName} · ${candidate.sourceReliabilityLabel ?? candidate.licenseInfo}`}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Parça seçiciyi kapat"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[#8D97AB] hover:bg-[#1C212E] hover:text-[#F1F5F9]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Interactive Zoomable Waveform Selection */}
        <div className="mt-5 rounded-md border border-[#242B3A] bg-[#0B0D11] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#9AA4B8]">
            <span>
              Dalga formunda <span className="text-[#4ADE80]">Başlangıç</span> /{' '}
              <span className="text-[#F59E0B]">Bitiş</span> sürükleyin (mavi kesik çizgi: −50 dBFS sonu).
            </span>
            <span
              className={`font-mono-tabular font-medium ${
                exceedsHardLimit ? 'text-[#FCA5A5]' : 'text-[#D99B38]'
              }`}
            >
              Seçili Kesit: {startSec.toFixed(2)} – {endSec.toFixed(2)} s ({sliceDuration.toFixed(2)} s)
              {exceedsHardLimit ? ' · >15 sn atanamaz' : ''}
            </span>
          </div>

          {/* Zoom & Pan Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-[#1B202C] bg-[#0E1117] px-3 py-1.5 text-[11px]">
            <div className="flex items-center gap-1.5">
              <span className="text-[#8D97AB]">Yakınlaştır:</span>
              {([1, 2, 4, 8, 16] as const).map((z) => (
                <button
                  key={z}
                  type="button"
                  onClick={() => handleZoomChange(z)}
                  className={`font-mono-tabular rounded px-2 py-0.5 transition-colors ${
                    zoomLevel === z
                      ? 'bg-[#D99B38] font-semibold text-[#0B0D11]'
                      : 'bg-[#161A23] text-[#CBD5E1] hover:bg-[#1F2533]'
                  }`}
                >
                  {z}×
                </button>
              ))}
              <button
                type="button"
                aria-label="Uzaklaştır"
                disabled={zoomLevel <= 1}
                onClick={() => handleZoomChange(Math.max(1, zoomLevel / 2))}
                className="ml-1 inline-flex h-6 w-6 items-center justify-center rounded border border-[#2B3140] text-[#9AA4B8] hover:text-[#F1F5F9] disabled:opacity-40"
              >
                <ZoomOut className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label="Yakınlaştır"
                disabled={zoomLevel >= 16}
                onClick={() => handleZoomChange(Math.min(16, zoomLevel * 2))}
                className="inline-flex h-6 w-6 items-center justify-center rounded border border-[#2B3140] text-[#9AA4B8] hover:text-[#F1F5F9] disabled:opacity-40"
              >
                <ZoomIn className="h-3 w-3" />
              </button>
            </div>

            {zoomLevel > 1 && (
              <div className="flex flex-1 min-w-[180px] items-center gap-2">
                <span className="font-mono-tabular text-[#7B869B] whitespace-nowrap">
                  Görünüm: {clampedViewStartSec.toFixed(1)}–{clampedViewEndSec.toFixed(1)} s
                </span>
                <input
                  type="range"
                  aria-label="Dalga formu görünüm kaydırma"
                  min={0}
                  max={Math.max(0, totalDur - viewSpanSec)}
                  step={0.05}
                  value={clampedViewStartSec}
                  onChange={(e) => setViewStartSec(Number(e.target.value))}
                  className="w-full accent-[#D99B38]"
                />
              </div>
            )}
          </div>

          <canvas
            ref={canvasRef}
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerUp}
            className="h-24 w-full cursor-ew-resize touch-none rounded border border-[#1B202C] bg-[#0E1117]"
            aria-label="Soundtrack kesit dalga formu"
          />

          {/* Keyboard & Button Nudge Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#1B202C] bg-[#0E1117] px-3 py-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[#8D97AB]">İnce Ayar (←/→):</span>
              {(
                [
                  ['start', 'Başlangıç [1]'],
                  ['end', 'Bitiş [2]'],
                  ['move', 'Aralığı Taşı [3]'],
                ] as Array<[NudgeTarget, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setNudgeTarget(key)}
                  className={`rounded border px-2 py-0.5 transition-colors ${
                    nudgeTarget === key
                      ? 'border-[#D99B38] bg-[#221B11] text-[#F1C97A]'
                      : 'border-[#242B3A] bg-[#141822] text-[#9AA4B8] hover:text-[#F1F5F9]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="font-mono-tabular flex flex-wrap items-center gap-1">
              {([-0.5, -0.1, -0.02, 0.02, 0.1, 0.5] as const).map((delta) => (
                <button
                  key={delta}
                  type="button"
                  onClick={() => applyNudge(delta)}
                  className="rounded border border-[#2B3140] bg-[#141822] px-2 py-0.5 text-[#CBD5E1] hover:border-[#D99B38]"
                >
                  {delta > 0 ? `+${delta}` : delta}s
                </button>
              ))}
              <span className="ml-1 hidden text-[10px] text-[#6B768B] sm:inline">
                Alt+←/→ (0.02s) · Shift (0.5s) · Space oynat
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label className="text-xs text-[#9AA4B8]">
              <span className="block text-[11px] text-[#4ADE80]">Başlangıç (sn)</span>
              <input
                type="number"
                step="0.02"
                min={0}
                max={Math.max(0, endSec - 0.05)}
                value={startSec}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (Number.isFinite(val)) {
                    hasManualRangeRef.current = true;
                    stopPreviewAudio();
                    setStartSec(Math.max(0, Math.min(val, endSec - 0.05)));
                  }
                }}
                className="font-mono-tabular mt-1 h-9 w-full rounded border border-[#2B3140] bg-[#121620] px-2.5 text-xs text-[#E8ECF2] focus:border-[#D99B38] focus:outline-none"
              />
            </label>

            <label className="text-xs text-[#9AA4B8]">
              <span className="block text-[11px] text-[#F59E0B]">Bitiş (sn)</span>
              <input
                type="number"
                step="0.02"
                min={Math.min(totalDur, startSec + 0.05)}
                max={totalDur}
                value={endSec}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (Number.isFinite(val)) {
                    hasManualRangeRef.current = true;
                    stopPreviewAudio();
                    setEndSec(Math.min(totalDur, Math.max(val, startSec + 0.05)));
                  }
                }}
                className="font-mono-tabular mt-1 h-9 w-full rounded border border-[#2B3140] bg-[#121620] px-2.5 text-xs text-[#E8ECF2] focus:border-[#D99B38] focus:outline-none"
              />
            </label>

            <label className="text-xs text-[#9AA4B8]">
              <span className="block text-[11px]">Fade-In (ms)</span>
              <input
                type="number"
                step="2"
                min={0}
                max={500}
                value={fadeInMs}
                onChange={(e) => {
                  stopPreviewAudio();
                  setFadeInMs(Math.max(0, Math.min(500, Number(e.target.value) || 0)));
                }}
                className="font-mono-tabular mt-1 h-9 w-full rounded border border-[#2B3140] bg-[#121620] px-2.5 text-xs text-[#E8ECF2] focus:border-[#D99B38] focus:outline-none"
              />
            </label>

            <label className="text-xs text-[#9AA4B8]">
              <span className="block text-[11px]">Fade-Out (ms)</span>
              <input
                type="number"
                step="10"
                min={5}
                max={1500}
                value={fadeOutMs}
                onChange={(e) => {
                  stopPreviewAudio();
                  setFadeOutMs(Math.max(5, Math.min(1500, Number(e.target.value) || 60)));
                }}
                className="font-mono-tabular mt-1 h-9 w-full rounded border border-[#2B3140] bg-[#121620] px-2.5 text-xs text-[#E8ECF2] focus:border-[#D99B38] focus:outline-none"
              />
            </label>
          </div>

          {/* Natural Decay -50 dBFS Indicator & Preview Actions */}
          <div className="space-y-2.5 border-t border-[#1C212E] pt-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#CBD5E1]">
                <input
                  type="checkbox"
                  checked={preserveNaturalDecay}
                  onChange={(e) => setPreserveNaturalDecay(e.target.checked)}
                  className="h-4 w-4 accent-[#D99B38]"
                />
                Doğal decay&apos;i koru (−50 dBFS kuyruk)
              </label>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={savedRanges.length >= 4 || exceedsHardLimit}
                  onClick={handleAddRangeToQueue}
                  className="inline-flex h-9 items-center gap-1 rounded-md border border-[#2B3140] bg-[#141822] px-3 text-xs font-medium text-[#CBD5E1] hover:border-[#D99B38] disabled:opacity-40 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Kuyruğa Ekle ({savedRanges.length}/4)
                </button>

                <button
                  type="button"
                  onClick={handleTogglePreview}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#5B4523] bg-[#1F1A12] px-3.5 text-xs font-medium text-[#F1C97A] hover:bg-[#2A2216] whitespace-nowrap shrink-0"
                >
                  {isPreviewPlaying && playingRangeId === 'current' ? (
                    <>
                      <Square className="h-3.5 w-3.5 fill-current" />
                      Önizlemeyi Durdur
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5 fill-current" />
                      Kesiti Önizle ({sliceDuration.toFixed(2)} s)
                    </>
                  )}
                </button>
              </div>
            </div>

            <div
              className={`flex items-center gap-2 rounded border px-3 py-1.5 text-[11px] ${
                decayTailStatus.tone === 'ok'
                  ? 'border-[#1E4631] bg-[#0F1A14] text-[#86EFAC]'
                  : decayTailStatus.tone === 'warn'
                  ? 'border-[#5F2227] bg-[#1C1013] text-[#FCA5A5]'
                  : 'border-[#2B3C5C] bg-[#0F1624] text-[#93C5FD]'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span>{decayTailStatus.text}</span>
            </div>
          </div>
        </div>

        {/* Multi-Range Audition Queue */}
        {savedRanges.length > 0 && (
          <div className="mt-4 rounded-md border border-[#3E321D] bg-[#15120D] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1C97A]">
                <ListMusic className="h-3.5 w-3.5" />
                <span>Çoklu Aralık Önizleme Kuyruğu ({savedRanges.length}/4)</span>
              </div>
              <button
                type="button"
                onClick={() => void handlePlayAllQueuedRanges()}
                className="inline-flex h-7 items-center gap-1.5 rounded border border-[#5B4523] bg-[#1F1A12] px-2.5 text-[11px] font-medium text-[#F1C97A] hover:bg-[#2A2216]"
              >
                {isSequencePlaying ? (
                  <>
                    <Square className="h-3 w-3 fill-current" />
                    Diziyi Durdur
                  </>
                ) : (
                  <>
                    <Play className="h-3 w-3 fill-current" />
                    Tümünü Sırayla Dinle
                  </>
                )}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {savedRanges.map((r) => {
                const dur = r.endSec - r.startSec;
                const isThisPlaying = isPreviewPlaying && playingRangeId === r.id;
                return (
                  <div
                    key={r.id}
                    className={`flex items-center justify-between gap-2 rounded border px-3 py-2 text-xs ${
                      isThisPlaying
                        ? 'border-[#D99B38] bg-[#221B11]'
                        : 'border-[#2B2418] bg-[#0E1117]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-mono-tabular font-medium text-[#F1F5F9]">
                        {r.label} · {r.startSec.toFixed(2)}–{r.endSec.toFixed(2)} s ({dur.toFixed(2)} s)
                      </div>
                      <div className="font-mono-tabular text-[10px] text-[#8D97AB]">
                        Fade {r.fadeInMs}/{r.fadeOutMs} ms
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        aria-label={`${r.label} önizle`}
                        onClick={() => {
                          if (isThisPlaying) {
                            stopPreviewAudio();
                          } else {
                            sequenceStopRef.current = false;
                            void playSliceRange(r, r.id);
                          }
                        }}
                        className="flex h-7 w-7 items-center justify-center rounded border border-[#2B3140] bg-[#161A23] text-[#F1C97A] hover:border-[#D99B38]"
                      >
                        {isThisPlaying ? (
                          <Square className="h-3 w-3 fill-current" />
                        ) : (
                          <Play className="h-3 w-3 fill-current" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          hasManualRangeRef.current = true;
                          stopPreviewAudio();
                          setStartSec(r.startSec);
                          setEndSec(r.endSec);
                          setFadeInMs(r.fadeInMs);
                          setFadeOutMs(r.fadeOutMs);
                        }}
                        className="h-7 rounded border border-[#2B3140] bg-[#161A23] px-2 text-[11px] text-[#CBD5E1] hover:border-[#D99B38]"
                      >
                        Yükle
                      </button>
                      <button
                        type="button"
                        aria-label={`${r.label} sil`}
                        onClick={() =>
                          setSavedRanges((prev) => prev.filter((item) => item.id !== r.id))
                        }
                        className="flex h-7 w-7 items-center justify-center rounded text-[#7B869B] hover:text-[#FCA5A5]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Auto Silence Split Suggestions */}
        <div className="mt-4 rounded-md border border-[#242B3A] bg-[#0E1117] p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[#E8ECF2]">
              <Sparkles className="h-3.5 w-3.5 text-[#D99B38]" />
              <span>Otomatik Sessizlik Bölme &amp; Kadans Önerileri</span>
            </div>
            {loadingSuggestions && (
              <span className="inline-flex items-center gap-1 text-[11px] text-[#8D97AB]">
                <Loader2 className="h-3 w-3 animate-spin" />
                Analiz ediliyor...
              </span>
            )}
          </div>

          {suggestions.length === 0 && !loadingSuggestions ? (
            <p className="mt-2 text-xs text-[#7B869B]">
              Bu dosya için ek sessizlik bölme noktası gerekmedi; dalga formundan serbestçe kesit seçebilirsiniz.
            </p>
          ) : (
            <div className="mt-2.5 flex flex-wrap gap-2">
              {suggestions.map((sug) => {
                const isActive =
                  Math.abs(startSec - sug.startSec) < 0.08 && Math.abs(endSec - sug.endSec) < 0.08;
                return (
                  <button
                    key={sug.index}
                    type="button"
                    onClick={() => {
                      hasManualRangeRef.current = true;
                      stopPreviewAudio();
                      setStartSec(sug.startSec);
                      setEndSec(sug.endSec);
                    }}
                    className={`rounded border px-3 py-1.5 text-left text-xs transition-colors ${
                      isActive
                        ? 'border-[#D99B38] bg-[#221B11] text-[#F1C97A]'
                        : 'border-[#2B3140] bg-[#141822] text-[#CBD5E1] hover:border-[#3E475C]'
                    }`}
                  >
                    <div className="font-mono-tabular font-medium">
                      Öneri #{sug.index} · {sug.startSec.toFixed(2)}–{sug.endSec.toFixed(2)} s (
                      {sug.durationSec.toFixed(2)} s)
                    </div>
                    <div className="text-[11px] text-[#8D97AB]">
                      {sug.labelTr} · {sug.peakDbfs.toFixed(1)} dBFS
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {exceedsHardLimit && (
          <div
            role="alert"
            className="mt-4 flex items-center gap-2 rounded-md border border-[#6E4D1B] bg-[#1C160D] px-3.5 py-2.5 text-xs text-[#FCD34D]"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 text-[#D99B38]" />
            <span>
              Kesit 15 sn sınırını aşıyor ({sliceDuration.toFixed(2)} s). 15 sn üzeri kesitler doğrudan
              olaya atanamaz; lütfen Bitiş zamanını kısaltın.
            </span>
          </div>
        )}

        {errorMsg && (
          <div className="mt-4 rounded-md border border-[#5F2227] bg-[#1C1013] px-3.5 py-2.5 text-xs text-[#FCA5A5]">
            {errorMsg}
          </div>
        )}

        {/* One-Click Direct Assignment Actions */}
        <div className="mt-5 space-y-3 border-t border-[#1D2230] pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-xs font-medium text-[#E8ECF2]">
                Hangi Olay ve Slota Atanacağını Seçin
              </span>
              <p className="font-mono-tabular mt-0.5 text-[11px] text-[#7B869B]">
                start: {startSlotInfo.occupiedCount}/3 dolu · end: {endSlotInfo.occupiedCount}/3 dolu ·
                app_welcome: {appWelcomeSlotInfo.occupiedCount}/1 dolu
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(
              [
                ['start', startSlotInfo],
                ['end', endSlotInfo],
              ] as const
            ).map(([evId, info]) => (
              <div
                key={evId}
                className="rounded-md border border-[#242B3A] bg-[#0E1117] p-2.5 space-y-2"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono-tabular font-semibold text-[#F1F5F9]">
                    {evId} ({info.occupiedCount}/3 dolu)
                  </span>
                  <span className="font-mono-tabular text-[11px] text-[#7B869B]">
                    Sonraki boş: 0{info.nextAutoSlot}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {([1, 2, 3] as const).map((slotNum) => {
                    const occ = info.occupiedMap.get(slotNum);
                    const key = `${evId}:${slotNum}`;
                    const isNextFree = !occ && info.nextAutoSlot === slotNum;
                    return (
                      <button
                        key={slotNum}
                        type="button"
                        disabled={submittingTargetKey !== null || exceedsHardLimit}
                        onClick={() => void handleAssignSlice(evId, slotNum)}
                        title={
                          occ
                            ? `${evId}_0${slotNum} şu an ${occ.candidateId} ile dolu; tıklarsanız üzerine yazar.`
                            : `${evId}_0${slotNum} boş; tıklayıp bu slota atayın.`
                        }
                        className={`inline-flex h-9 flex-col items-center justify-center rounded border px-2 text-[11px] transition-colors disabled:opacity-45 ${
                          isNextFree
                            ? 'border-[#D99B38] bg-[#D99B38] font-semibold text-[#0B0D11] hover:bg-[#E5AE4F]'
                            : occ
                            ? 'border-[#275A3D] bg-[#101C16] text-[#86EFAC] hover:bg-[#17281F]'
                            : 'border-[#2B3140] bg-[#161A23] text-[#E8ECF2] hover:border-[#D99B38]'
                        }`}
                      >
                        <span className="font-mono-tabular leading-tight">
                          {submittingTargetKey === key ? '...' : `${evId} 0${slotNum}`}
                        </span>
                        <span
                          className={`text-[10px] leading-tight ${
                            isNextFree ? 'text-[#0B0D11]/80' : 'text-[#8D97AB]'
                          }`}
                        >
                          {occ ? occ.candidateId : 'Boş'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <select
              aria-label="Hedef ses olayı"
              value={selectedEventId}
              onChange={(e) => {
                const nextEvent = e.target.value as SoundEventId;
                setSelectedEventId(nextEvent);
                if (!hasManualRangeRef.current) {
                  stopPreviewAudio();
                  const nextSpan = Math.min(
                    totalDur - startSec,
                    SOUND_EVENT_MAP[nextEvent].maxPreferredSec
                  );
                  setEndSec(
                    Number(Math.min(totalDur, startSec + Math.max(0.25, nextSpan)).toFixed(2))
                  );
                }
              }}
              className="h-9 min-w-[210px] flex-1 rounded-md border border-[#2B3140] bg-[#0E1117] px-3 text-xs text-[#E8ECF2] focus:border-[#D99B38] focus:outline-none"
            >
              {SOUND_EVENTS.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.id} — {ev.labelTr} ({ev.minPreferredSec}–{ev.maxPreferredSec} s)
                </option>
              ))}
            </select>

            {selectedSlotInfo.variantCount > 1 && (
              <div
                role="group"
                aria-label="Özel olay slot seçimi"
                className="inline-flex h-9 items-center rounded-md border border-[#2B3140] bg-[#0E1117] p-0.5"
              >
                {([1, 2, 3] as const).map((s) => {
                  const occ = selectedSlotInfo.occupiedMap.get(s);
                  const isActive = selectedSlotInfo.resolved === s;
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setSlotChoice(s)}
                      title={occ ? `Slot 0${s} (Dolu: ${occ.candidateId})` : `Slot 0${s} (Boş)`}
                      className={`font-mono-tabular h-7.5 rounded px-2 text-xs transition-colors ${
                        isActive
                          ? 'bg-[#D99B38] font-semibold text-[#0B0D11]'
                          : occ
                          ? 'text-[#4ADE80] hover:bg-[#1A202D]'
                          : 'text-[#CBD5E1] hover:bg-[#1A202D]'
                      }`}
                    >
                      0{s}
                    </button>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              disabled={submittingTargetKey !== null || exceedsHardLimit}
              onClick={() => void handleAssignSlice(selectedEventId)}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3.5 text-xs font-medium text-[#E8ECF2] hover:border-[#3E475C] hover:bg-[#1D222E] disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              {submittingTargetKey?.startsWith(`${selectedEventId}:`) && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              {selectedSlotInfo.variantCount > 1
                ? `${selectedEventId} 0${selectedSlotInfo.resolved} Ata`
                : `${selectedEventId} Ata`}
            </button>

            <button
              type="button"
              disabled={submittingTargetKey !== null || exceedsHardLimit}
              onClick={() => void handleAssignSlice('theme_switch', 1)}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#5B4523] bg-[#1F1A12] px-3 text-xs font-medium text-[#F1C97A] hover:bg-[#292217] disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              {submittingTargetKey === 'theme_switch:1' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              theme_switch Ata
            </button>

            <button
              type="button"
              disabled={submittingTargetKey !== null || exceedsHardLimit}
              onClick={() => void handleAssignSlice('app_welcome', 1)}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#CBD5E1] hover:border-[#D99B38] disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              app_welcome Ata
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
