import crypto from 'node:crypto';
import path from 'node:path';
import { DURATION_RULES, GAME_THEME_MAP } from './themes';
import { EVENT_IMPORTANCE_MASTERING, SOUND_EVENT_MAP } from './taxonomy';
import type {
  AudioSegmentWindow,
  CandidateCatalogSection,
  CandidateReliabilityBadge,
  DurationWindowStatus,
  EventImportanceClass,
  GameCode,
  SoundCategory,
  SoundEventId,
  SourceAuthenticityClass,
  SourceOriginType,
} from './types';

export const ALLOWED_AUDIO_HOSTS = new Set<string>([
  'freesound.org',
  'www.freesound.org',
  'cdn.freesound.org',
  'archive.org',
  'www.archive.org',
  'sounddb.redmodding.org',
  'sounddb.zhincore.eu',
  'static.zhincore.eu',
  'wiki.redmodding.org',
  'six.mics.dev',
  'www.rockstargames.com',
  'github.com',
  'api.github.com',
  'raw.githubusercontent.com',
  'openrage.dev',
  'www.rdr2mods.com',
  'cdprojektred.atlassian.net',
  'ndahn.github.io',
  'eldenring.bn-ent.net',
  'gamemusic.bn-ent.net',
  'www.stephenschappler.com',
  'www.playstation.com',
  'www.kojimaproductions.jp',
  'lasonotheque.org',
  'www.lasonotheque.org',
  'bigsoundbank.com',
  'www.bigsoundbank.com',
  'kenney.nl',
  'www.kenney.nl',
  'upload.wikimedia.org',
  'commons.wikimedia.org',
  'opengameart.org',
  'www.opengameart.org',
  'myinstants.com',
  'www.myinstants.com',
  '101soundboards.com',
  'www.101soundboards.com',
  'tank.101soundboards.com',
  'mixkit.co',
  'www.mixkit.co',
  'assets.mixkit.co',
]);

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function computeSha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export interface MagicByteCheckResult {
  valid: boolean;
  detectedFormat: 'wav' | 'ogg' | 'mp3' | 'flac' | 'm4a' | 'aiff' | 'zip' | 'html' | 'json' | 'unknown';
  reason?: string;
}

/**
 * Inspects real binary magic bytes so HTTP 200 HTML/JSON error pages are NEVER treated as audio.
 */
export function detectAudioMagicBytes(buffer: Buffer): MagicByteCheckResult {
  if (!buffer || buffer.byteLength < 12) {
    return {
      valid: false,
      detectedFormat: 'unknown',
      reason: 'Dosya geçerli ses başlığı için fazla küçük (<12 bayt).',
    };
  }

  const headAscii = buffer.toString('ascii', 0, Math.min(32, buffer.byteLength));
  const headTrim = headAscii.trimStart().toLowerCase();

  if (headTrim.startsWith('<!doctype') || headTrim.startsWith('<html') || headTrim.startsWith('<htm')) {
    return {
      valid: false,
      detectedFormat: 'html',
      reason: 'İndirilen içerik ses değil, HTML sayfası (magic bytes: <html).',
    };
  }

  if (headTrim.startsWith('{') || headTrim.startsWith('[')) {
    return {
      valid: false,
      detectedFormat: 'json',
      reason: 'İndirilen içerik ses değil, JSON metni.',
    };
  }

  // RIFF....WAVE
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE') {
    return { valid: true, detectedFormat: 'wav' };
  }

  // OggS (Ogg Vorbis / Opus)
  if (buffer.toString('ascii', 0, 4) === 'OggS') {
    return { valid: true, detectedFormat: 'ogg' };
  }

  // fLaC
  if (buffer.toString('ascii', 0, 4) === 'fLaC') {
    return { valid: true, detectedFormat: 'flac' };
  }

  // FORM....AIFF / AIFC
  if (
    buffer.toString('ascii', 0, 4) === 'FORM' &&
    (buffer.toString('ascii', 8, 12) === 'AIFF' || buffer.toString('ascii', 8, 12) === 'AIFC')
  ) {
    return { valid: true, detectedFormat: 'aiff' };
  }

  // MP3: ID3 tag or MPEG frame sync (0xFF 0xE0 mask)
  if (
    buffer.toString('ascii', 0, 3) === 'ID3' ||
    (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)
  ) {
    return { valid: true, detectedFormat: 'mp3' };
  }

  // M4A / MP4 ISO BMFF (....ftyp)
  if (buffer.toString('ascii', 4, 8) === 'ftyp') {
    return { valid: true, detectedFormat: 'm4a' };
  }

  // ZIP archive (PK\x03\x04)
  if (buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
    return {
      valid: false,
      detectedFormat: 'zip',
      reason: 'Dosya doğrudan ses değil, ZIP arşivi (önce arşiv açılmalı).',
    };
  }

  return {
    valid: false,
    detectedFormat: 'unknown',
    reason: `Tanınmayan veya desteklenmeyen ikili dosya başlığı (0x${buffer
      .subarray(0, 4)
      .toString('hex')}).`,
  };
}

