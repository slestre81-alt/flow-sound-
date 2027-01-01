import { useEffect, useRef } from 'react';
import { Pause, Play } from 'lucide-react';

interface WaveformPlayerProps {
  id: string;
  label: string;
  audioUrl: string;
  peaks: number[];
  durationSec: number;
  activeAudioId: string | null;
  progressRatio: number;
  onTogglePlay: (id: string, audioUrl: string) => void;
  onSeek: (id: string, audioUrl: string, ratio: number) => void;
  compact?: boolean;
}

export function WaveformPlayer({
  id,
  label,
  audioUrl,
  peaks,
  durationSec,
  activeAudioId,
  progressRatio,
  onTogglePlay,
  onSeek,
  compact = false,
}: WaveformPlayerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isPlaying = activeAudioId === id;
  const activeRatio = isPlaying ? progressRatio : 0;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 260;
    const height = canvas.clientHeight || (compact ? 32 : 44);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.scale(dpr, dpr);

    ctx.clearRect(0, 0, width, height);

    const bars = peaks.length > 0 ? peaks : Array.from({ length: 48 }, () => 0.12);
    const gap = 2;
    const barWidth = Math.max(2, (width - gap * (bars.length - 1)) / bars.length);
    const centerY = height / 2;

    for (let i = 0; i < bars.length; i++) {
      const amp = Math.max(0.08, Math.min(1, bars[i]));
      const barH = amp * (height - 6);
      const x = i * (barWidth + gap);
      const y = centerY - barH / 2;
      const barRatio = i / bars.length;

      ctx.fillStyle =
        isPlaying && barRatio <= activeRatio
          ? '#D99B38'
          : isPlaying
          ? '#4A5568'
          : '#343C4E';
      ctx.fillRect(x, y, barWidth, barH);
    }

    if (isPlaying && activeRatio > 0) {
      const playheadX = activeRatio * width;
      ctx.fillStyle = '#F5C469';
      ctx.fillRect(playheadX, 0, 1.5, height);
    }
  }, [peaks, isPlaying, activeRatio, compact]);

  const handleCanvasClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    onSeek(id, audioUrl, ratio);
  };

  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        onClick={() => onTogglePlay(id, audioUrl)}
        aria-label={isPlaying ? `${label} duraklat` : `${label} oynat`}
        className={`flex shrink-0 items-center justify-center rounded-md border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D99B38] ${
          compact ? 'h-9 w-9' : 'h-10 w-10'
        } ${
          isPlaying
            ? 'border-[#D99B38] bg-[#D99B38] text-[#0B0D11]'
            : 'border-[#2B3140] bg-[#161A23] text-[#E8ECF2] hover:border-[#3E475C] hover:bg-[#1D222E]'
        }`}
      >
        {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-0.5" />}
      </button>

      <div className="min-w-0 flex-1">
        <canvas
          ref={canvasRef}
          onClick={handleCanvasClick}
          className={`w-full cursor-pointer ${compact ? 'h-8' : 'h-11'}`}
          aria-label={`${label} dalga formu`}
        />
      </div>

      <span className="font-mono-tabular shrink-0 text-xs text-[#9AA4B8]">
        {durationSec.toFixed(2)} s
      </span>
    </div>
  );
}
