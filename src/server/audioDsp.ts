import { computeSha256Hex } from './fileTools';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  DspSignalAnalysis,
  EventImportanceClass,
  SilenceSliceSuggestion,
  SoundCategory,
  SoundEventId,
  WavVerificationReport,
} from '../shared/types';
import { clamp } from '../shared/rules';
import { EVENT_IMPORTANCE_MASTERING, SOUND_EVENT_MAP } from '../shared/taxonomy';

const execFileAsync = promisify(execFile);

const FFMPEG_BIN = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE_BIN = process.env.FFPROBE_PATH || 'ffprobe';

export const TARGET_SAMPLE_RATE = 48000;
export const TARGET_BIT_DEPTH = 16;
export const TARGET_PEAK_DBFS = -3.0;
export const TARGET_PEAK_LINEAR = Math.pow(10, TARGET_PEAK_DBFS / 20); // ~0.70794578

export interface AudioProbeInfo {
  durationSec: number;
  sampleRateHz: number;
  channels: number;
  codecName: string;
  formatName: string;
  bitRate?: number;
}

export async function probeAudioFile(filePath: string): Promise<AudioProbeInfo> {
  try {
    const { stdout } = await execFileAsync(
      FFPROBE_BIN,
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        '-select_streams',
        'a:0',
        filePath,
      ],
      { maxBuffer: 4 * 1024 * 1024, timeout: 15000 }
    );

    const parsed = JSON.parse(stdout || '{}');
    const stream = Array.isArray(parsed.streams) ? parsed.streams[0] : null;
    if (!stream) {
      throw new Error('Dosyada geçerli bir ses akışı bulunamadı.');
    }

    const durationSec = Number(stream.duration ?? parsed.format?.duration ?? 0);
    const sampleRateHz = Number(stream.sample_rate ?? 0);
    const channels = Number(stream.channels ?? 0);

    if (!Number.isFinite(durationSec) || durationSec <= 0.012) {
      throw new Error('Ses dosyası boş veya geçersiz süreye sahip.');
    }
    if (!Number.isFinite(sampleRateHz) || sampleRateHz < 8000) {
      throw new Error(`Desteklenmeyen örnekleme frekansı: ${sampleRateHz} Hz`);
    }
    if (channels < 1 || channels > 8) {
      throw new Error(`Desteklenmeyen kanal sayısı: ${channels}`);
    }

    return {
      durationSec,
      sampleRateHz,
      channels,
      codecName: String(stream.codec_name || 'unknown'),
      formatName: String(parsed.format?.format_name || 'unknown'),
      bitRate: parsed.format?.bit_rate ? Number(parsed.format.bit_rate) : undefined,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Ses dosyası okunamadı.';
    throw new Error(`Desteklenmeyen veya bozuk ses dosyası: ${message}`);
  }
}

export function formatSourceAudioFormat(
  probe: Pick<AudioProbeInfo, 'formatName' | 'codecName' | 'sampleRateHz' | 'channels' | 'bitRate'>,
  isPreview?: boolean
): string {
  const container = (probe.formatName || 'unknown').split(',')[0].trim().toLowerCase();
  const codec = (probe.codecName || 'unknown').trim().toLowerCase();
  const containerCodec =
    container && codec && container !== codec && codec !== 'unknown'
      ? `${container}/${codec}`
      : container || codec || 'unknown';
  const srKhz =
    probe.sampleRateHz % 1000 === 0
      ? `${probe.sampleRateHz / 1000}kHz`
      : `${(probe.sampleRateHz / 1000).toFixed(1)}kHz`;
  const chLabel =
    probe.channels === 1 ? 'mono' : probe.channels === 2 ? 'stereo' : `${probe.channels}ch`;
  const parts = [containerCodec, srKhz, chLabel];
  if (typeof probe.bitRate === 'number' && Number.isFinite(probe.bitRate) && probe.bitRate > 0) {
    parts.push(`~${Math.round(probe.bitRate / 1000)}kbps`);
  }
  if (isPreview) {
    parts.push('preview');
  }
  return parts.join(' ');
}

export async function decodeToFloat32Pcm(
  filePath: string,
  sampleRateHz: number,
  channels: number,
  signal?: AbortSignal
): Promise<Float32Array> {
  const outChannels = channels >= 2 ? 2 : 1;
  const { stdout } = await execFileAsync(
    FFMPEG_BIN,
    [
      '-v',
      'error',
      '-i',
      filePath,
      '-vn',
      '-ac',
      String(outChannels),
      '-ar',
      String(sampleRateHz),
      '-af',
      `aresample=${sampleRateHz}:precision=28`,
      '-f',
      'f32le',
      '-acodec',
      'pcm_f32le',
      'pipe:1',
    ],
    {
      encoding: 'buffer',
      maxBuffer: 384 * 1024 * 1024,
      timeout: 60000,
      signal,
    }
  );

  const buf = stdout as unknown as Buffer;
  const sampleCount = Math.floor(buf.byteLength / 4);
  const floatSamples = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    floatSamples[i] = buf.readFloatLE(i * 4);
  }
  return floatSamples;
}

export function linearToDbfs(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 1e-9) return -120;
  return Math.round(20 * Math.log10(linear) * 100) / 100;
}

const DECAY_FLOOR_DBFS = -50;
const DECAY_FLOOR_LINEAR = Math.pow(10, DECAY_FLOOR_DBFS / 20); // ~0.00316228

/**
 * Computes RMS energy in dBFS for a specific time window on PCM samples.
 */
export function computeWindowRmsDbfs(
  samples: Float32Array,
  sampleRateHz: number,
  channels: number,
  startSec: number,
  endSec: number,
  dcOffset = 0
): number {
  const safeChannels = Math.max(1, channels);
  const totalFrames = Math.floor(samples.length / safeChannels);
  const sFrame = clamp(Math.floor(startSec * sampleRateHz), 0, totalFrames);
  const eFrame = clamp(Math.ceil(endSec * sampleRateHz), sFrame, totalFrames);
  if (eFrame <= sFrame) return -120;

  let sumSq = 0;
  let count = 0;
  for (let f = sFrame; f < eFrame; f++) {
    for (let ch = 0; ch < safeChannels; ch++) {
      const v = samples[f * safeChannels + ch] - dcOffset;
      if (Number.isFinite(v)) {
        sumSq += v * v;
        count++;
      }
    }
  }
  return count > 0 ? linearToDbfs(Math.sqrt(sumSq / count)) : -120;
}

/**
 * Computes real PCM signal properties: DC offset, peak/RMS dBFS, short-term gated
 * perceptual loudness (appropriate for <2s UI stingers where standard LUFS fails),
 * active bounds (preserving natural decay down to -50 dBFS), onset transients, and 64-bar peaks.
 */