export function extractMaxCandidateNumber(
  gameCode: GameCode,
  items: Iterable<string>
): number {
  const prefix = gameCode==='paper'?'PP':GAME_THEME_MAP[gameCode].idPrefix;
  let maxNum = 0;
  // Matches exact candidate IDs (e.g. DS015) and disk filename prefixes (e.g. DS015_foo.mp3)
  const regex = new RegExp(`^${prefix}(\\d+)(?:$|[_.-])`);
  for (const raw of items) {
    const base = path.basename(String(raw).replace(/[\\/]+/g, '/'));
    const match = base.match(regex);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return maxNum;
}

export function allocateNextCandidateId(
  gameCode: GameCode,
  existingIds: Iterable<string>,
  options?: {
    diskFilenames?: Iterable<string>;
    minFloorNumber?: number;
  }
): string {
  const prefix = gameCode==='paper'?'PP':GAME_THEME_MAP[gameCode].idPrefix;
  let maxNum = extractMaxCandidateNumber(gameCode, existingIds);
  if (options?.diskFilenames) {
    const diskMax = extractMaxCandidateNumber(gameCode, options.diskFilenames);
    if (diskMax > maxNum) maxNum = diskMax;
  }
  if (
    typeof options?.minFloorNumber === 'number' &&
    Number.isFinite(options.minFloorNumber) &&
    options.minFloorNumber > maxNum
  ) {
    maxNum = Math.floor(options.minFloorNumber);
  }
  return `${prefix}${String(maxNum + 1).padStart(3, '0')}`;
}

export function allocateNextReferenceId(existingRefIds: Iterable<string>): string {
  let maxNum = 0;
  for (const id of existingRefIds) {
    const match = id.match(/^REF(\d+)$/);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `REF${String(maxNum + 1).padStart(3, '0')}`;
}

export interface SourceClassInferenceContext {
  referenceMatched?: boolean;
  antiSlopBlocked?: boolean;
}

export function inferSourceAuthenticityClass(
  originType: SourceOriginType,
  explicitClass?: SourceAuthenticityClass,
  sourceName?: string,
  context?: SourceClassInferenceContext
): SourceAuthenticityClass {
  if (explicitClass) return explicitClass;
  if (originType === 'original_game') return 'A';
  if (originType === 'original_soundtrack') return 'C';
  if (originType === 'user_upload') return 'B';
  if (originType === 'licensed_alternative') {
    if (context?.antiSlopBlocked) return 'E';
    if (context?.referenceMatched) return 'D';
    if (sourceName && /lasonotheque|kenney|opengameart/i.test(sourceName)) {
      return 'D';
    }
    return 'E';
  }
  return 'F';
}

/**
 * Narrow license-gate exception for Pass-1/Pass-2 mastering:
 * `licenseVerified === false` is permitted ONLY when ALL four conditions hold:
 * 1) sourceClass is 'A' or 'B'
 * 2) originType is 'original_game'
 * 3) candidate is NOT a reference (`isReference !== true`)
 * 4) candidate is explicitly flagged `personalUseOnly === true`
 */
export function isUnverifiedPersonalOriginalAllowed(input: {
  sourceClass?: SourceAuthenticityClass;
  originType?: SourceOriginType;
  isReference?: boolean;
  personalUseOnly?: boolean;
}): boolean {
  return (
    (input.sourceClass === 'A' || input.sourceClass === 'B') &&
    input.originType === 'original_game' &&
    input.isReference !== true &&
    input.personalUseOnly === true
  );
}

/**
 * Controlled Class C soundtrack-slice gate:
 * Full soundtrack songs as references (`isReference === true`) remain blocked from auto Pass-1 selection,
 * while bounded extracted slices (`!isReference` or explicit Soundtrack Slice Selector) with
 * `personalUseOnly === true` are permitted up to event max duration (capped at 15s).
 */
export function isSoundtrackSliceAllowed(input: {
  sourceClass?: SourceAuthenticityClass;
  originType?: SourceOriginType;
  isReference?: boolean;
  personalUseOnly?: boolean;
  sliceDurationSec?: number;
  maxAllowedSec?: number;
}): boolean {
  const isClassC = input.sourceClass === 'C' || input.originType === 'original_soundtrack';
  if (!isClassC) return false;
  if (input.isReference === true) return false;
  if (input.personalUseOnly !== true) return false;
  if (typeof input.sliceDurationSec !== 'number' || !Number.isFinite(input.sliceDurationSec)) {
    return false;
  }
  const ceiling = Math.min(15, Math.max(1.5, input.maxAllowedSec ?? 12));
  return input.sliceDurationSec >= 0.015 && input.sliceDurationSec <= ceiling + 0.15;
}

export interface SeriesGameMatchResult {
  matchStatus: 'exact_target_game' | 'other_game_in_series' | 'unofficial_fan_or_commentary';
  gameVersion: string;
  reason?: string;
}

/**
 * 1c Game/Version Tag Verification:
 * Strictly separates the target game from prior games in the same franchise or unofficial/fan uploads:
 * - GTA VI: only official GTA VI trailer music / official GTA 6 assets count as `exact_target_game`;
 *   GTA V, GTA Online, Vice City (2002), San Andreas, GTA IV -> `other_game_in_series`;
 *   fan albums / gameplay commentary -> `unofficial_fan_or_commentary`.
 * - DS2: Death Stranding 1 (`Death Stranding` / `ds_ringtone` / `deathstrandingsoundtrack`) -> `other_game_in_series` (`Death Stranding (1)`).
 * - Witcher 3: Witcher 1, Witcher 2, standalone Gwent/Thronebreaker -> `other_game_in_series`.
 * - RDR2: Red Dead Redemption (1, 2010), Undead Nightmare, Red Dead Revolver -> `other_game_in_series`.
 */
export function classifySeriesGameMatch(input: {
  gameCode: GameCode;
  title?: string;
  sourceUrl?: string;
  sourceName?: string;
  tags?: string[];
  gameVersion?: string;
}): SeriesGameMatchResult {
  const combined = `${input.title ?? ''} ${input.sourceUrl ?? ''} ${input.sourceName ?? ''} ${(
    input.tags ?? []
  ).join(' ')} ${input.gameVersion ?? ''}`
    .toLowerCase()
    .replace(/[_-]+/g, ' ');

  const isPodcastOrCommentary =
    /\b(hpr\d+|hacker public radio|vok \d+|podcast|let'?s play|w commentary|commentary|gameplay footage|review|episode \d+)\b/i.test(
      combined
    );

  if (input.gameCode === 'cyberpunk') {
    if (isPodcastOrCommentary) {
      return {
        matchStatus: 'unofficial_fan_or_commentary',
        gameVersion: 'Yorum / Podcast (Cyberpunk 2077)',
        reason: 'Doğrulanmadı: Podcast / yorum kaydı (oyun içi veya resmi OST değil)',
      };
    }
    if (/\bcyberpunk 2020\b/.test(combined) && !/\b2077\b/.test(combined)) {
      return {
        matchStatus: 'other_game_in_series',
        gameVersion: 'Cyberpunk 2020',
        reason: 'Başka oyun/sürüm: Cyberpunk 2020',
      };
    }
    return {
      matchStatus: 'exact_target_game',
      gameVersion: 'Cyberpunk 2077',
    };
  }

  if (input.gameCode === 'gta6') {
    if (isPodcastOrCommentary) {
      return {
        matchStatus: 'unofficial_fan_or_commentary',
        gameVersion: 'Gayriresmî Yorum / Video Kesiti',
        reason: 'Doğrulanmadı: Gayriresmî video / yorum kaydı',
      };
    }
    if (/\b(gta v|grand theft auto v|gta 5|grand theft auto 5|gta online)\b/.test(combined)) {
      return {
        matchStatus: 'other_game_in_series',
        gameVersion: 'GTA V / Online',
        reason: 'Başka oyun: GTA V / GTA Online (GTA VI sayılmaz)',
      };
    }
    if (
      /\bvice city\b/.test(combined) &&
      !/\b(gta vi|gta 6|grand theft auto vi|grand theft auto 6|official trailer|resmi fragman)\b/.test(
        combined
      )
    ) {
      return {
        matchStatus: 'other_game_in_series',
        gameVersion: 'GTA: Vice City',
        reason: 'Başka oyun: GTA: Vice City (GTA VI sayılmaz)',
      };
    }
    if (
      /\b(san andreas|gta iv|grand theft auto iv|gta 4|gta iii|gta 3|liberty city|chinatown wars)\b/.test(
        combined
      )
    ) {
      return {
        matchStatus: 'other_game_in_series',
        gameVersion: 'Eski GTA Oyunu',
        reason: 'Başka oyun: Eski seri oyunu (GTA VI sayılmaz)',
      };
    }
    // Unofficial / fan albums / AI mixtapes pretending to be "GTA VI: The Album / The Singles"
    if (
      /\b(gta6singles|the album|the singles|starting from zero|future metro boomin|ahh yea|fan made|fanmade|fan ost|concept soundtrack|concept ost|type beat)\b/.test(
        combined
      )
    ) {
      return {
        matchStatus: 'unofficial_fan_or_commentary',
        gameVersion: 'Gayriresmî / Hayran Albümü (GTA VI)',
        reason: 'Doğrulanmadı: GTA VI hayran / gayriresmî derleme (resmî OST değil)',
      };
    }
    // Official GTA VI signals (resmi fragman müziği / trailer tracks / verified Rockstar GTA VI)
    if (
      /\b(hot together|love is a long road|resmi fragman|official trailer|trailer 1|trailer 2)\b/.test(
        combined
      )
    ) {
      return {
        matchStatus: 'exact_target_game',
        gameVersion: 'GTA VI (Resmi Fragman Müziği)',
      };
    }
    // Any remaining Archive.org GTA VI item without official trailer verification is treated cautiously
    if (/archive\.org/.test(combined)) {
      return {
        matchStatus: 'unofficial_fan_or_commentary',
        gameVersion: 'Doğrulanmamış GTA VI Yüklemesi',
        reason: 'Doğrulanmadı: Resmî GTA VI fragman/oyun sesi doğrulaması yok',
      };
    }
    return {
      matchStatus: 'exact_target_game',
      gameVersion: 'GTA VI',
    };
  }

  if (input.gameCode === 'ds2') {
    if (isPodcastOrCommentary) {
      return {
        matchStatus: 'unofficial_fan_or_commentary',
        gameVersion: 'Yorum / Let’s Play (DS2)',
        reason: 'Doğrulanmadı: Let’s Play / yorum kaydı',
      };
    }
    const isDs2Explicit =
      /\b(death stranding 2|ds2|on the beach|dhv magellan|magellan horn|dhvmagellan)\b/.test(
        combined
      );
    const isDs1Marker =
      /\b(death stranding|deathstrandingsoundtrack|death stranding ringtones|ds ringtone|once, there was an explosion|once there was an explosion|alone we have no future|bridges|soulless meat puppet|beached things|chiral carcass|heartman|deadman)\b/.test(
        combined
      );
    if (!isDs2Explicit && isDs1Marker) {
      return {
        matchStatus: 'other_game_in_series',
        gameVersion: 'Death Stranding (1)',
        reason: 'Başka oyun: Death Stranding (1) — DS2 orijinali sayılmaz',
      };
    }
    return {
      matchStatus: 'exact_target_game',
      gameVersion: 'Death Stranding 2: On The Beach',
    };
  }

  if (input.gameCode === 'witcher3') {
    if (isPodcastOrCommentary) {
      return {
        matchStatus: 'unofficial_fan_or_commentary',
        gameVersion: 'Yorum / Podcast',
        reason: 'Doğrulanmadı: Podcast / yorum kaydı',
      };
    }
    const isW3Explicit = /\b(witcher 3|wild hunt|blood and wine|hearts of stone|kaer morhen|silver for monsters|steel for humans|lullaby of woe|spikeroog)\b/.test(
      combined
    );
    if (!isW3Explicit) {
      if (/\b(witcher 2|witcher ii|assassins of kings)\b/.test(combined)) {
        return {
          matchStatus: 'other_game_in_series',
          gameVersion: 'The Witcher 2',
          reason: 'Başka oyun: The Witcher 2 (Witcher 3 sayılmaz)',
        };
      }
      if (/\b(witcher 1|witcher i|the witcher soundtrack|enhanced edition)\b/.test(combined)) {
        return {
          matchStatus: 'other_game_in_series',
          gameVersion: 'The Witcher (1)',
          reason: 'Başka oyun: The Witcher (1) (Witcher 3 sayılmaz)',
        };
      }
      if (/\b(thronebreaker|gwent standalone|gwent: the witcher card game|gwent card game)\b/.test(combined)) {
        return {
          matchStatus: 'other_game_in_series',
          gameVersion: 'Gwent Standalone / Thronebreaker',
          reason: 'Başka oyun: Gwent Standalone / Thronebreaker (Witcher 3 sayılmaz)',
        };
      }
    }
    return {
      matchStatus: 'exact_target_game',
      gameVersion: 'The Witcher 3: Wild Hunt',
    };
  }

  if (input.gameCode === 'rdr2') {
    if (isPodcastOrCommentary) {
      return {
        matchStatus: 'unofficial_fan_or_commentary',
        gameVersion: 'Yorum / Podcast (RDR)',
        reason: 'Doğrulanmadı: Podcast / yorum kaydı',
      };
    }
    const isRdr2Explicit =
      /\b(red dead redemption 2|red dead redemption ii|rdr2|rdr 2|rdr ii|2018|2019|unshaken|moonlight|that's the way it is|thats the way it is|american venom|mountain finale|mountain banjo|mountain hymn|colter|arthur morgan|dead eye|high honor|low honor|low honour)\b/.test(
        combined
      );
    if (
      !isRdr2Explicit &&
      /\b(red dead redemption|red dead revolver|born unto trouble|undead nightmare|rdr1|rdr 1|2010)\b/.test(
        combined
      )
    ) {
      return {
        matchStatus: 'other_game_in_series',
        gameVersion: 'Red Dead Redemption (1, 2010)',
        reason: 'Başka oyun: Red Dead Redemption (1) — RDR2 sayılmaz',
      };
    }
    return {
      matchStatus: 'exact_target_game',
      gameVersion: 'Red Dead Redemption 2',
    };
  }

  if (input.gameCode === 'eldenring') {
    if (isPodcastOrCommentary) {
      return {
        matchStatus: 'unofficial_fan_or_commentary',
        gameVersion: 'Yorum / Podcast',
        reason: 'Doğrulanmadı: Podcast / yorum kaydı',
      };
    }
    if (/\bnightreign\b/.test(combined)) {
      return {
        matchStatus: 'other_game_in_series',
        gameVersion: 'Elden Ring Nightreign',
        reason: 'Başka oyun/yan sürüm: Elden Ring Nightreign',
      };
    }
    if (
      /\b(dark souls|bloodborne|sekiro|demon's souls)\b/.test(combined) &&
      !/\belden ring\b/.test(combined)
    ) {
      return {
        matchStatus: 'other_game_in_series',
        gameVersion: 'Başka FromSoftware Oyunu',
        reason: 'Başka oyun: Elden Ring dışında seri oyunu',
      };
    }
    return {
      matchStatus: 'exact_target_game',
      gameVersion: 'Elden Ring',
    };
  }

  return {
    matchStatus: 'exact_target_game',
    gameVersion: 'Paper / Organik CC0',
  };
}

export interface OfficialOstVerificationInput {
  gameCode: GameCode;
  title?: string;
  sourceUrl?: string;
  sourceName?: string;
  sourceAuthor?: string;
  sourceAlbum?: string;
  sourcePublisher?: string;
  sourceCollection?: string[];
  sourceUploader?: string;
  fileArtist?: string;
  fileAlbum?: string;
  tags?: string[];
  originType?: SourceOriginType;
  sourceClass?: SourceAuthenticityClass;
  officialOstVerified?: boolean;
}

export interface OfficialOstVerificationResult {
  verified: boolean;
  reason: string;
  matchedEvidence?: string;
}

const UNOFFICIAL_OST_ARRANGEMENT_RE =
  /\b(cover|version|remix|rework|reimagined|piano|cello|violin|guitar\s+cover|acoustic\s+cover|tribute|lo[\s-]*fi|orchestral|8[\s-]*bit|chiptune|instrumental|karaoke|fan[\s_-]*made|fanmade|fan[\s_-]*ost|unreleased|unofficial|concept|bootleg|type\s+beat|nightcore|slowed|reverb|mashup|synthesia|midi|extended)\b/i;

const PLACEHOLDER_AUTHOR_RE =
  /^(archive\.org uploader|nothing|unknown|none|n\/a|various artists|community|uploader|youtube|cyberpunk 2077 \(?ost\)?|gta vi)$/i;

const OFFICIAL_OST_PROOFS: Record<
  GameCode,
  {
    creatorsOrPublishers: RegExp;
    albumsOrIdentifiers: RegExp;
  }
> = {
  cyberpunk: {
    creatorsOrPublishers:
      /\b(marcin przyby[lł]owicz|p\.?\s*t\.?\s*adamczyk|piotr t\.?\s*adamczyk|paul leonard[\s-]+morgan|cd projekt|cdpr|dawid podsiad[lł]o|lakeshore records|milan records|refused)\b/i,
    albumsOrIdentifiers:
      /\b(cyberpunk 2077.*original (game )?soundtrack|cyberpunk 2077.*original score|cyberpunk 2077 soundtrack cd flac|5th anniversary collector.*usb drive rip|cyberpunk 2077 soundtrack cd|cyberpunk 2077 202406|19 p\.? t\.? adamczyk rite of passage|dawid podsiadlo pt adamczyk phantom liberty|cyberpunk 2077 original score 202609|cyberpunk 2077 soundtrack wav usb)\b/i,
  },
  rdr2: {
    creatorsOrPublishers:
      /\b(woody jackson|daniel lanois|rockstar games|rockstar|lakeshore records|d'angelo|rhiannon giddens|willie nelson|josh homme|colin stetson|david ferguson|jon theodore|senyawa)\b/i,
    albumsOrIdentifiers:
      /\b(the music of red dead redemption 2|red dead redemption 2.*original score|red dead redemption 2.*original soundtrack|red dead redemption ii.*soundtrack)\b/i,
  },
  witcher3: {
    creatorsOrPublishers:
      /\b(marcin przyby[lł]owicz|mikolai stroinski|miko[lł]aj stroi[nń]ski|percival|piotr musia[lł]|cd projekt|cdpr)\b/i,
    albumsOrIdentifiers:
      /\b(the witcher 3:\s*wild hunt|hearts of stone|blood and wine|witcher30st|the witcher 3 wild hunt soundtrack)\b/i,
  },
  eldenring: {
    creatorsOrPublishers:
      /\b(tsukasa saitoh|shoi miyazawa|yuka kitamura|yoshimi kudo|tai tomisawa|fromsoftware|from software|bandai namco)\b/i,
    albumsOrIdentifiers:
      /\b(elden ring \(original game soundtrack\)|elden ring original game soundtrack|shadow of the erdtree)/i,
  },
  gta6: {
    creatorsOrPublishers: /\b(tom petty|pointer sisters|wang chung)\b/i,
    albumsOrIdentifiers: /\b(hot together|love is a long road|resmi fragman|official trailer)\b/i,
  },
  ds2: {
    creatorsOrPublishers:
      /\b(kojima productions|ludvig forssell|woodkid|low roar|silent poets|sony interactive entertainment)\b/i,
    albumsOrIdentifiers:
      /\b(dhv magellan horn jingle sounds|dhv magellan|death stranding 2.*original (game )?soundtrack|on the beach.*soundtrack)\b/i,
  },
  paper: {
    creatorsOrPublishers: /\b(la sonoth[eè]que|lasonotheque|kenney|bigsoundbank)\b/i,
    albumsOrIdentifiers: /\b(interface sounds|bigsoundbank)\b/i,
  },
};

/**
 * 7-Theme Official OST Provenance Verifier:
 * Prevents unofficial fan uploads / cello covers / remixes / unverified Archive.org OST items
 * from automatically getting Class C / `game_own` status.
 * Unverified items remain visible and manually selectable under Class F (`community_soundboard`)
 * with the "Resmî olduğu doğrulanmadı" label.
 */
export function verifyOfficialOstProvenance(
  input: OfficialOstVerificationInput
): OfficialOstVerificationResult {
  if (input.officialOstVerified === false) {
    return {
      verified: false,
      reason: 'Resmî olduğu doğrulanmadı (resmî albüm/besteci kanıtı eksik)',
    };
  }

  const normalize = (val?: string) => (val ?? '').replace(/[_-]+/g, ' ').trim();
  const titleText = normalize(input.title);
  const urlText = normalize(input.sourceUrl);
  const albumText = normalize(input.fileAlbum || input.sourceAlbum);
  const tagsText = normalize((input.tags ?? []).join(' '));
  const arrangementCorpus = `${titleText} ${albumText} ${urlText} ${tagsText}`;

  const badMatch = arrangementCorpus.match(UNOFFICIAL_OST_ARRANGEMENT_RE);
  if (badMatch) {
    return {
      verified: false,
      reason: `Resmî olduğu doğrulanmadı (${badMatch[1]} / gayriresmî sürüm işareti)`,
    };
  }

  // Strict GTA VI fan compilation guard even if uploader wrote Rockstar Games in creator
  if (input.gameCode === 'gta6') {
    const colText = normalize((input.sourceCollection ?? []).join(' '));
    if (
      /\b(gta6singles|the singles|the album|starting from zero|yuno miles|vaporwave|vapor vault)\b/i.test(
        `${arrangementCorpus} ${colText}`
      )
    ) {
      return {
        verified: false,
        reason: 'Resmî olduğu doğrulanmadı (GTA VI gayriresmî/hayran albümü)',
      };
    }
  }

  const proofs = OFFICIAL_OST_PROOFS[input.gameCode];
  const rawAuthor = (input.sourceAuthor ?? '').trim();
  const cleanAuthor = PLACEHOLDER_AUTHOR_RE.test(rawAuthor) ? '' : normalize(rawAuthor);
  const structuredCreators = `${cleanAuthor} ${normalize(input.fileArtist)} ${normalize(
    input.sourcePublisher
  )}`.trim();
  const structuredAlbumsAndIds = `${normalize(input.fileAlbum)} ${normalize(
    input.sourceAlbum
  )} ${urlText}`.trim();

  const hasOfficialCreator = proofs.creatorsOrPublishers.test(structuredCreators);
  const creatorMatch = hasOfficialCreator
    ? structuredCreators.match(proofs.creatorsOrPublishers)
    : null;
  const publisherText = normalize(input.sourcePublisher);
  const hasOfficialPublisher =
    publisherText.length > 0 && proofs.creatorsOrPublishers.test(publisherText);
  const hasOfficialAlbumOrId = proofs.albumsOrIdentifiers.test(structuredAlbumsAndIds);
  const albumMatch = hasOfficialAlbumOrId
    ? structuredAlbumsAndIds.match(proofs.albumsOrIdentifiers)
    : null;
  const hasOfficialTitle =
    (input.gameCode === 'gta6' || input.gameCode === 'ds2') &&
    proofs.albumsOrIdentifiers.test(titleText);
  const titleMatch = hasOfficialTitle ? titleText.match(proofs.albumsOrIdentifiers) : null;

  const PERSONAL_UPLOADER_EMAIL_RE =
    /@(gmail|yahoo|hotmail|outlook|live|icloud|proton|protonmail|interia|mail|yandex|aol|gmx)\.[a-z.]+$/i;
  const uploaderStr = (input.sourceUploader ?? '').trim();
  const isPersonalUploader =
    uploaderStr.length > 0 && PERSONAL_UPLOADER_EMAIL_RE.test(uploaderStr);

  // Unified rule across ALL themes (Cyberpunk, RDR2, Witcher 3, Elden Ring):
  // Official creator/artist + album/publisher must exist AND uploader (when present) must NOT be a personal webmail account.
  if (hasOfficialCreator && (hasOfficialAlbumOrId || hasOfficialPublisher)) {
    if (isPersonalUploader) {
      return {
        verified: false,
        reason: 'C-: ticari OST kaydı (yayıncı doğrulanmadı)',
        matchedEvidence: `uploader=${uploaderStr} (kişisel hesap)`,
      };
    }
    return {
      verified: true,
      reason: 'Resmî besteci/yapımcı ve albüm/yayıncı metadata doğrulaması',
      matchedEvidence: `${creatorMatch?.[0] ?? ''} + ${(albumMatch?.[0] ?? publisherText).slice(0, 60)}`.trim(),
    };
  }

  // Curated official trailer/horn tracks (GTA VI / DS2) — kept separate from strict RDR2/CP/W3/ER Class C checks.
  if (
    (input.gameCode === 'gta6' || input.gameCode === 'ds2') &&
    (hasOfficialTitle || hasOfficialAlbumOrId)
  ) {
    return {
      verified: true,
      reason: 'Resmî fragman/yayın kaydı doğrulaması',
      matchedEvidence: (titleMatch?.[0] ?? albumMatch?.[0] ?? '').trim(),
    };
  }

  if (hasOfficialCreator && !hasOfficialAlbumOrId && !hasOfficialPublisher) {
    return {
      verified: false,
      reason: 'C-: ticari OST kaydı (yayıncı doğrulanmadı)',
    };
  }

  if (hasOfficialAlbumOrId && !hasOfficialCreator) {
    return {
      verified: false,
      reason: 'C-: ticari OST kaydı (yayıncı doğrulanmadı)',
    };
  }

  return {
    verified: false,
    reason: 'Resmî olduğu doğrulanmadı (resmî albüm/besteci kanıtı eksik)',
  };
}

/**
 * Identifies Kenney Interface Sounds (synthetic/digital UI pack) so it is NEVER rewarded
 * as organic Paper foley or tagged `themeSourceRole: 'primary_organic'`.
 */
export function isKenneyDigitalPack(input: {
  sourceName?: string;
  sourceUrl?: string;
  sourceTitle?: string;
}): boolean {
  const corpus = `${input.sourceName ?? ''} ${input.sourceUrl ?? ''} ${input.sourceTitle ?? ''}`.toLowerCase();
  return /kenney|interface-sounds|interface sounds/.test(corpus);
}

/**
 * Returns `'primary_organic'` ONLY for verified open-license Paper foley recordings
 * with actual organic material evidence in title/description/tags (excluding Kenney digital pack).
 */
export function resolveThemeSourceRole(input: {
  gameCode?: GameCode;
  originType?: SourceOriginType;
  licenseVerified?: boolean;
  licenseInfo?: string;
  sourceName?: string;
  sourceUrl?: string;
  sourceTitle?: string;
  tags?: string[];
}): 'primary_organic' | undefined {
  if (input.gameCode !== 'paper') return undefined;
  if (input.originType !== 'licensed_alternative') return undefined;
  if (input.licenseVerified === false) return undefined;
  if (isKenneyDigitalPack(input)) return undefined;
  const lic = input.licenseInfo ?? '';
  if (lic) {
    const isOpen = /\bcc0\b|creative commons 0|public domain|domaine public|cc[- ]by|oga[- ]by|attribution/i.test(lic);
    const isBad = /non[\s-]*commercial|\bnc\b|personal[\s_-]*use|bulunamadı|doğrulanamadı/i.test(lic);
    if (!isOpen || isBad) return undefined;
  }
  const paperKw = evaluatePaperOrganicKeywords(input.sourceTitle ?? '', input.tags);
  if (paperKw.hasNegative || paperKw.positiveHits.length === 0) return undefined;
  return 'primary_organic';
}

/**
 * Rule: For `end`, `start`, and `theme_switch`, if a short jingle (`<= 15s`) has
 * measured `tailCutDetected === false` and fits inside the hard ceiling (`end <= 10s`,
 * `start`/`theme_switch <= 6.5s`), ALWAYS prefer the FULL jingle over slicing so natural
 * attack and decay remain intact. Slices are reserved for files `> 15s`.
 */
export function shouldPreferFullJingleForEvent(input: {
  eventId: SoundEventId;
  durationSec: number;
  tailCutDetected?: boolean;
  entryRmsDb?: number;
}): {
  preferFull: boolean;
  badgeLabel?: string;
  avoidMidEntrySlice: boolean;
} {
  const { eventId, durationSec, tailCutDetected, entryRmsDb } = input;
  const avoidMidEntrySlice =
    (eventId === 'start' || eventId === 'end') &&
    typeof entryRmsDb === 'number' &&
    entryRmsDb > -25;
  if (eventId !== 'end' && eventId !== 'start' && eventId !== 'theme_switch') {
    return { preferFull: false, avoidMidEntrySlice };
  }
  const hardCeiling = eventId === 'end' ? 10.0 : 6.5;
  const idealMax = eventId === 'end' ? 5.0 : 3.0;
  if (durationSec <= 15 && durationSec <= hardCeiling && tailCutDetected === false) {
    return {
      preferFull: true,
      badgeLabel:
        durationSec > idealMax
          ? 'ideal pencerenin üstünde, doğal atak/decay korunur'
          : undefined,
      avoidMidEntrySlice,
    };
  }
  return { preferFull: false, avoidMidEntrySlice };
}

export function classifyCandidateCatalogSection(input: {
  originType: SourceOriginType;
  sourceClass?: SourceAuthenticityClass;
  sourceName?: string;
  sourceReliabilityBadge?: CandidateReliabilityBadge;
  gameCode?: GameCode;
  sourceTitle?: string;
  sourceUrl?: string;
  sourceAuthor?: string;
  sourceAlbum?: string;
  sourcePublisher?: string;
  sourceCollection?: string[];
  officialOstVerified?: boolean;
  tags?: string[];
  gameVersion?: string;
  isSeriesOtherGame?: boolean;
}): CandidateCatalogSection {
  if (input.isSeriesOtherGame || input.sourceReliabilityBadge === 'other_game_in_series') {
    return 'franchise_other_game';
  }
  if (input.gameCode) {
    const seriesCheck = classifySeriesGameMatch({
      gameCode: input.gameCode,
      title: input.sourceTitle,
      sourceUrl: input.sourceUrl,
      sourceName: input.sourceName,
      tags: input.tags,
      gameVersion: input.gameVersion,
    });
    if (seriesCheck.matchStatus === 'other_game_in_series') {
      return 'franchise_other_game';
    }
    if (seriesCheck.matchStatus === 'unofficial_fan_or_commentary') {
      return 'community_soundboard';
    }

    const isOstOrArchive =
      input.originType === 'original_soundtrack' ||
      input.sourceClass === 'C' ||
      (input.sourceName ? /archive\.org/i.test(input.sourceName) && input.originType !== 'licensed_alternative' : false);
    if (isOstOrArchive) {
      if (input.officialOstVerified === false) {
        return 'community_soundboard';
      }
      if (
        input.officialOstVerified === undefined &&
        (/archive\.org/i.test(input.sourceName || '') ||
          UNOFFICIAL_OST_ARRANGEMENT_RE.test(
            `${input.sourceTitle ?? ''} ${input.sourceUrl ?? ''} ${input.sourceAlbum ?? ''}`.replace(/[_-]+/g, ' ')
          ))
      ) {
        const ostCheck = verifyOfficialOstProvenance({
          gameCode: input.gameCode,
          title: input.sourceTitle,
          sourceUrl: input.sourceUrl,
          sourceName: input.sourceName,
          sourceAuthor: input.sourceAuthor,
          sourceAlbum: input.sourceAlbum,
          sourcePublisher: input.sourcePublisher,
          sourceCollection: input.sourceCollection,
          tags: input.tags,
        });
        if (!ostCheck.verified) {
          return 'community_soundboard';
        }
      }
    }
  }

  const badge = input.sourceReliabilityBadge;
  const src = (input.sourceName || '').toLowerCase();
  if (
    badge === 'soundboard_unverified' ||
    badge === 'unverified' ||
    /myinstants|101soundboards|soundboard/.test(src) ||
    input.originType === 'user_upload' ||
    input.originType === 'uncertain_rights'
  ) {
    return 'community_soundboard';
  }
  if (
    input.originType === 'original_game' ||
    input.originType === 'original_soundtrack' ||
    input.sourceClass === 'A' ||
    input.sourceClass === 'B' ||
    input.sourceClass === 'C'
  ) {
    return 'game_own';
  }
  return 'similar_stock';
}

export function resolveCandidateReliability(input: {
  originType: SourceOriginType;
  sourceClass?: SourceAuthenticityClass;
  sourceName?: string;
  licenseVerified: boolean;
  explicitBadge?: CandidateReliabilityBadge;
  explicitLabel?: string;
  isSeriesOtherGame?: boolean;
  gameVersion?: string;
  officialOstVerified?: boolean;
  officialOstVerificationReason?: string;
}): {
  badge: CandidateReliabilityBadge;
  label: string;
} {
  if (input.explicitBadge && input.explicitLabel) {
    return { badge: input.explicitBadge, label: input.explicitLabel };
  }
  if (input.isSeriesOtherGame || input.explicitBadge === 'other_game_in_series') {
    return {
      badge: 'other_game_in_series',
      label: input.gameVersion ? `Başka Oyun (${input.gameVersion})` : 'Aynı Serinin Başka Oyunu',
    };
  }
  if (input.officialOstVerified === false) {
    return {
      badge: 'unverified',
      label: input.officialOstVerificationReason || 'Resmî olduğu doğrulanmadı',
    };
  }
  const src = (input.sourceName || '').toLowerCase();
  if (/myinstants|101soundboards|soundboard/.test(src)) {
    return {
      badge: 'soundboard_unverified',
      label: 'Doğrulanmadı: soundboard kaynaklı',
    };
  }
  if (/fandom|wikia/.test(src)) {
    return {
      badge: 'fandom_manual_link',
      label: 'Wiki bağlantısı (elle indirme gerekli)',
    };
  }
  if (input.originType === 'original_soundtrack' || input.sourceClass === 'C') {
    return {
      badge: 'soundtrack_slice',
      label:
        input.officialOstVerified === true
          ? 'Resmî Soundtrack (OST) · personalUseOnly'
          : 'Soundtrack (OST) · personalUseOnly',
    };
  }
  if (
    input.originType === 'original_game' ||
    input.sourceClass === 'A' ||
    input.sourceClass === 'B'
  ) {
    return {
      badge: 'verified_original',
      label:
        input.sourceClass === 'A'
          ? 'Orijinal Oyun Varlığı (Sınıf A)'
          : 'Orijinal Oyun Kaydı (Sınıf B)',
    };
  }
  if (input.originType === 'licensed_alternative' && input.licenseVerified) {
    return {
      badge: 'licensed_stock',
      label: `Lisanslı Stok (${input.sourceClass ?? 'D'})`,
    };
  }
  return {
    badge: 'unverified',
    label: 'Doğrulanmadı',
  };
}

export function isStockOrGuitarStyleCandidate(input: {
  originType: SourceOriginType;
  sourceClass?: SourceAuthenticityClass;
  sourceName?: string;
  sourceTitle?: string;
  sourceReliabilityBadge?: CandidateReliabilityBadge | string;
  catalogSection?: CandidateCatalogSection;
  isSeriesOtherGame?: boolean;
}): boolean {
  const section =
    input.catalogSection ??
    classifyCandidateCatalogSection({
      originType: input.originType,
      sourceClass: input.sourceClass,
      sourceName: input.sourceName,
      sourceReliabilityBadge: input.sourceReliabilityBadge as CandidateReliabilityBadge | undefined,
      isSeriesOtherGame: input.isSeriesOtherGame,
    });
  if (section === 'similar_stock') return true;
  const titleLower = (input.sourceTitle || '').toLowerCase();
  return (
    section !== 'game_own' &&
    /\b(guitar|acoustic|banjo|western\s+guitar|country|campfire\s+chord|stock)\b/i.test(titleLower)
  );
}

/**
 * Determines whether an asset is restricted to personal use only (`personalUseOnly: true`).
 * - Original game / soundtrack classes (A, B, C) are ALWAYS `true` (except Paper theme verified CC0 organic recordings).
 * - Promoted references are ALWAYS `true`.
 * - Class D / Paper CC0 assets follow their verified license terms.
 */
export function resolvePersonalUseOnly(input: {
  gameCode?: GameCode;
  sourceClass: SourceAuthenticityClass;
  originType: SourceOriginType;
  licenseInfo: string;
  licenseVerified: boolean;
  explicitPersonalUseOnly?: boolean;
  promotedForFinal?: boolean;
}): boolean {
  const isPaperCc0Organic =
    input.gameCode === 'paper' &&
    input.originType === 'licensed_alternative' &&
    input.licenseVerified &&
    /\bcc0\b|creative commons 0|public domain|cc-by|attribution/i.test(input.licenseInfo) &&
    !/non[\s-]*commercial|\bnc\b|personal[\s_-]*use|proprietary/i.test(input.licenseInfo);

  if (isPaperCc0Organic) {
    return Boolean(input.explicitPersonalUseOnly);
  }

  if (
    input.promotedForFinal ||
    input.sourceClass === 'A' ||
    input.sourceClass === 'B' ||
    input.sourceClass === 'C' ||
    input.originType === 'original_game' ||
    input.originType === 'original_soundtrack'
  ) {
    return true;
  }

  if (typeof input.explicitPersonalUseOnly === 'boolean') {
    return input.explicitPersonalUseOnly;
  }

  if (!input.licenseVerified) {
    return true;
  }

  if (
    /personal[\s_-]*use|non[\s-]*commercial|\bnc\b|cc[\s-]*by[\s-]*nc|proprietary|reference[\s_-]*only|yalnızca\s*kişisel/i.test(
      input.licenseInfo
    )
  ) {
    return true;
  }

  return false;
}

export function computeV3WeightedScore(scores: {
  identityScore: number;
  familyCoherenceScore: number;
  functionalScore: number;
  fatigueScore: number;
  technicalScore: number;
}): number {
  const weighted =
    clamp(scores.identityScore, 0, 100) * 0.35 +
    clamp(scores.familyCoherenceScore, 0, 100) * 0.2 +
    clamp(scores.functionalScore, 0, 100) * 0.2 +
    clamp(scores.fatigueScore, 0, 100) * 0.15 +
    clamp(scores.technicalScore, 0, 100) * 0.1;
  return Math.round(weighted * 10) / 10;
}

export interface DurationCheckResult {
  withinPreferred: boolean;
  withinHardBounds: boolean;
  clampedStartSec: number;
  clampedEndSec: number;
  durationSec: number;
  sourceTooShort?: boolean;
  qualityTag?: 'KAYNAK_KISA';
  reviewStatus?: 'OK' | 'NEEDS_REVIEW';
  deviationReason?: string;
}

export function evaluateDurationFit(
  category: SoundCategory,
  startSec: number,
  endSec: number,
  sourceTotalDurationSec: number,
  musicalIntegrityNote?: string
): DurationCheckResult {
  const spec = DURATION_RULES[category];
  const safeTotal = Math.max(0.05, sourceTotalDurationSec);
  const clampedStartSec = clamp(startSec, 0, Math.max(0, safeTotal - 0.05));
  // NEVER chop a sound to force it under maxPreferredSec or hardMaxSec — preserve full natural decay!
  const clampedEndSec = clamp(endSec, Math.min(safeTotal, clampedStartSec + 0.05), safeTotal);
  const durationSec = Math.round((clampedEndSec - clampedStartSec) * 1000) / 1000;

  const withinPreferred =
    durationSec >= spec.minPreferredSec && durationSec <= spec.maxPreferredSec;
  const sourceTooShort = durationSec < spec.minPreferredSec && safeTotal < spec.minPreferredSec;
  const withinHardBounds = durationSec >= spec.minPreferredSec;

  let deviationReason: string | undefined;
  if (sourceTooShort) {
    deviationReason = `KAYNAK_KISA: Kaynak dosya (${safeTotal.toFixed(2)}s) ${category} tasarım alt sınırının (${spec.minPreferredSec}s) altında; yapay uzatma uygulanmadı (NEEDS_REVIEW).`;
  } else if (!withinPreferred) {
    const baseNote =
      musicalIntegrityNote?.trim() ||
      (durationSec < spec.minPreferredSec
        ? 'Kesit hedef alt sınırdan kısa; kaynakta doğal devamı varsa mastering sırasında genişletilir.'
        : 'Doğal decay kuyruğu (-50 dBFS) ve müzikal bütünlük korunmak için kesilmeden bırakıldı.');
    deviationReason = `Süre (${durationSec.toFixed(2)}s) tasarım hedefi (${spec.minPreferredSec}–${spec.maxPreferredSec}s) dışında: ${baseNote}`;
  }

  return {
    withinPreferred,
    withinHardBounds,
    clampedStartSec: Math.round(clampedStartSec * 1000) / 1000,
    clampedEndSec: Math.round(clampedEndSec * 1000) / 1000,
    durationSec,
    sourceTooShort: sourceTooShort || undefined,
    qualityTag: sourceTooShort ? 'KAYNAK_KISA' : undefined,
    reviewStatus: sourceTooShort ? 'NEEDS_REVIEW' : 'OK',
    deviationReason,
  };
}

/**
 * Evaluates trim bounds for ANY of the 35 SoundEventIds.
 * Design target ranges are NEVER treated as hard upper cutoffs — natural decay tails down to -50 dBFS
 * are always preserved. Only non-micro events enforce minimum duration reporting (KAYNAK_KISA + NEEDS_REVIEW).
 */
export function evaluateEventDurationFit(
  eventId: SoundEventId,
  startSec: number,
  endSec: number,
  sourceTotalDurationSec: number,
  musicalIntegrityNote?: string
): DurationCheckResult {
  const spec = SOUND_EVENT_MAP[eventId];
  const isMicro = spec.importance === 'micro';
  const minSlice = isMicro ? 0.015 : 0.05;
  const safeTotal = Math.max(minSlice, sourceTotalDurationSec);
  const clampedStartSec = clamp(startSec, 0, Math.max(0, safeTotal - minSlice));
  // NEVER clamp upper bound to spec.hardMaxSec — preserve full natural decay!
  const clampedEndSec = clamp(endSec, Math.min(safeTotal, clampedStartSec + minSlice), safeTotal);
  const durationSec = Math.round((clampedEndSec - clampedStartSec) * 1000) / 1000;

  const withinPreferred =
    durationSec >= spec.minPreferredSec && durationSec <= spec.maxPreferredSec;
  const sourceTooShort = !isMicro && durationSec < spec.minPreferredSec && safeTotal < spec.minPreferredSec;
  const withinHardBounds = isMicro ? durationSec >= 0.015 : durationSec >= spec.minPreferredSec;

  let deviationReason: string | undefined;
  if (sourceTooShort) {
    deviationReason = `KAYNAK_KISA [${eventId}]: Kaynak dosya (${(safeTotal * 1000).toFixed(0)} ms) hedef alt sınırın (${(spec.minPreferredSec * 1000).toFixed(0)} ms) altında; yapay uzatma/reverb/loop uygulanmadı (NEEDS_REVIEW).`;
  } else if (!withinPreferred && !isMicro) {
    const baseNote =
      musicalIntegrityNote?.trim() ||
      (durationSec < spec.minPreferredSec
        ? 'Kesit hedef alt sınırdan kısa; kaynakta devamı varsa doğal decay sonuna kadar genişletilir.'
        : 'Doğal decay kuyruğu (-50 dBFS) ve müzikal bütünlük korunmak için kesilmeden bırakıldı.');
    deviationReason = `[${eventId}] Süre (${durationSec.toFixed(3)}s) tasarım hedefi (${spec.minPreferredSec}–${spec.maxPreferredSec}s) dışında: ${baseNote}`;
  }

  return {
    withinPreferred,
    withinHardBounds,
    clampedStartSec: Math.round(clampedStartSec * 1000) / 1000,
    clampedEndSec: Math.round(clampedEndSec * 1000) / 1000,
    durationSec,
    sourceTooShort: sourceTooShort || undefined,
    qualityTag: sourceTooShort ? 'KAYNAK_KISA' : undefined,
    reviewStatus: sourceTooShort ? 'NEEDS_REVIEW' : 'OK',
    deviationReason,
  };
}

/**
 * Splits long soundtracks into overlapping analysis segments while preserving exact original offsets.
 */
export function computeOverlappingWindows(
  totalDurationSec: number,
  windowSec = 10,
  overlapSec = 2,
  maxWindows = 4
): AudioSegmentWindow[] {
  if (!Number.isFinite(totalDurationSec) || totalDurationSec <= 0) {
    return [];
  }
  if (totalDurationSec <= windowSec + 0.5) {
    return [
      {
        index: 0,
        offsetSec: 0,
        durationSec: Math.round(totalDurationSec * 1000) / 1000,
      },
    ];
  }

  const step = Math.max(1, windowSec - overlapSec);
  const windows: AudioSegmentWindow[] = [];
  let offset = 0;
  let index = 0;

  while (offset < totalDurationSec - 0.5 && index < maxWindows) {
    const dur = Math.min(windowSec, totalDurationSec - offset);
    if (dur < 0.4) break;
    windows.push({
      index,
      offsetSec: Math.round(offset * 1000) / 1000,
      durationSec: Math.round(dur * 1000) / 1000,
    });
    if (offset + dur >= totalDurationSec) break;
    offset += step;
    index += 1;
  }

  return windows;
}

export function formatOutputFilename(
  gameCode: GameCode,
  category: SoundCategory,
  slotIndex: 1 | 2 | 3
): string {
  const padded = String(slotIndex).padStart(2, '0');
  return `${gameCode}_${category}_${padded}.wav`;
}

export function formatZipRelativePath(
  gameCode: GameCode,
  category: SoundCategory,
  slotIndex: 1 | 2 | 3
): string {
  return `${gameCode}/${formatOutputFilename(gameCode, category, slotIndex)}`;
}

/**
 * Backward-compatible V3 filename formatter:
 * - start/end: cyberpunk_start_01.wav .. 03.wav, cyberpunk_end_01.wav .. 03.wav
 * - all other 33 events: cyberpunk_ui_select_01.wav, cyberpunk_pause_01.wav, etc.
 */
export function formatEventFilename(
  gameCode: GameCode,
  eventId: SoundEventId,
  variantIndex: 1 | 2 | 3 = 1
): string {
  const padded = String(variantIndex).padStart(2, '0');
  return `${gameCode}_${eventId}_${padded}.wav`;
}

export function formatEventZipRelativePath(
  gameCode: GameCode,
  eventId: SoundEventId,
  variantIndex: 1 | 2 | 3 = 1
): string {
  return `${gameCode}/${formatEventFilename(gameCode, eventId, variantIndex)}`;
}

export function getRelativeGainForEvent(eventId: SoundEventId): number {
  const spec = SOUND_EVENT_MAP[eventId];
  return EVENT_IMPORTANCE_MASTERING[spec.importance].relativeGainDb;
}

export interface ClassBalanceComputation {
  baseGainDb: number;
  requestedClassBalanceDb: number;
  effectiveClassBalanceDb: number;
  embeddedGainDb: number;
  ceilingLimited: boolean;
}

/**
 * 4-0a: Computes effective embedded gain within [-24, 0] dB so signature (-3 dBFS peak ceiling)
 * never claims an unapplied positive boost in `embeddedGainDb`.
 */
export function computeEffectiveClassBalance(
  eventClass: EventImportanceClass,
  requestedDb: number | undefined
): ClassBalanceComputation {
  const baseGainDb = EVENT_IMPORTANCE_MASTERING[eventClass].relativeGainDb;
  const requestedClassBalanceDb =
    typeof requestedDb === 'number' && Number.isFinite(requestedDb)
      ? Math.round(clamp(requestedDb, -3, 3) * 10) / 10
      : 0;
  const rawTarget = baseGainDb + requestedClassBalanceDb;
  const embeddedGainDb = Math.round(clamp(rawTarget, -24, 0) * 10) / 10;
  const effectiveClassBalanceDb = Math.round((embeddedGainDb - baseGainDb) * 10) / 10;
  return {
    baseGainDb,
    requestedClassBalanceDb,
    effectiveClassBalanceDb,
    embeddedGainDb,
    ceilingLimited: effectiveClassBalanceDb !== requestedClassBalanceDb,
  };
}

const SIGNATURE_OST_EVENT_IDS = new Set<SoundEventId>([
  'start',
  'end',
  'theme_switch',
  'app_welcome',
  'deepfocus_enter',
  'cycle_complete',
  'achievement',
  'level_up',
]);

/**
 * 4-0d: Distinguishes ideal window, acceptance window, and outside-window durations cleanly.
 */
export function evaluateDurationWindowStatus(
  durationSec: number | undefined,
  eventId: SoundEventId
): DurationWindowStatus {
  const spec = SOUND_EVENT_MAP[eventId];
  let acceptMinSec = spec.hardMinSec;
  const acceptMaxSec = Math.min(15, spec.hardMaxSec);
  if (spec.importance === 'micro') {
    acceptMinSec = 0.01;
  } else if (spec.importance === 'interaction') {
    acceptMinSec = Math.min(0.05, spec.hardMinSec);
  } else if (spec.importance === 'functional') {
    acceptMinSec = Math.min(0.25, spec.hardMinSec);
  } else if (spec.importance === 'signature') {
    acceptMinSec = Math.min(1.0, spec.hardMinSec);
  }

  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) {
    return {
      tier: 'unknown',
      direction: 'unknown',
      labelTr: 'Süre bilinmiyor',
      idealMinSec: spec.minPreferredSec,
      idealMaxSec: spec.maxPreferredSec,
      acceptMinSec,
      acceptMaxSec,
    };
  }

  if (durationSec > 15) {
    if (SIGNATURE_OST_EVENT_IDS.has(eventId)) {
      return {
        tier: 'needs_slice',
        direction: 'needs_slice',
        labelTr: 'Parça seçimi gerekli',
        badgeText: 'Parça seçimi gerekli',
        idealMinSec: spec.minPreferredSec,
        idealMaxSec: spec.maxPreferredSec,
        acceptMinSec,
        acceptMaxSec,
      };
    }
    return {
      tier: 'outside',
      direction: 'long',
      labelTr: 'Hedef süreden uzun',
      badgeText: 'hedef süreden uzun',
      idealMinSec: spec.minPreferredSec,
      idealMaxSec: spec.maxPreferredSec,
      acceptMinSec,
      acceptMaxSec,
    };
  }

  if (durationSec >= spec.minPreferredSec - 0.002 && durationSec <= spec.maxPreferredSec + 0.005) {
    return {
      tier: 'ideal',
      direction: 'fit',
      labelTr: 'İdeal pencere',
      idealMinSec: spec.minPreferredSec,
      idealMaxSec: spec.maxPreferredSec,
      acceptMinSec,
      acceptMaxSec,
    };
  }

  if (durationSec >= acceptMinSec - 0.002 && durationSec <= acceptMaxSec + 0.005) {
    const isShort = durationSec < spec.minPreferredSec;
    return {
      tier: 'acceptable',
      direction: isShort ? 'short' : 'long',
      labelTr: isShort ? 'Kabul (hedef süreden kısa)' : 'Kabul (hedef süreden uzun)',
      badgeText: isShort ? 'kabul · hedef süreden kısa' : 'kabul · hedef süreden uzun',
      idealMinSec: spec.minPreferredSec,
      idealMaxSec: spec.maxPreferredSec,
      acceptMinSec,
      acceptMaxSec,
    };
  }

  const isShort = durationSec < acceptMinSec;
  return {
    tier: 'outside',
    direction: isShort ? 'short' : 'long',
    labelTr: isShort ? 'Hedef süreden kısa' : 'Hedef süreden uzun',
    badgeText: isShort ? 'hedef süreden kısa' : 'hedef süreden uzun',
    idealMinSec: spec.minPreferredSec,
    idealMaxSec: spec.maxPreferredSec,
    acceptMinSec,
    acceptMaxSec,
  };
}

const PRIVATE_IP_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^0\./,
  /^\[?::1\]?$/,
  /^\[?fe80:/i,
  /^\[?fc00:/i,
  /^\[?fd/i,
];

export function validateExternalAudioUrl(rawUrl: string): {
  valid: boolean;
  url?: URL;
  reason?: string;
} {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') {
      return { valid: false, reason: 'Yalnızca HTTPS kaynaklara izin verilir.' };
    }
    const hostname = parsed.hostname.toLowerCase();
    for (const pattern of PRIVATE_IP_PATTERNS) {
      if (pattern.test(hostname)) {
        return { valid: false, reason: 'Yerel veya özel ağ adreslerine erişim engellendi.' };
      }
    }
    const isAllowed =
      ALLOWED_AUDIO_HOSTS.has(hostname) ||
      hostname.endsWith('.archive.org') ||
      hostname.endsWith('.freesound.org') ||
      hostname.endsWith('.zhincore.eu') ||
      hostname.endsWith('.redmodding.org');
    if (!isAllowed) {
      return {
        valid: false,
        reason: `İzin verilen doğrulanmış açık ses kaynağı listesi dışında: ${hostname}`,
      };
    }
    return { valid: true, url: parsed };
  } catch {
    return { valid: false, reason: 'Geçersiz URL formatı.' };
  }
}

export function resolveConfinedPath(baseDir: string, untrustedSegment: string): string {
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, untrustedSegment);
  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error('Geçersiz dosya yolu: dizin sınırı aşıldı.');
  }
  return resolved;
}

export function sanitizeFilename(name: string): string {
  // Replace path separators BEFORE path.basename so titles like "Chord 1/3.mp3" never collapse to "3.mp3"
  const flattened = name.replace(/[\\/]+/g, '_').replace(/\.\.+/g, '_');
  const base = path.basename(flattened).replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.slice(0, 120) || 'audio_file';
}

export interface BackupReminderStatus {
  needsBackup: boolean;
  reason: 'no_data' | 'never_backed_up' | 'mutated_since_backup' | 'up_to_date';
  lastBackupLabel: string;
  reminderText: string | null;
  minutesSinceBackup: number | null;
}

export function evaluateBackupStatus(input: {
  lastBackupExportedAt?: string;
  lastStateMutationAt?: string;
  hasWorkspaceData: boolean;
  nowMs?: number;
}): BackupReminderStatus {
  const nowMs = typeof input.nowMs === 'number' ? input.nowMs : Date.now();
  const backupMs = input.lastBackupExportedAt ? Date.parse(input.lastBackupExportedAt) : NaN;
  const mutationMs = input.lastStateMutationAt ? Date.parse(input.lastStateMutationAt) : NaN;
  const hasValidBackup = Number.isFinite(backupMs);
  const hasValidMutation = Number.isFinite(mutationMs);

  let minutesSinceBackup: number | null = null;
  let lastBackupLabel = 'Son yedek: Yok';
  if (hasValidBackup) {
    const d = new Date(backupMs);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    minutesSinceBackup = Math.max(0, Math.floor((nowMs - backupMs) / 60000));
    lastBackupLabel = `Son yedek: ${hh}:${mm} (${minutesSinceBackup} dk önce)`;
  }

  if (!input.hasWorkspaceData) {
    return {
      needsBackup: false,
      reason: 'no_data',
      lastBackupLabel,
      reminderText: null,
      minutesSinceBackup,
    };
  }

  if (!hasValidBackup) {
    return {
      needsBackup: true,
      reason: 'never_backed_up',
      lastBackupLabel,
      reminderText: 'Çalışma alanı yedeklenmedi, Yedek İndir',
      minutesSinceBackup: null,
    };
  }

  if (hasValidMutation && mutationMs > backupMs) {
    return {
      needsBackup: true,
      reason: 'mutated_since_backup',
      lastBackupLabel,
      reminderText: 'Çalışma alanı yedeklenmedi, Yedek İndir',
      minutesSinceBackup,
    };
  }

  return {
    needsBackup: false,
    reason: 'up_to_date',
    lastBackupLabel,
    reminderText: null,
    minutesSinceBackup,
  };
}

/**
 * Rule 2 (ÖNERİ KURALI): "Önerilenleri hepsini seç" only permits candidates from
 * Oyunun Kendi Sesleri (`game_own`, i.e., Class A/B/C original game or soundtrack).
 * Soundboard & Stock candidates are NEVER auto-selected (manual selection only).
 */
export function evaluateAutoSelectEligibility(input: {
  originType: SourceOriginType;
  sourceClass?: SourceAuthenticityClass;
  sourceName?: string;
  durationSec?: number;
  sourceReliabilityBadge?: CandidateReliabilityBadge;
  gameCode?: GameCode;
  sourceTitle?: string;
  sourceUrl?: string;
  sourceAuthor?: string;
  sourceAlbum?: string;
  sourcePublisher?: string;
  sourceCollection?: string[];
  officialOstVerified?: boolean;
  tags?: string[];
  gameVersion?: string;
  isSeriesOtherGame?: boolean;
  catalogSection?: CandidateCatalogSection;
  licenseVerified?: boolean;
  licenseInfo?: string;
  vocalStatus?: 'vocal' | 'possible_vocal' | 'instrumental' | 'unknown';
  eventId?: SoundEventId;
}): boolean {
  if (input.officialOstVerified === false) return false;
  const section =
    input.catalogSection ??
    classifyCandidateCatalogSection({
      originType: input.originType,
      sourceClass: input.sourceClass,
      sourceName: input.sourceName,
      sourceReliabilityBadge: input.sourceReliabilityBadge,
      gameCode: input.gameCode,
      sourceTitle: input.sourceTitle,
      sourceUrl: input.sourceUrl,
      sourceAuthor: input.sourceAuthor,
      sourceAlbum: input.sourceAlbum,
      sourcePublisher: input.sourcePublisher,
      sourceCollection: input.sourceCollection,
      officialOstVerified: input.officialOstVerified,
      tags: input.tags,
      gameVersion: input.gameVersion,
      isSeriesOtherGame: input.isSeriesOtherGame,
    });

  // Paper theme special rule: verified CC0 / open organic `similar_stock` IS the primary source
  const isPaperVerifiedStock =
    input.gameCode === 'paper' &&
    section === 'similar_stock' &&
    input.originType === 'licensed_alternative' &&
    input.licenseVerified !== false &&
    (!input.licenseInfo ||
      (/\bcc0\b|creative commons 0|public domain|cc[- ]by|oga[- ]by|attribution/i.test(input.licenseInfo) &&
        !/non[\s-]*commercial|\bnc\b|personal[\s_-]*use|bulunamadı|doğrulanamadı/i.test(input.licenseInfo))) &&
    !evaluatePaperOrganicKeywords(input.sourceTitle, input.tags).hasNegative;

  if (section !== 'game_own' && !isPaperVerifiedStock) return false;

  // Exclude vocal / possibly vocal tracks from auto-select on start / end (still manually selectable)
  if (
    (input.eventId === 'start' || input.eventId === 'end') &&
    (input.vocalStatus === 'vocal' || input.vocalStatus === 'possible_vocal')
  ) {
    return false;
  }

  // Rule 5 (Aşama 1b): Long OST/archive files (>15s) MUST NOT be auto-assigned as ready slots;
  // they remain in "parça seçimi gerekli" until sliced cleanly.
  if (
    typeof input.durationSec === 'number' &&
    Number.isFinite(input.durationSec) &&
    input.durationSec > 15
  ) {
    return false;
  }
  return true;
}

export const OPPOSING_EVENT_PAIRS: ReadonlyArray<readonly [SoundEventId, SoundEventId]> = [
  ['ui_open', 'ui_close'],
  ['ui_toggle_on', 'ui_toggle_off'],
  ['pause', 'resume'],
  ['break_start', 'break_end'],
  ['start', 'end'],
];

export function areOpposingEvents(a: SoundEventId, b: SoundEventId): boolean {
  if (a === b) return false;
  return OPPOSING_EVENT_PAIRS.some(
    ([x, y]) => (a === x && b === y) || (a === y && b === x)
  );
}

export function segmentsOverlap(
  a: { startSec: number; endSec: number },
  b: { startSec: number; endSec: number },
  toleranceSec = 0.05
): boolean {
  return a.startSec < b.endSec - toleranceSec && a.endSec > b.startSec + toleranceSec;
}

export interface DuplicateAssignmentWarning {
  candidateId: string;
  slotKey: string;
  gameCode: GameCode;
  eventId: SoundEventId;
  slotIndex: 1 | 2 | 3;
  relativeZipPath?: string;
  sharedWith: Array<{
    eventId: SoundEventId;
    slotIndex: 1 | 2 | 3;
    outputFilename?: string;
    isOpposingPair: boolean;
    overlappingSegment: boolean;
  }>;
  isOpposingPair: boolean;
  messageTr: string;
}

/**
 * Detects duplicate candidate/segment usage across finalized slots of a theme.
 * Used for non-blocking yellow warnings in cards, slots, and Flow Compliance Audit.
 */
export function findDuplicateFinalAssignments(
  finals: Array<{
    gameCode: GameCode;
    candidateId: string;
    eventId?: SoundEventId;
    category: SoundCategory;
    slotIndex: 1 | 2 | 3;
    trimStartSec: number;
    trimEndSec: number;
    outputFilename?: string;
    relativeZipPath?: string;
  }>
): Map<string, DuplicateAssignmentWarning> {
  const byCandidate = new Map<string, typeof finals>();
  for (const f of finals) {
    const key = `${f.gameCode}:${f.candidateId}`;
    const list = byCandidate.get(key) ?? [];
    list.push(f);
    byCandidate.set(key, list);
  }

  const warnings = new Map<string, DuplicateAssignmentWarning>();
  for (const list of byCandidate.values()) {
    if (list.length <= 1) continue;
    for (const current of list) {
      const curEvent: SoundEventId = current.eventId ?? current.category;
      const curKey = `${current.gameCode}:${curEvent}:${current.slotIndex}`;
      const sharedWith = list
        .filter((other) => other !== current)
        .map((other) => {
          const otherEvent: SoundEventId = other.eventId ?? other.category;
          const isOpposingPair = areOpposingEvents(curEvent, otherEvent);
          const overlappingSegment = segmentsOverlap(
            { startSec: current.trimStartSec, endSec: current.trimEndSec },
            { startSec: other.trimStartSec, endSec: other.trimEndSec }
          );
          return {
            eventId: otherEvent,
            slotIndex: other.slotIndex,
            outputFilename: other.outputFilename,
            isOpposingPair,
            overlappingSegment,
          };
        });
      const isOpposingPair = sharedWith.some((s) => s.isOpposingPair);
      const otherLabels = sharedWith
        .map((s) => `${s.eventId}_0${s.slotIndex}`)
        .join(', ');
      warnings.set(curKey, {
        candidateId: current.candidateId,
        slotKey: curKey,
        gameCode: current.gameCode,
        eventId: curEvent,
        slotIndex: current.slotIndex,
        relativeZipPath: current.relativeZipPath,
        sharedWith,
        isOpposingPair,
        messageTr: isOpposingPair
          ? `Aynı ses karşıt olayda da kullanılıyor (${current.candidateId} ↔ ${otherLabels})`
          : `Aynı ses başka olayda da kullanılıyor (${current.candidateId} ↔ ${otherLabels})`,
      });
    }
  }
  return warnings;
}

export const PAPER_ORGANIC_POSITIVE_TERMS: readonly string[] = [
  'paper',
  'page',
  'pencil',
  'wood',
  'felt',
  'ceramic',
  'soft click',
  'bell',
  'chime',
  'piano',
  'glass tap',
  'book',
  'parchment',
  'cardboard',
  'quill',
  'woodblock',
  'rustle',
  'folio',
  'singing bowl',
  'bowl',
  'turn',
  'turning',
  'knock',
  'brush',
  'sheet',
  'notebook',
  'glass',
  'tap',
  'click',
];

export const PAPER_ORGANIC_NEGATIVE_TERMS: readonly string[] = [
  'electronic',
  'synth',
  'beep',
  'laser',
  'arcade',
  'digital',
  '8-bit',
  '8bit',
  'chiptune',
  'sci-fi',
  'scifi',
  'glitch',
];

export function evaluatePaperOrganicKeywords(
  title?: string,
  tags?: string[]
): {
  positiveHits: string[];
  negativeHits: string[];
  hasNegative: boolean;
  bonusPoints: number;
} {
  const norm = `${title ?? ''} ${(tags ?? []).join(' ')}`
    .toLowerCase()
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ');
  const positiveHits: string[] = [];
  const negativeHits: string[] = [];

  for (const term of PAPER_ORGANIC_POSITIVE_TERMS) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i');
    if (re.test(norm)) positiveHits.push(term);
  }
  for (const term of PAPER_ORGANIC_NEGATIVE_TERMS) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i');
    if (re.test(norm)) negativeHits.push(term);
  }

  return {
    positiveHits,
    negativeHits,
    hasNegative: negativeHits.length > 0,
    bonusPoints: Math.min(24, positiveHits.length * 8),
  };
}

