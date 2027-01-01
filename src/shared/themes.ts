import type { GameCode, GameThemeSpec } from './types';

export const GAME_THEMES: readonly GameThemeSpec[] = [
  {
    code: 'cyberpunk',
    idPrefix: 'CP',
    name: 'Cyberpunk 2077',
    isPilot: true,
    startIdentity:
      'Futuristik teknolojik aktivasyon, kısa elektronik vurgu, keskin ama rahatsız etmeyen analog-dijital arayüz başlangıcı.',
    endIdentity:
      'Analog synth çözülmesi, sakin fakat tatmin edici teknolojik kapanış, sıcak düşük-orta harmonik bitiş.',
    startSearchQueries: [
      'sci-fi ui',
      'cyberpunk interface',
      'futuristic chime',
      'hud confirm',
    ],
    endSearchQueries: [
      'analog synth chord',
      'synth pad resolve',
      'sci-fi success',
      'warm synth chord',
    ],
    officialReferenceUrl: 'https://sounddb.redmodding.org/',
    officialReferenceNote:
      'REDmodding SoundDB orijinal Cyberpunk 2077 ses olay ve kimlik dizinini barındırır; ham oyun ikilileri (.wem) telif korumalıdır ve yerel kurulumdan dışa aktarılıp toplu yüklenebilir.',
    targetStartCount: 3,
    targetEndCount: 3,
  },
  {
    code: 'gta6',
    idPrefix: 'GT',
    name: 'GTA 6',
    isPilot: false,
    startIdentity:
      'Modern Miami atmosferi, sıcak analog synth, premium görev aktivasyonu hissi.',
    endIdentity:
      'Sıcak, tropikal, müzikal olarak tatmin edici mission complete çözülmesi.',
    startSearchQueries: ['analog synth pluck', 'synthwave stab', 'retro synth tone'],
    endSearchQueries: ['synthwave chord', 'electric piano chord', 'warm analog chord'],
    officialReferenceNote:
      'Orijinal GTA 6 ses dosyaları yayımlanmamış/telif korumalıdır; lisanslı alternatifler veya kullanıcı yüklemeleri üzerinden işlenir.',
    targetStartCount: 3,
    targetEndCount: 3,
  },
  {
    code: 'rdr2',
    idPrefix: 'RD',
    name: 'Red Dead Redemption 2',
    isPilot: false,
    startIdentity:
      'Western görev başlangıcı, doğal akustik veya steel gitar tınısı, karakteristik kısa vurgu.',
    endIdentity:
      'Sıcak akustik gitar arpeji veya akoru, doğal ve huzurlu başarı hissi.',
    startSearchQueries: ['acoustic guitar pluck', 'slide guitar note', 'guitar harmonic'],
    endSearchQueries: ['acoustic guitar chord', 'folk guitar arpeggio', 'nylon guitar chord'],
    officialReferenceNote:
      'Orijinal RDR2 oyun arşivi telif korumalıdır; yerel ses yüklemeleri veya CC lisanslı akustik kayıtlar kullanılır.',
    targetStartCount: 3,
    targetEndCount: 3,
  },
  {
    code: 'witcher3',
    idPrefix: 'W3',
    name: 'The Witcher 3',
    isPilot: false,
    startIdentity:
      'Quest accepted karakteri, ortaçağ ve fantastik akustik/lavta/arp veya yumuşak vurgu.',
    endIdentity:
      'Quest completed hissi, doğal enstrümantal ve pastoral müzikal kapanış.',
    startSearchQueries: ['lute pluck', 'harp pluck', 'medieval chime'],
    endSearchQueries: ['celtic harp chord', 'medieval lute chord', 'fantasy harp resolve'],
    officialReferenceNote:
      'Orijinal Witcher 3 ses arşivleri telif korumalıdır; yerel oyun kayıtları toplu yüklenebilir veya CC lisanslı ortaçağ enstrümanları taranır.',
    targetStartCount: 3,
    targetEndCount: 3,
  },
  {
    code: 'eldenring',
    idPrefix: 'ER',
    name: 'Elden Ring',
    isPilot: false,
    startIdentity:
      'Gizemli, mistik ve kontrollü epik vurgu, dengeli düşük-orta tını ve ince metalik/armonili parlaklık.',
    endIdentity:
      'Site of Grace benzeri huzurlu, kontrollü yankılı, tatmin edici mistik çözülme.',
    startSearchQueries: ['singing bowl soft', 'mystical bell chime', 'ethereal chime'],
    endSearchQueries: ['ethereal pad chord', 'ambient shimmer chord', 'celestial chime'],
    officialReferenceNote:
      'Orijinal Elden Ring oyun arşivi telif korumalıdır; toplu yükleme veya CC lisanslı mistik akustik kaynaklar kullanılır.',
    targetStartCount: 3,
    targetEndCount: 3,
  },
  {
    code: 'ds2',
    idPrefix: 'DS',
    name: 'Death Stranding 2',
    isPilot: false,
    startIdentity:
      'Minimal teknolojik aktivasyon, sade ve net yolculuk veya teslimat başlangıcı.',
    endIdentity:
      'Delivery complete hissi, atmosferik, zarif ve duygusal kapanış.',
    startSearchQueries: ['minimal ui chime', 'clean tech tone', 'soft digital pulse'],
    endSearchQueries: ['ambient synth chord', 'atmospheric pad soft', 'gentle sci-fi chime'],
    officialReferenceNote:
      'Orijinal Death Stranding 2 sesleri telif korumalıdır; toplu yükleme veya doğrulanmış CC alternatifleri kullanılır.',
    targetStartCount: 3,
    targetEndCount: 3,
  },
  {
    code: 'paper',
    idPrefix: 'PP',
    name: 'Paper',
    isPilot: false,
    startIdentity:
      'Minimal, organik piyano tuşu veya yumuşak doğal chime, dikkat dağıtmayan başlangıç.',
    endIdentity:
      'Temiz, sakin, doğal armonik piyano veya ahşap-metal chime çözülmesi.',
    startSearchQueries: ['soft piano note', 'kalimba note', 'wooden chime soft'],
    endSearchQueries: ['soft piano chord', 'warm chime chord', 'kalimba chord'],
    officialReferenceNote:
      'Paper teması için organik, doğal enstrüman kayıtları (CC0 / CC-BY) veya kullanıcı kayıtları taranır.',
    targetStartCount: 3,
    targetEndCount: 3,
  },
] as const;

export const GAME_THEME_MAP: Record<GameCode, GameThemeSpec> = Object.fromEntries(
  GAME_THEMES.map((theme) => [theme.code, theme])
) as Record<GameCode, GameThemeSpec>;

export const TARGET_TOTAL_FILES = 42;

export const DURATION_RULES = {
  start: {
    idealSec: 2.2,
    minPreferredSec: 1.5,
    maxPreferredSec: 3.0,
    hardMinSec: 1.5,
    hardMaxSec: 6.5,
  },
  end: {
    idealSec: 4.0,
    minPreferredSec: 3.0,
    maxPreferredSec: 5.0,
    hardMinSec: 3.0,
    hardMaxSec: 10.0,
  },
} as const;

export const AI_STUDIO_PLAYGROUND_URL = 'https://aistudio.google.com/prompts/new_chat';