export function analyzePcmSignal(
  samples: Float32Array,
  sampleRateHz: number,
  channels: number
): DspSignalAnalysis {
  const safeChannels = Math.max(1, channels);
  const totalFrames = Math.floor(samples.length / safeChannels);
  const durationSec = totalFrames / sampleRateHz;

  let sum = 0;
  let sumSq = 0;
  let peakLinear = 0;
  let hasNaN = false;

  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    if (!Number.isFinite(v)) {
      hasNaN = true;
      continue;
    }
    sum += v;
    sumSq += v * v;
    const abs = Math.abs(v);
    if (abs > peakLinear) peakLinear = abs;
  }

  const dcOffset = samples.length > 0 ? sum / samples.length : 0;
  const rmsLinear = samples.length > 0 ? Math.sqrt(sumSq / samples.length) : 0;

  // Frame-level 10ms RMS envelope for silence, active bounds, and transient detection
  const hopFrames = Math.max(1, Math.floor(sampleRateHz * 0.01)); // 10ms
  const numWindows = Math.max(1, Math.ceil(totalFrames / hopFrames));
  const envelopeRms = new Float32Array(numWindows);

  for (let w = 0; w < numWindows; w++) {
    const startFrame = w * hopFrames;
    const endFrame = Math.min(totalFrames, startFrame + hopFrames);
    let wSq = 0;
    let count = 0;
    for (let f = startFrame; f < endFrame; f++) {
      for (let ch = 0; ch < safeChannels; ch++) {
        const s = samples[f * safeChannels + ch] - dcOffset;
        if (Number.isFinite(s)) {
          wSq += s * s;
          count++;
        }
      }
    }
    envelopeRms[w] = count > 0 ? Math.sqrt(wSq / count) : 0;
  }

  // Leading attack threshold stays crisp while trailing decay threshold reaches true -50 dBFS!
  const onsetSilenceThreshold = Math.max(peakLinear * 0.01, 0.002);
  const decaySilenceThreshold = Math.min(
    DECAY_FLOOR_LINEAR,
    Math.max(0.0005, peakLinear * DECAY_FLOOR_LINEAR)
  );

  let silentWindows = 0;
  let firstActiveWindow = -1;
  let lastActiveWindow = -1;
  let gatedSumSq = 0;
  let gatedCount = 0;

  for (let w = 0; w < numWindows; w++) {
    const env = envelopeRms[w];
    if (env < decaySilenceThreshold) {
      silentWindows++;
    } else {
      lastActiveWindow = w;
      if (firstActiveWindow === -1 && env >= onsetSilenceThreshold) {
        firstActiveWindow = w;
      }
      if (env >= onsetSilenceThreshold) {
        gatedSumSq += env * env;
        gatedCount++;
      }
    }
  }
  if (firstActiveWindow === -1 && lastActiveWindow >= 0) {
    for (let w = 0; w <= lastActiveWindow; w++) {
      if (envelopeRms[w] >= decaySilenceThreshold) {
        firstActiveWindow = w;
        break;
      }
    }
  }

  const silenceRatio = Math.round((silentWindows / numWindows) * 1000) / 1000;
  const activeStartSec =
    firstActiveWindow >= 0
      ? Math.round(((firstActiveWindow * hopFrames) / sampleRateHz) * 1000) / 1000
      : 0;
  const activeEndSec =
    lastActiveWindow >= 0
      ? Math.round(
          (Math.min(totalFrames, (lastActiveWindow + 1) * hopFrames) / sampleRateHz) * 1000
        ) / 1000
      : Math.round(durationSec * 1000) / 1000;

  // Short-term gated perceptual loudness approximation (dB RMS - 0.691 K-offset on active frames)
  const gatedRms = gatedCount > 0 ? Math.sqrt(gatedSumSq / gatedCount) : rmsLinear;
  const perceptualLufsApprox =
    gatedRms > 1e-9 ? Math.round((20 * Math.log10(gatedRms) - 0.691) * 100) / 100 : -120;

  // Transient onset detection via positive energy flux peaks
  const transientTimestampsSec: number[] = [];
  const fluxThreshold = Math.max(peakLinear * 0.08, 0.015);
  let lastTransientWindow = -8;
  for (let w = 1; w < numWindows; w++) {
    const delta = envelopeRms[w] - envelopeRms[w - 1];
    if (delta > fluxThreshold && w - lastTransientWindow >= 6) {
      const ts = Math.round(((w * hopFrames) / sampleRateHz) * 1000) / 1000;
      transientTimestampsSec.push(ts);
      lastTransientWindow = w;
      if (transientTimestampsSec.length >= 24) break;
    }
  }

  // 64-bar normalized waveform peaks for studio visualization
  const bins = 64;
  const waveformPeaks: number[] = [];
  const framesPerBin = Math.max(1, Math.floor(totalFrames / bins));
  for (let b = 0; b < bins; b++) {
    const startFrame = b * framesPerBin;
    const endFrame = Math.min(totalFrames, startFrame + framesPerBin);
    let maxVal = 0;
    for (let f = startFrame; f < endFrame; f++) {
      for (let ch = 0; ch < safeChannels; ch++) {
        const a = Math.abs(samples[f * safeChannels + ch] - dcOffset);
        if (a > maxVal) maxVal = a;
      }
    }
    const norm = peakLinear > 1e-6 ? clamp(maxVal / peakLinear, 0, 1) : 0;
    waveformPeaks.push(Math.round(norm * 1000) / 1000);
  }

  let clippedSampleCount = 0;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]) >= 0.999) clippedSampleCount++;
  }
  const peakDbfs = linearToDbfs(peakLinear);
  const rmsDbfs = linearToDbfs(rmsLinear);
  const crestFactorDb =
    peakLinear > 1e-9 && rmsLinear > 1e-9
      ? Math.round((peakDbfs - rmsDbfs) * 100) / 100
      : 0;

  // Last 50ms RMS for tail-cut check on short clips (<= 15s)
  const tailFrames = Math.max(1, Math.min(totalFrames, Math.floor(sampleRateHz * 0.05)));
  const tailStartFrame = Math.max(0, totalFrames - tailFrames);
  let tailSumSq = 0;
  let tailCount = 0;
  for (let f = tailStartFrame; f < totalFrames; f++) {
    for (let ch = 0; ch < safeChannels; ch++) {
      const s = samples[f * safeChannels + ch] - dcOffset;
      if (Number.isFinite(s)) {
        tailSumSq += s * s;
        tailCount++;
      }
    }
  }
  const last50MsLinear = tailCount > 0 ? Math.sqrt(tailSumSq / tailCount) : 0;
  const last50MsDbfs = linearToDbfs(last50MsLinear);
  const tailCutDetected = durationSec <= 15 && durationSec >= 0.08 && last50MsDbfs > -42;

  // Lightweight spectral analysis over first 10 seconds using radix-2 FFT (1024 samples, zero deps)
  const fftSize = 1024;
  const maxAnalyzeFrames = Math.min(totalFrames, Math.floor(sampleRateHz * 10));
  let spectralCentroidHz: number | undefined;
  let highBandRatio: number | undefined;
  let speechBandRatio: number | undefined;
  if (maxAnalyzeFrames >= 256 && peakLinear > 1e-5) {
    const hop = Math.max(fftSize, Math.floor(maxAnalyzeFrames / 16));
    const re = new Float32Array(fftSize);
    const im = new Float32Array(fftSize);
    const hann = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i++) {
      hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
    }
    const fftRadix2 = (real: Float32Array, imag: Float32Array) => {
      const n = real.length;
      for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
          const tr = real[i]; real[i] = real[j]; real[j] = tr;
          const ti = imag[i]; imag[i] = imag[j]; imag[j] = ti;
        }
      }
      for (let len = 2; len <= n; len <<= 1) {
        const ang = (-2 * Math.PI) / len;
        const wlenR = Math.cos(ang);
        const wlenI = Math.sin(ang);
        for (let i = 0; i < n; i += len) {
          let wr = 1;
          let wi = 0;
          for (let j = 0; j < len / 2; j++) {
            const uR = real[i + j];
            const uI = imag[i + j];
            const vR = real[i + j + len / 2] * wr - imag[i + j + len / 2] * wi;
            const vI = real[i + j + len / 2] * wi + imag[i + j + len / 2] * wr;
            real[i + j] = uR + vR;
            imag[i + j] = uI + vI;
            real[i + j + len / 2] = uR - vR;
            imag[i + j + len / 2] = uI - vI;
            const nwr = wr * wlenR - wi * wlenI;
            wi = wr * wlenI + wi * wlenR;
            wr = nwr;
          }
        }
      }
    };

    let weightedFreqSum = 0;
    let totalEnergy = 0;
    let highEnergy = 0;
    let speechEnergy = 0;
    const binHz = sampleRateHz / fftSize;

    for (let start = 0; start < maxAnalyzeFrames; start += hop) {
      let frameSumSq = 0;
      for (let i = 0; i < fftSize; i++) {
        const f = start + i;
        let mono = 0;
        if (f < maxAnalyzeFrames) {
          for (let ch = 0; ch < safeChannels; ch++) {
            mono += samples[f * safeChannels + ch] - dcOffset;
          }
          mono /= safeChannels;
        }
        re[i] = mono * hann[i];
        im[i] = 0;
        frameSumSq += mono * mono;
      }
      if (Math.sqrt(frameSumSq / fftSize) < peakLinear * 0.03) continue;
      fftRadix2(re, im);
      for (let b = 1; b < fftSize / 2; b++) {
        const mag2 = re[b] * re[b] + im[b] * im[b];
        const freq = b * binHz;
        weightedFreqSum += freq * mag2;
        totalEnergy += mag2;
        if (freq >= 6000) highEnergy += mag2;
        if (freq >= 300 && freq <= 3400) speechEnergy += mag2;
      }
    }

    if (totalEnergy > 1e-12) {
      spectralCentroidHz = Math.round(weightedFreqSum / totalEnergy);
      highBandRatio = Math.round((highEnergy / totalEnergy) * 1000) / 1000;
      speechBandRatio = Math.round((speechEnergy / totalEnergy) * 1000) / 1000;
    }
  }

  return {
    durationSec: Math.round(durationSec * 1000) / 1000,
    sampleRateHz,
    channels: safeChannels,
    dcOffset: Math.round(dcOffset * 1000000) / 1000000,
    peakLinear: Math.round(peakLinear * 100000) / 100000,
    peakDbfs,
    rmsDbfs,
    perceptualLufsApprox,
    silenceRatio,
    activeStartSec,
    activeEndSec,
    transientTimestampsSec,
    waveformPeaks,
    hasNaN,
    isSilent: peakLinear < 0.001,
    clippedSampleCount,
    crestFactorDb,
    spectralCentroidHz,
    highBandRatio,
    speechBandRatio,
    last50MsDbfs,
    tailCutDetected,
  };
}