const KNOWN_VOCAL_TRACK_RE =
  /\b(unshaken|may i stand unshaken|cruel world|that's the way it is|thats the way it is|mountain hymn|crash of worlds|table top|housebuilding song|red dead redemption theme vocal|never fade away|chippin'? in|i really want to stay at your house|black dog|samurai|ponpon shit|rebel path vocal)\b/i;

const EXPLICIT_VOCAL_METADATA_RE =
  /\b(vocal|vocals|sung|singing|lyrics|lyric|choir|choral|singer|feat\.?|ft\.?|d'angelo|willie nelson|rhiannon giddens|josh homme|dawid podsiad[lł]o)\b/i;

const EXPLICIT_INSTRUMENTAL_METADATA_RE =
  /\b(instrumental|no vocals|without vocals|score only|ambient drone|sfx|sound effect|foley|menu click|ui click|page turn)\b/i;

/**
 * Strictly metadata-based vocal vs instrumental classifier.
 * Never fabricates certainty: returns 'unknown' when metadata lacks vocal/instrumental evidence.
 */
export function detectVocalStatus(input: {
  title?: string;
  sourceAuthor?: string;
  fileArtist?: string;
  sourceAlbum?: string;
  description?: string;
  tags?: string[];
  originType?: SourceOriginType;
  durationSec?: number;
}): {
  status: 'vocal' | 'possible_vocal' | 'instrumental' | 'unknown';
  reason: string;
} {
  const isShortSfx =
    input.originType === 'original_game' ||
    input.originType === 'licensed_alternative' ||
    (typeof input.durationSec === 'number' && input.durationSec > 0 && input.durationSec <= 12);

  const corpus = [
    input.title ?? '',
    input.sourceAuthor ?? '',
    input.fileArtist ?? '',
    input.sourceAlbum ?? '',
    input.description ?? '',
    (input.tags ?? []).join(' '),
  ]
    .join(' ')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!corpus) {
    return {
      status: 'unknown',
      reason: 'vokal durumu bilinmiyor, dinleyerek kontrol et',
    };
  }

  // If explicit instrumental wording exists (without conflicting lyrics/feat), mark instrumental
  if (
    EXPLICIT_INSTRUMENTAL_METADATA_RE.test(corpus) &&
    !/\b(vocal|vocals|lyrics|sung|feat\.?|ft\.?)\b/i.test(corpus)
  ) {
    return {
      status: 'instrumental',
      reason: 'Metadata enstrümantal/SFX olarak işaretli',
    };
  }

  const vocalMetaHit = corpus.match(EXPLICIT_VOCAL_METADATA_RE);
  if (vocalMetaHit) {
    return {
      status: 'vocal',
      reason: `Metadata vokal işareti içeriyor (${vocalMetaHit[1]})`,
    };
  }

  const knownHit = corpus.match(KNOWN_VOCAL_TRACK_RE);
  if (knownHit) {
    return {
      status: 'possible_vocal',
      reason: `Bilinen vokalli parça adı (${knownHit[1]}) — dinleyerek doğrulayın`,
    };
  }

  if (isShortSfx && input.originType !== 'original_soundtrack') {
    return {
      status: 'instrumental',
      reason: 'Kısa SFX/arayüz kaydı',
    };
  }

  return {
    status: 'unknown',
    reason: 'vokal durumu bilinmiyor, dinleyerek kontrol et',
  };
}