export function findNearestZeroCrossing(
  samples: Float32Array,
  channels: number,
  targetFrame: number,
  searchRadiusFrames: number
): number {
  const totalFrames = Math.floor(samples.length / channels);
  const clampedTarget = clamp(Math.round(targetFrame), 1, Math.max(1, totalFrames - 2));
  const minFrame = Math.max(1, clampedTarget - searchRadiusFrames);
  const maxFrame = Math.min(totalFrames - 2, clampedTarget + searchRadiusFrames);

  let bestFrame = clampedTarget;
  let bestScore = Infinity;

  for (let f = minFrame; f <= maxFrame; f++) {
    const prev = samples[(f - 1) * channels];
    const curr = samples[f * channels];
    const crossesZero = (prev <= 0 && curr >= 0) || (prev >= 0 && curr <= 0);
    const dist = Math.abs(f - clampedTarget);
    const ampPenalty = Math.abs(curr) * 500;
    const score = (crossesZero ? 0 : 1000) + dist + ampPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestFrame = f;
    }
  }

  return bestFrame;
}

export interface SnappedCutResult {
  startFrame: number;
  endFrame: number;
  startSec: number;
  endSec: number;
  snappedToTransient: boolean;
  isContinuousOst: boolean;
  extendedForNaturalDecay: boolean;
}

/**
 * Resolves natural clip boundaries WITHOUT chopping decay tails:
 * - Discrete sounds: ALWAYS preserve full natural decay down to -50 dBFS (or file end).
 *   Handles multi-hit recordings cleanly (stops before a separate 2nd hit, or shifts to a longer
 *   natural wave if the 1st wave is below minPreferredSec and the 2nd meets it).
 * - Continuous long OSTs (>12s without a -50 dBFS drop): finds the deepest natural musical phrase
 *   cadence / RMS valley within the event's design target window [minPreferredSec, maxPreferredSec + 0.6s].
 */
export function resolveNaturalClipBounds(
  samples: Float32Array,
  sampleRateHz: number,
  channels: number,
  startSec: number,
  proposedEndSec: number,
  dsp: DspSignalAnalysis,
  eventId: SoundEventId
): {
  startSec: number;
  endSec: number;
  isContinuousOst: boolean;
  extendedForNaturalDecay: boolean;
} {
  const safeChannels = Math.max(1, channels);
  const totalFrames = Math.floor(samples.length / safeChannels);
  const totalDurationSec = totalFrames / sampleRateHz;
  const spec = SOUND_EVENT_MAP[eventId];

  const hopFrames = Math.max(1, Math.floor(sampleRateHz * 0.01)); // 10ms resolution
  const numWindows = Math.max(1, Math.ceil(totalFrames / hopFrames));
  const envDb = new Float32Array(numWindows);

  for (let w = 0; w < numWindows; w++) {
    const sF = w * hopFrames;
    const eF = Math.min(totalFrames, sF + hopFrames);
    let sq = 0;
    let cnt = 0;
    for (let f = sF; f < eF; f++) {
      for (let ch = 0; ch < safeChannels; ch++) {
        const v = samples[f * safeChannels + ch] - dsp.dcOffset;
        if (Number.isFinite(v)) {
          sq += v * v;
          cnt++;
        }
      }
    }
    envDb[w] = cnt > 0 ? linearToDbfs(Math.sqrt(sq / cnt)) : -120;
  }

  const startWin = clamp(Math.floor(startSec * 100), 0, numWindows - 1);
  // True -50 dBFS (or -44 dB below file peak for quieter raw recordings like CP036 at -15.7 dBFS)
  const decayFloorDb = Math.min(DECAY_FLOOR_DBFS, dsp.peakDbfs - 44);

  // Helper: scan from a starting window to find where the current acoustic gesture decays to -50 dBFS,
  // reaches a flat acoustic room-noise plateau, or hits a deep valley immediately followed by a separate 2nd hit.
  const findGestureEndWindow = (fromWin: number, maxLookaheadSec: number): {
    endWin: number;
    reachedSilence: boolean;
    nextWaveStartWin: number | null;
  } => {
    const limitWin = Math.min(numWindows - 1, fromWin + Math.ceil(maxLookaheadSec * 100));
    let localPeakDb = -120;
    let consecutiveQuiet = 0;
    let plateauStartWin = -1;
    let plateauAnchorDb = -120;
    let lowestValleyDb = 0;
    let lowestValleyWin = -1;

    for (let w = fromWin; w <= limitWin; w++) {
      const db = envDb[w];
      if (db > localPeakDb) localPeakDb = db;
      const elapsedWins = w - fromWin;
      if (elapsedWins < 4) continue; // at least 40ms past onset

      const effectiveFloor = Math.min(decayFloorDb, localPeakDb - 40);
      if (db <= effectiveFloor) {
        consecutiveQuiet++;
        if (consecutiveQuiet >= 4) {
          // 40ms of <= -50 dBFS (or <= peak-44 dB) silence -> natural decay finished!
          const endW = Math.min(numWindows - 1, w - 2);
          let nextStart: number | null = null;
          for (let k = w + 1; k < numWindows; k++) {
            if (envDb[k] > effectiveFloor + 16) {
              nextStart = Math.max(endW + 1, k - 1);
              break;
            }
          }
          return { endWin: endW, reachedSilence: true, nextWaveStartWin: nextStart };
        }
      } else {
        consecutiveQuiet = 0;
      }

      // Acoustic room-noise floor plateau detection (e.g. live harp recordings decaying to flat -45 dBFS room hiss)
      if (elapsedWins >= 40 && db <= -42 && localPeakDb - db >= 34) {
        if (plateauStartWin === -1) {
          plateauStartWin = w;
          plateauAnchorDb = db;
        } else if (Math.abs(db - plateauAnchorDb) <= 1.8) {
          if (w - plateauStartWin >= 40) {
            return {
              endWin: Math.min(numWindows - 1, plateauStartWin + 10),
              reachedSilence: true,
              nextWaveStartWin: null,
            };
          }
        } else {
          plateauStartWin = w;
          plateauAnchorDb = db;
        }
      } else {
        plateauStartWin = -1;
      }

      // Detect distinct second wave after a sustained decay (> 1.0s) into a deep valley followed by >= +18 dB jump
      if (elapsedWins >= 100 && localPeakDb - db >= 22 && db < -38) {
        if (db < lowestValleyDb || lowestValleyWin === -1) {
          lowestValleyDb = db;
          lowestValleyWin = w;
        }
      } else if (lowestValleyWin !== -1 && db >= lowestValleyDb + 18 && w - lowestValleyWin <= 20) {
        return {
          endWin: lowestValleyWin,
          reachedSilence: true,
          nextWaveStartWin: Math.max(lowestValleyWin + 1, w - 1),
        };
      }
    }

    return { endWin: limitWin, reachedSilence: false, nextWaveStartWin: null };
  };

  const lookaheadSec = totalDurationSec <= 12.0 ? totalDurationSec - startSec : 10.0;
  const wave1 = findGestureEndWindow(startWin, lookaheadSec);
  const isDiscreteSound = totalDurationSec <= 12.0 || wave1.reachedSilence;

  if (isDiscreteSound) {
    let chosenStartSec = startSec;
    let chosenEndSec = Math.min(totalDurationSec, (wave1.endWin + 2) * 0.01); // +20ms gentle tail cushion

    // Only shift to Wave 2 if Wave 1 itself was a distinct full gesture (>= 1.0s) that fell short
    // of minPreferredSec for a non-micro event while Wave 2 naturally meets minPreferredSec (e.g. CP020 3.00–6.72s).
    if (
      spec.importance !== 'micro' &&
      chosenEndSec - chosenStartSec >= 1.0 &&
      chosenEndSec - chosenStartSec < spec.minPreferredSec &&
      wave1.nextWaveStartWin !== null
    ) {
      const wave2 = findGestureEndWindow(
        wave1.nextWaveStartWin,
        totalDurationSec - wave1.nextWaveStartWin * 0.01
      );
      const w2Start = Math.max(0, (wave1.nextWaveStartWin - 1) * 0.01);
      const w2End = Math.min(totalDurationSec, (wave2.endWin + 2) * 0.01);
      if (w2End - w2Start >= spec.minPreferredSec) {
        chosenStartSec = w2Start;
        chosenEndSec = w2End;
      }
    }

    const effectiveEnd = Math.min(totalDurationSec, chosenEndSec);

    return {
      startSec: Math.round(chosenStartSec * 1000) / 1000,
      endSec: Math.round(effectiveEnd * 1000) / 1000,
      isContinuousOst: false,
      extendedForNaturalDecay: effectiveEnd > proposedEndSec + 0.02 || chosenStartSec !== startSec,
    };
  }

  // Continuous OST / long recording (>12s with no -50 dBFS silence gap):
  // Pick a meaningful musical phrase boundary (deepest 120ms RMS valley / cadence resolution)
  // within [max(minPreferredSec, proposedDur), maxPreferredSec + 0.8s].
  const proposedDur = Math.max(0.2, proposedEndSec - startSec);
  const targetMinDur = Math.max(spec.minPreferredSec, proposedDur);
  const targetMaxDur = Math.max(targetMinDur + 0.4, spec.maxPreferredSec + 0.8);

  const searchMinWin = clamp(Math.floor((startSec + targetMinDur) * 100), startWin + 10, numWindows - 2);
  const searchMaxWin = clamp(Math.ceil((startSec + targetMaxDur) * 100), searchMinWin, numWindows - 1);

  let bestWin = clamp(Math.round((startSec + spec.idealSec) * 100), searchMinWin, searchMaxWin);
  let bestScore = Infinity;

  for (let w = searchMinWin; w <= searchMaxWin; w += 2) {
    // 120ms rolling RMS (12 windows centered at w)
    const rStart = Math.max(0, w - 6);
    const rEnd = Math.min(numWindows - 1, w + 5);
    let sumDb = 0;
    let cnt = 0;
    for (let k = rStart; k <= rEnd; k++) {
      sumDb += envDb[k];
      cnt++;
    }
    const localDb = cnt > 0 ? sumDb / cnt : -60;

    // Strong bonus for falling energy cadence (previous 180ms louder than current valley)
    const prevWin = Math.max(0, w - 18);
    const fallingBonus = envDb[prevWin] > localDb + 2 ? -4.0 : 0;

    const durAtW = (w - startWin) * 0.01;
    const centerDistPenalty = Math.abs(durAtW - spec.idealSec) * 0.25;

    const score = localDb + fallingBonus + centerDistPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestWin = w;
    }
  }

  const phraseEndSec = Math.min(totalDurationSec, bestWin * 0.01);
  return {
    startSec: Math.round(startSec * 1000) / 1000,
    endSec: Math.round(phraseEndSec * 1000) / 1000,
    isContinuousOst: true,
    extendedForNaturalDecay: phraseEndSec > proposedEndSec + 0.02,
  };
}

/**
 * Validates and refines proposed timestamps against actual signal transients,
 * natural decay tails (-50 dBFS), musical phrase boundaries, and zero crossings.
 * NEVER chops a sound to force it into a shorter design target.
 */
export function snapCutPointsToSignal(
  samples: Float32Array,
  sampleRateHz: number,
  channels: number,
  proposedStartSec: number,
  proposedEndSec: number,
  dsp: DspSignalAnalysis,
  category: SoundCategory,
  importance: EventImportanceClass = 'signature',
  eventId?: SoundEventId
): SnappedCutResult {
  const totalFrames = Math.floor(samples.length / channels);
  const totalDurationSec = totalFrames / sampleRateHz;
  const resolvedEventId: SoundEventId = eventId ?? category;
  const minDur = importance === 'micro' || importance === 'interaction' ? 0.015 : 0.12;

  let startSec = clamp(proposedStartSec, 0, Math.max(0, totalDurationSec - minDur));
  let endSec = clamp(proposedEndSec, Math.min(totalDurationSec, startSec + minDur), totalDurationSec);
  let snappedToTransient = false;

  if (startSec < dsp.activeStartSec - 0.04 && dsp.activeStartSec < totalDurationSec - minDur) {
    startSec = Math.max(0, dsp.activeStartSec - (importance === 'micro' ? 0.004 : 0.015));
  }

  const onsetWindow = importance === 'micro' ? 0.025 : 0.06;
  const preRoll = importance === 'micro' ? 0.003 : 0.008;
  for (const t of dsp.transientTimestampsSec) {
    if (Math.abs(t - startSec) <= onsetWindow) {
      startSec = Math.max(0, t - preRoll);
      snappedToTransient = true;
      break;
    }
  }

  // Resolve full natural decay (-50 dBFS) for discrete sounds or musical phrase valley for continuous OSTs
  const natural = resolveNaturalClipBounds(
    samples,
    sampleRateHz,
    channels,
    startSec,
    endSec,
    dsp,
    resolvedEventId
  );
  startSec = natural.startSec;
  endSec = Math.min(totalDurationSec, Math.max(startSec + minDur, natural.endSec));

  const zeroCrossingRadius = Math.floor(
    sampleRateHz * (importance === 'micro' ? 0.004 : 0.012)
  );
  const startFrame =
    startSec <= 0.002
      ? 0
      : findNearestZeroCrossing(
          samples,
          channels,
          Math.round(startSec * sampleRateHz),
          zeroCrossingRadius
        );
  const rawEndFrame = Math.min(totalFrames, Math.round(endSec * sampleRateHz));
  const endFrame =
    rawEndFrame >= totalFrames - zeroCrossingRadius
      ? totalFrames
      : Math.max(
          startFrame + Math.floor(sampleRateHz * minDur),
          findNearestZeroCrossing(samples, channels, rawEndFrame, zeroCrossingRadius)
        );

  return {
    startFrame,
    endFrame: Math.min(totalFrames, endFrame),
    startSec: Math.round((startFrame / sampleRateHz) * 1000) / 1000,
    endSec: Math.round((Math.min(totalFrames, endFrame) / sampleRateHz) * 1000) / 1000,
    snappedToTransient,
    isContinuousOst: natural.isContinuousOst,
    extendedForNaturalDecay: natural.extendedForNaturalDecay,
  };
}

/**
 * Pure PCM mastering transform with Event-Class Relative Loudness Hierarchy
 * and short natural decay-preserving fade-out (30-80 ms; 20-60 ms micro).
 * - Level 4 signature: 0 dB relative (max peak ceiling -3.0 dBFS)
 * - Level 3 functional: -6 dB relative (peak ceiling ~ -9.0 dBFS)
 * - Level 2 interaction: -11 dB relative (peak ceiling ~ -14.0 dBFS)
 * - Level 1 micro: -17 dB relative (peak ceiling ~ -20.0 dBFS — NEVER boosted to -3 dBFS!)
 */
export function processMasterPcm(
  segmentSamples: Float32Array,
  sampleRateHz: number,
  channels: number,
  category: SoundCategory,
  options: {
    eventClass?: EventImportanceClass;
    relativeGainDb?: number;
    targetPerceptualLufs?: number;
    fadeInMs?: number;
    fadeOutMs?: number;
  } = {}
): Float32Array {
  const eventClass = options.eventClass ?? 'signature';
  const classSpec = EVENT_IMPORTANCE_MASTERING[eventClass];
  const relativeGainDb = clamp(
    options.relativeGainDb ?? classSpec.relativeGainDb,
    -24,
    3
  );
  const targetPerceptualLufs =
    options.targetPerceptualLufs ?? classSpec.targetPerceptualLufs;

  // Hard peak ceiling for this event class (never exceeds -3.0 dBFS!)
  const classPeakCeilingDbfs = Math.min(TARGET_PEAK_DBFS, TARGET_PEAK_DBFS + relativeGainDb);
  const classPeakCeilingLinear = Math.pow(10, classPeakCeilingDbfs / 20);

  const out = new Float32Array(segmentSamples.length);
  const totalFrames = Math.floor(segmentSamples.length / channels);
  if (totalFrames === 0) return out;

  // 1. Measure & remove per-channel DC offset
  const channelMeans = new Float64Array(channels);
  for (let f = 0; f < totalFrames; f++) {
    for (let ch = 0; ch < channels; ch++) {
      const s = segmentSamples[f * channels + ch];
      channelMeans[ch] += Number.isFinite(s) ? s : 0;
    }
  }
  for (let ch = 0; ch < channels; ch++) {
    channelMeans[ch] /= totalFrames;
  }

  for (let f = 0; f < totalFrames; f++) {
    for (let ch = 0; ch < channels; ch++) {
      const raw = segmentSamples[f * channels + ch];
      out[f * channels + ch] = Number.isFinite(raw) ? raw - channelMeans[ch] : 0;
    }
  }

  // 2. Gentle fade-in and short natural fade-out (30-80 ms for non-micro, 20-60 ms for micro)
  const fadeInSec =
    options.fadeInMs !== undefined
      ? clamp(options.fadeInMs, 2, classSpec.maxFadeInMs) / 1000
      : eventClass === 'micro'
      ? 0.003
      : category === 'start'
      ? 0.006
      : 0.01;

  const minFadeOutMs = eventClass === 'micro' ? 20 : 30;
  const maxFadeOutMs = Math.min(80, classSpec.maxFadeOutMs);
  const defaultFadeOutMs =
    eventClass === 'micro'
      ? 35
      : eventClass === 'interaction'
      ? 40
      : eventClass === 'functional'
      ? 55
      : 65;

  const fadeOutSec =
    (options.fadeOutMs !== undefined
      ? clamp(options.fadeOutMs, minFadeOutMs, maxFadeOutMs)
      : defaultFadeOutMs) / 1000;

  const fadeInFrames = Math.min(
    Math.floor(totalFrames * 0.15),
    Math.floor(sampleRateHz * fadeInSec)
  );
  const fadeOutFrames = Math.min(
    Math.floor(totalFrames * 0.35),
    Math.floor(sampleRateHz * fadeOutSec)
  );

  for (let f = 0; f < fadeInFrames; f++) {
    const t = f / Math.max(1, fadeInFrames);
    const gain = 0.5 - 0.5 * Math.cos(Math.PI * t);
    for (let ch = 0; ch < channels; ch++) {
      out[f * channels + ch] *= gain;
    }
  }

  for (let i = 0; i < fadeOutFrames; i++) {
    const f = totalFrames - fadeOutFrames + i;
    const t = i / Math.max(1, fadeOutFrames);
    const gain = 0.5 + 0.5 * Math.cos(Math.PI * t);
    for (let ch = 0; ch < channels; ch++) {
      out[f * channels + ch] *= gain;
    }
  }

  // 3. Perceptual loudness matching strictly bounded by classPeakCeilingLinear (<= -3.0 dBFS)
  const postFadeAnalysis = analyzePcmSignal(out, sampleRateHz, channels);
  if (postFadeAnalysis.peakLinear < 1e-6) {
    return out;
  }

  const maxAllowedGainByPeak = classPeakCeilingLinear / postFadeAnalysis.peakLinear;
  let desiredGain = maxAllowedGainByPeak;

  if (postFadeAnalysis.perceptualLufsApprox > -60) {
    const deltaDb = clamp(targetPerceptualLufs - postFadeAnalysis.perceptualLufsApprox, -18, 12);
    const loudnessGain = Math.pow(10, deltaDb / 20);
    desiredGain = Math.min(
      maxAllowedGainByPeak,
      Math.max(loudnessGain, maxAllowedGainByPeak * 0.72)
    );
  }

  for (let i = 0; i < out.length; i++) {
    const scaled = out[i] * desiredGain;
    out[i] = clamp(scaled, -classPeakCeilingLinear, classPeakCeilingLinear);
  }

  return out;
}

/**
 * Writes a standards-compliant 44-byte RIFF/WAVE PCM 16-bit WAV file.
 */
export async function writePcm16Wav(
  outputPath: string,
  samples: Float32Array,
  sampleRateHz: number,
  channels: number
): Promise<string> {
  const bytesPerSample = 2;
  const dataByteLength = samples.length * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataByteLength);

  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataByteLength, 4);
  buffer.write('WAVE', 8, 'ascii');

  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRateHz, 24);
  buffer.writeUInt32LE(sampleRateHz * channels * bytesPerSample, 28);
  buffer.writeUInt16LE(channels * bytesPerSample, 32);
  buffer.writeUInt16LE(16, 34);

  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataByteLength, 40);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = clamp(samples[i], -1.0, 1.0);
    const int16 = Math.round(clamped * 32767);
    buffer.writeInt16LE(clamp(int16, -32768, 32767), offset);
    offset += 2;
  }

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, buffer);
  return computeSha256Hex(buffer);
}

/**
 * Re-reads and decodes a generated WAV file from disk to verify header integrity,
 * 48kHz 16-bit PCM format, duration, peak <= -3 dBFS, zero NaN, zero clipping,
 * non-empty PCM, and trailing 50ms energy / tail-cut telemetry.
 */
export async function verifyWavFile(
  wavPath: string,
  options: { minDurationSec?: number } = {}
): Promise<{
  report: WavVerificationReport;
  waveformPeaks: number[];
  sha256: string;
}> {
  const buf = await fs.readFile(wavPath);
  const sha256 = computeSha256Hex(buf);
  const issues: string[] = [];
  const minDurationSec = options.minDurationSec ?? 0.015;

  if (buf.byteLength < 44) {
    return {
      report: {
        validHeader: false,
        formatAudioFormat: 0,
        sampleRateHz: 0,
        bitDepth: 0,
        channels: 0,
        dataByteLength: 0,
        measuredDurationSec: 0,
        peakLinear: 0,
        peakDbfs: -120,
        rmsDbfs: -120,
        perceptualLufsApprox: -120,
        last50MsDbfs: -120,
        tailCutDetected: false,
        clippedSampleCount: 0,
        hasClipping: false,
        hasNaN: false,
        isEmptyPcm: true,
        passed: false,
        issues: ['WAV dosyası 44 bayttan küçük (bozuk başlık).'],
      },
      waveformPeaks: [],
      sha256,
    };
  }

  const riff = buf.toString('ascii', 0, 4);
  const wave = buf.toString('ascii', 8, 12);
  let validHeader = riff === 'RIFF' && wave === 'WAVE';

  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRateHz = 0;
  let bitDepth = 0;
  let dataOffset = -1;
  let dataByteLength = 0;

  while (offset + 8 <= buf.byteLength) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;

    if (chunkId === 'fmt ' && bodyStart + 16 <= buf.byteLength) {
      audioFormat = buf.readUInt16LE(bodyStart);
      channels = buf.readUInt16LE(bodyStart + 2);
      sampleRateHz = buf.readUInt32LE(bodyStart + 4);
      bitDepth = buf.readUInt16LE(bodyStart + 14);
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataByteLength = Math.min(chunkSize, buf.byteLength - bodyStart);
      break;
    }

    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (!validHeader || dataOffset < 0) {
    validHeader = false;
    issues.push('Geçersiz RIFF/WAVE veya eksik data bloğu.');
  }
  if (audioFormat !== 1) {
    issues.push(`PCM beklenirken AudioFormat=${audioFormat} bulundu.`);
  }
  if (sampleRateHz !== TARGET_SAMPLE_RATE) {
    issues.push(`Örnekleme frekansı 48000 Hz olmalı (bulunan: ${sampleRateHz} Hz).`);
  }
  if (bitDepth !== TARGET_BIT_DEPTH) {
    issues.push(`Bit derinliği 16-bit olmalı (bulunan: ${bitDepth}-bit).`);
  }
  if (channels !== 1 && channels !== 2) {
    issues.push(`Kanal sayısı mono veya stereo olmalı (bulunan: ${channels}).`);
  }

  const totalSamples = dataOffset >= 0 ? Math.floor(dataByteLength / 2) : 0;
  const floatSamples = new Float32Array(totalSamples);
  let clippedSampleCount = 0;

  for (let i = 0; i < totalSamples; i++) {
    const int16 = buf.readInt16LE(dataOffset + i * 2);
    if (int16 >= 32767 || int16 <= -32767) {
      clippedSampleCount++;
    }
    floatSamples[i] = int16 / 32768;
  }

  const resolvedSr = sampleRateHz || TARGET_SAMPLE_RATE;
  const resolvedCh = channels || 1;
  const analysis = analyzePcmSignal(floatSamples, resolvedSr, resolvedCh);

  // Measure trailing 50ms energy (or last 35% for ultra-short micro clips) to detect abrupt tail cuts
  const tailWinSec = Math.min(0.05, analysis.durationSec * 0.35);
  const last50MsDbfs = computeWindowRmsDbfs(
    floatSamples,
    resolvedSr,
    resolvedCh,
    Math.max(0, analysis.durationSec - tailWinSec),
    analysis.durationSec,
    analysis.dcOffset
  );
  const wavTailCutDetected =
    last50MsDbfs > -34 && last50MsDbfs - analysis.peakDbfs > -18;

  const isEmptyPcm = totalSamples === 0 || analysis.isSilent;
  const hasClipping = clippedSampleCount > 0 || analysis.peakDbfs > -2.85;

  if (isEmptyPcm) issues.push('PCM ses verisi boş veya tamamen sessiz.');
  if (analysis.hasNaN) issues.push('Ses örneklemesinde NaN değer tespit edildi.');
  if (hasClipping) {
    issues.push(
      `Clipping / tepe sınırı aşımı tespit edildi (peak: ${analysis.peakDbfs} dBFS, clipped: ${clippedSampleCount}).`
    );
  }
  if (analysis.durationSec < minDurationSec) {
    issues.push(`Çıktı süresi aşırı kısa (${analysis.durationSec}s < ${minDurationSec}s).`);
  }

  return {
    report: {
      validHeader,
      formatAudioFormat: audioFormat,
      sampleRateHz,
      bitDepth,
      channels,
      dataByteLength,
      measuredDurationSec: analysis.durationSec,
      peakLinear: analysis.peakLinear,
      peakDbfs: analysis.peakDbfs,
      rmsDbfs: analysis.rmsDbfs,
      perceptualLufsApprox: analysis.perceptualLufsApprox,
      last50MsDbfs,
      tailCutDetected: wavTailCutDetected,
      clippedSampleCount,
      hasClipping,
      hasNaN: analysis.hasNaN,
      isEmptyPcm,
      passed: issues.length === 0,
      issues,
    },
    waveformPeaks: analysis.waveformPeaks,
    sha256,
  };
}

export interface MasterSegmentResult {
  snappedStartSec: number;
  snappedEndSec: number;
  snappedToTransient: boolean;
  appliedFadeInMs: number;
  appliedFadeOutMs: number;
  eventClass: EventImportanceClass;
  relativeGainDb: number;
  sha256: string;
  verification: WavVerificationReport;
  waveformPeaks: number[];
  isContinuousOst: boolean;
  extendedForNaturalDecay: boolean;
  tailCutDetected: boolean;
  sourceTooShort?: boolean;
  qualityTag?: 'KAYNAK_KISA';
  reviewStatus: 'OK' | 'NEEDS_REVIEW';
  durationDeviationReason?: string;
}

export async function masterSegmentToWav(
  inputPath: string,
  outputPath: string,
  options: {
    proposedStartSec: number;
    proposedEndSec: number;
    category: SoundCategory;
    eventId?: SoundEventId;
    eventClass?: EventImportanceClass;
    relativeGainDb?: number;
    targetPerceptualLufs?: number;
    preserveChannels: number;
    preserveWholeClip?: boolean;
    fadeInMs?: number;
    fadeOutMs?: number;
    signal?: AbortSignal;
  }
): Promise<MasterSegmentResult> {
  const resolvedEventId: SoundEventId = options.eventId ?? options.category;
  const eventSpec = SOUND_EVENT_MAP[resolvedEventId];
  const eventClass: EventImportanceClass = options.eventClass ?? eventSpec.importance;
  const classMastering = EVENT_IMPORTANCE_MASTERING[eventClass];
  const relativeGainDb = options.relativeGainDb ?? classMastering.relativeGainDb;

  const outChannels = options.preserveChannels >= 2 ? 2 : 1;
  const fullPcm = await decodeToFloat32Pcm(
    inputPath,
    TARGET_SAMPLE_RATE,
    outChannels,
    options.signal
  );

  const fullDsp = analyzePcmSignal(fullPcm, TARGET_SAMPLE_RATE, outChannels);
  // A reviewed whole cue can contain several hits separated by silence.
  // Do not infer an earlier ending for a file explicitly selected as one cue.
  const frames = Math.floor(fullPcm.length / outChannels);
  const snapped: SnappedCutResult = options.preserveWholeClip ? {
    startFrame: 0, endFrame: frames,
    startSec: 0, endSec: frames / TARGET_SAMPLE_RATE,
    snappedToTransient: false, isContinuousOst: false, extendedForNaturalDecay: false,
  } : snapCutPointsToSignal(
    fullPcm,
    TARGET_SAMPLE_RATE,
    outChannels,
    options.proposedStartSec,
    options.proposedEndSec,
    fullDsp,
    options.category,
    eventClass,
    resolvedEventId
  );

  const sliceStartSample = snapped.startFrame * outChannels;
  const sliceEndSample = snapped.endFrame * outChannels;
  const sliced = fullPcm.subarray(sliceStartSample, sliceEndSample);

  const appliedFadeInMs =
    options.fadeInMs !== undefined
      ? Math.round(clamp(options.fadeInMs, 2, classMastering.maxFadeInMs))
      : eventClass === 'micro'
      ? 3
      : options.category === 'start'
      ? 6
      : 10;

  // Enforce short natural fade-out: 30-80 ms for non-micro, 20-60 ms for micro
  const minFadeOutMs = eventClass === 'micro' ? 20 : 30;
  const maxFadeOutMs = Math.min(80, classMastering.maxFadeOutMs);
  const defaultFadeOutMs = snapped.isContinuousOst
    ? 75
    : eventClass === 'micro'
    ? 35
    : eventClass === 'interaction'
    ? 40
    : eventClass === 'functional'
    ? 55
    : 65;

  const appliedFadeOutMs =
    options.fadeOutMs !== undefined
      ? Math.round(clamp(options.fadeOutMs, minFadeOutMs, maxFadeOutMs))
      : defaultFadeOutMs;

  const masteredPcm = processMasterPcm(sliced, TARGET_SAMPLE_RATE, outChannels, options.category, {
    eventClass,
    relativeGainDb,
    targetPerceptualLufs: options.targetPerceptualLufs,
    fadeInMs: appliedFadeInMs,
    fadeOutMs: appliedFadeOutMs,
  });

  await writePcm16Wav(outputPath, masteredPcm, TARGET_SAMPLE_RATE, outChannels);
  const verified = await verifyWavFile(outputPath, {
    minDurationSec: eventClass === 'micro' || eventClass === 'interaction' ? 0.012 : 0.08,
  });

  // Check whether the untouched source immediately after the cut still had high un-decayed energy (discrete sounds)
  const preFadeLast50Db = computeWindowRmsDbfs(
    fullPcm,
    TARGET_SAMPLE_RATE,
    outChannels,
    Math.max(snapped.startSec, snapped.endSec - 0.05),
    snapped.endSec,
    fullDsp.dcOffset
  );
  const rawAfterCutDb =
    snapped.endSec + 0.02 < fullDsp.durationSec
      ? computeWindowRmsDbfs(
          fullPcm,
          TARGET_SAMPLE_RATE,
          outChannels,
          snapped.endSec,
          Math.min(fullDsp.durationSec, snapped.endSec + 0.06),
          fullDsp.dcOffset
        )
      : -120;

  const discreteMidTailCut =
    !snapped.isContinuousOst &&
    preFadeLast50Db > -38 &&
    rawAfterCutDb > -42 &&
    rawAfterCutDb >= preFadeLast50Db - 8;

  const tailCutDetected = Boolean(verified.report.tailCutDetected || discreteMidTailCut);
  verified.report.tailCutDetected = tailCutDetected;

  // Enforce minimum duration reporting ONLY on non-micro events (NEVER artificially stretch/pad/reverb/loop!)
  const measuredSec = verified.report.measuredDurationSec;
  const isMicro = eventClass === 'micro';
  const sourceTooShort = !isMicro && measuredSec < eventSpec.minPreferredSec - 0.002;
  const qualityTag: 'KAYNAK_KISA' | undefined = sourceTooShort ? 'KAYNAK_KISA' : undefined;
  const reviewStatus: 'OK' | 'NEEDS_REVIEW' = sourceTooShort ? 'NEEDS_REVIEW' : 'OK';

  let durationDeviationReason: string | undefined;
  if (sourceTooShort) {
    durationDeviationReason = `KAYNAK_KISA [${resolvedEventId}]: Doğal decay dahil tam kaynak süresi (${Math.round(
      measuredSec * 1000
    )} ms), tasarım alt sınırının (${Math.round(
      eventSpec.minPreferredSec * 1000
    )} ms) altında; yapay uzatma/reverb/loop uygulanmadı (NEEDS_REVIEW).`;
  } else if (!isMicro && measuredSec > eventSpec.maxPreferredSec + 0.005) {
    durationDeviationReason = `[${resolvedEventId}] Doğal decay kuyruğu (-50 dBFS) korunarak ${measuredSec.toFixed(
      2
    )}s olarak bırakıldı (tasarım hedefi ${eventSpec.minPreferredSec}–${eventSpec.maxPreferredSec}s).`;
  }

  return {
    snappedStartSec: snapped.startSec,
    snappedEndSec: snapped.endSec,
    snappedToTransient: snapped.snappedToTransient,
    appliedFadeInMs,
    appliedFadeOutMs,
    eventClass,
    relativeGainDb,
    sha256: verified.sha256,
    verification: verified.report,
    waveformPeaks: verified.waveformPeaks,
    isContinuousOst: snapped.isContinuousOst,
    extendedForNaturalDecay: snapped.extendedForNaturalDecay,
    tailCutDetected,
    sourceTooShort: sourceTooShort || undefined,
    qualityTag,
    reviewStatus,
    durationDeviationReason,
  };
}

/**
 * Encodes a mono WAV file into a compact Playground-friendly MP3 analysis copy (24 kHz, 96 kbps).
 * Original master files are NEVER modified.
 */
export async function encodeWavToCompactMp3(
  inputWavPath: string,
  outputMp3Path: string,
  signal?: AbortSignal
): Promise<number> {
  await fs.mkdir(path.dirname(outputMp3Path), { recursive: true });
  await execFileAsync(
    FFMPEG_BIN,
    [
      '-y',
      '-v',
      'error',
      '-i',
      inputWavPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '24000',
      '-b:a',
      '96k',
      outputMp3Path,
    ],
    { timeout: 60000, signal }
  );
  const stat = await fs.stat(outputMp3Path);
  return stat.size;
}

/**
 * Generates 3–6 intelligent slice suggestions for long OST/soundtrack or compilation files:
 * - Looks for natural silence/breath pauses (<= -40 dBFS or >= 14 dB RMS dip)
 * - Falls back to musical phrase cadence windows sized around `SOUND_EVENT_MAP[eventId]`
 * - Always respects natural decay tail bounds (-50 dBFS) and clamps duration <= 15s.
 */
export function detectSilenceSliceSuggestions(
  samples: Float32Array,
  sampleRateHz: number,
  channels: number,
  dsp: DspSignalAnalysis,
  eventId: SoundEventId = 'start'
): SilenceSliceSuggestion[] {
  const safeChannels = Math.max(1, channels);
  const totalFrames = Math.floor(samples.length / safeChannels);
  const totalDurationSec = totalFrames / sampleRateHz;
  const spec = SOUND_EVENT_MAP[eventId];

  if (totalDurationSec <= 0.1) return [];

  // Short files (< 14s) get one clean natural-decay suggestion from active onset
  if (totalDurationSec <= Math.max(8, spec.maxPreferredSec * 1.6)) {
    const natural = resolveNaturalClipBounds(
      samples,
      sampleRateHz,
      safeChannels,
      Math.max(0, dsp.activeStartSec - 0.01),
      totalDurationSec,
      dsp,
      eventId
    );
    const dur = Math.max(0.05, Number((natural.endSec - natural.startSec).toFixed(3)));
    const peak = computeWindowRmsDbfs(
      samples,
      sampleRateHz,
      safeChannels,
      natural.startSec,
      natural.endSec,
      dsp.dcOffset
    );
    return [
      {
        index: 1,
        startSec: natural.startSec,
        endSec: natural.endSec,
        durationSec: dur,
        peakDbfs: peak,
        hasNaturalDecay: !natural.isContinuousOst,
        labelTr: `Tam Doğal Kesit · ${natural.startSec.toFixed(2)}–${natural.endSec.toFixed(2)} s (${dur.toFixed(2)} s)`,
      },
    ];
  }

  // Compute 20ms RMS envelope for long files
  const hopFrames = Math.max(1, Math.floor(sampleRateHz * 0.02));
  const numWindows = Math.max(1, Math.ceil(totalFrames / hopFrames));
  const envDb = new Float32Array(numWindows);
  for (let w = 0; w < numWindows; w++) {
    const sF = w * hopFrames;
    const eF = Math.min(totalFrames, sF + hopFrames);
    let sq = 0;
    let cnt = 0;
    for (let f = sF; f < eF; f++) {
      for (let ch = 0; ch < safeChannels; ch++) {
        const v = samples[f * safeChannels + ch] - dsp.dcOffset;
        if (Number.isFinite(v)) {
          sq += v * v;
          cnt++;
        }
      }
    }
    envDb[w] = cnt > 0 ? linearToDbfs(Math.sqrt(sq / cnt)) : -120;
  }

  const silenceFloorDb = Math.min(-36, dsp.rmsDbfs - 14);
  const pauseWindows: Array<{ startSec: number; endSec: number }> = [];
  let inPauseStart = -1;
  for (let w = 0; w < numWindows; w++) {
    if (envDb[w] <= silenceFloorDb) {
      if (inPauseStart === -1) inPauseStart = w;
    } else if (inPauseStart !== -1) {
      if (w - inPauseStart >= 10) {
        // >= 200ms silence pause
        pauseWindows.push({
          startSec: Number((inPauseStart * 0.02).toFixed(2)),
          endSec: Number((w * 0.02).toFixed(2)),
        });
      }
      inPauseStart = -1;
    }
  }

  const suggestions: SilenceSliceSuggestion[] = [];
  const targetMin = Math.max(0.25, spec.minPreferredSec);
  const targetMax = Math.min(14.5, Math.max(targetMin + 0.6, spec.maxPreferredSec + 0.8));
  const idealDur = clamp(spec.idealSec, targetMin, targetMax);

  // 1. Build segments between real silence pauses if present
  if (pauseWindows.length > 0) {
    let cursor = Math.max(0, dsp.activeStartSec - 0.02);
    for (const p of pauseWindows) {
      if (p.startSec - cursor >= targetMin * 0.8) {
        const cappedEnd = Math.min(p.startSec + 0.05, cursor + targetMax);
        const startSec = Number(cursor.toFixed(2));
        const endSec = Number(cappedEnd.toFixed(2));
        const dur = Number((endSec - startSec).toFixed(2));
        if (dur >= 0.2) {
          suggestions.push({
            index: suggestions.length + 1,
            startSec,
            endSec,
            durationSec: dur,
            peakDbfs: computeWindowRmsDbfs(samples, sampleRateHz, safeChannels, startSec, endSec, dsp.dcOffset),
            hasNaturalDecay: true,
            labelTr: `Sessizlik Bölümü ${suggestions.length + 1} · ${startSec.toFixed(2)}–${endSec.toFixed(2)} s (${dur.toFixed(2)} s)`,
          });
        }
      }
      cursor = p.endSec;
      if (suggestions.length >= 6) break;
    }
  }

  // 2. If continuous OST (few/no hard silences), scan 4 musical cadence regions across the track
  if (suggestions.length < 3) {
    const candidateAnchors = [
      Math.max(0, dsp.activeStartSec - 0.02),
      Math.max(0, totalDurationSec * 0.18),
      Math.max(0, totalDurationSec * 0.42),
      Math.max(0, totalDurationSec * 0.68),
      Math.max(0, totalDurationSec - targetMax - 0.2),
    ];

    for (const anchor of candidateAnchors) {
      if (suggestions.length >= 5) break;
      const startSec = Number(clamp(anchor, 0, Math.max(0, totalDurationSec - targetMin)).toFixed(2));
      if (suggestions.some((s) => Math.abs(s.startSec - startSec) < 2.0)) continue;

      const resolved = resolveNaturalClipBounds(
        samples,
        sampleRateHz,
        safeChannels,
        startSec,
        Math.min(totalDurationSec, startSec + idealDur),
        dsp,
        eventId
      );
      const endSec = Number(Math.min(totalDurationSec, resolved.endSec, startSec + 14.5).toFixed(2));
      const dur = Number((endSec - startSec).toFixed(2));
      if (dur < 0.2) continue;
      suggestions.push({
        index: suggestions.length + 1,
        startSec,
        endSec,
        durationSec: dur,
        peakDbfs: computeWindowRmsDbfs(samples, sampleRateHz, safeChannels, startSec, endSec, dsp.dcOffset),
        hasNaturalDecay: !resolved.isContinuousOst,
        labelTr: `${resolved.isContinuousOst ? 'Müzikal Cümle' : 'Doğal Kesit'} ${suggestions.length + 1} · ${startSec.toFixed(2)}–${endSec.toFixed(2)} s (${dur.toFixed(2)} s)`,
      });
    }
  }

  return suggestions.slice(0, 6);
}

/**
 * Renders a bounded WAV audio slice in memory via FFmpeg for live browser preview.
 * Does NOT alter the original candidate file on disk.
 */
export async function renderPreviewSliceWavBuffer(
  inputPath: string,
  options: {
    startSec: number;
    endSec: number;
    fadeInMs?: number;
    fadeOutMs?: number;
    signal?: AbortSignal;
  }
): Promise<Buffer> {
  const startSec = Math.max(0, options.startSec);
  const rawDur = Math.max(0.05, Math.min(20, options.endSec - startSec));
  const fadeInSec = clamp(options.fadeInMs ?? 8, 0, 500) / 1000;
  const fadeOutSec = clamp(options.fadeOutMs ?? 60, 0, 1500) / 1000;
  const fadeOutStart = Math.max(0, rawDur - fadeOutSec);

  const filters: string[] = [];
  if (fadeInSec > 0.001) {
    filters.push(`afade=t=in:st=0:d=${fadeInSec.toFixed(3)}`);
  }
  if (fadeOutSec > 0.005 && rawDur > fadeOutSec) {
    filters.push(`afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeOutSec.toFixed(3)}`);
  }

  const args = [
    '-v',
    'error',
    '-ss',
    startSec.toFixed(3),
    '-t',
    rawDur.toFixed(3),
    '-i',
    inputPath,
    '-vn',
    ...(filters.length > 0 ? ['-af', filters.join(',')] : []),
    '-ar',
    String(TARGET_SAMPLE_RATE),
    '-acodec',
    'pcm_s16le',
    '-f',
    'wav',
    'pipe:1',
  ];

  const { stdout } = await execFileAsync(FFMPEG_BIN, args, {
    encoding: 'buffer',
    maxBuffer: 24 * 1024 * 1024,
    timeout: 20000,
    signal: options.signal,
  });

  return stdout as unknown as Buffer;
}

