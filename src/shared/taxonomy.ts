import type {
  CurationScope,
  EventImportanceClass,
  FlowPlaybackProfile,
  ManifestCategory,
  SoundEventGroup,
  SoundEventId,
  SoundEventSpec,
} from './types';

export const EVENT_IMPORTANCE_MASTERING: Record<
  EventImportanceClass,
  {
    level: 1 | 2 | 3 | 4;
    labelTr: string;
    relativeGainDb: number;
    minRelativeGainDb: number;
    maxRelativeGainDb: number;
    targetPerceptualLufs: number;
    defaultCooldownMs: number;
    polyphonyPolicy: 'replace_same' | 'duck_lower' | 'exclusive' | 'throttle';
    maxFadeInMs: number;
    maxFadeOutMs: number;
  }
> = {
  micro: {
    level: 1,
    labelTr: 'Mikro (Seviye 1)',
    relativeGainDb: -17,
    minRelativeGainDb: -22,
    maxRelativeGainDb: -14,
    targetPerceptualLufs: -32,
    defaultCooldownMs: 45,
    polyphonyPolicy: 'throttle',
    maxFadeInMs: 8,
    maxFadeOutMs: 60,
  },
  interaction: {
    level: 2,
    labelTr: 'Etkileşim (Seviye 2)',
    relativeGainDb: -11,
    minRelativeGainDb: -14,
    maxRelativeGainDb: -8,
    targetPerceptualLufs: -26,
    defaultCooldownMs: 60,
    polyphonyPolicy: 'replace_same',
    maxFadeInMs: 14,
    maxFadeOutMs: 80,
  },
  functional: {
    level: 3,
    labelTr: 'İşlevsel (Seviye 3)',
    relativeGainDb: -6,
    minRelativeGainDb: -8,
    maxRelativeGainDb: -4,
    targetPerceptualLufs: -21,
    defaultCooldownMs: 120,
    polyphonyPolicy: 'duck_lower',
    maxFadeInMs: 25,
    maxFadeOutMs: 80,
  },
  signature: {
    level: 4,
    labelTr: 'İmza (Seviye 4)',
    relativeGainDb: 0,
    minRelativeGainDb: -2,
    maxRelativeGainDb: 0,
    targetPerceptualLufs: -16.5,
    defaultCooldownMs: 250,
    polyphonyPolicy: 'exclusive',
    maxFadeInMs: 35,
    maxFadeOutMs: 80,
  },
};

export const SOUND_EVENTS: readonly SoundEventSpec[] = [
  // =========================================================================
  // GROUP A — MICRO UI INTERACTIONS (13)
  // Targets are design guidelines (NEVER hard upper cutoffs; preserve natural decay to -50 dBFS)
  // =========================================================================
  {
    id: 'ui_click',
    group: 'micro_ui',
    labelTr: 'Buton Tıklama',
    descriptionTr: 'Genel düğme basışı; kısa, temiz, doğal decay kuyruklu dokunsal yanıt.',
    importance: 'micro',
    variantCount: 1,
    minPreferredSec: 0.1,
    maxPreferredSec: 0.3,
    idealSec: 0.18,
    hardMinSec: 0.02,
    hardMaxSec: 1.5,
    cooldownMs: 45,
    polyphonyPolicy: 'throttle',
    inScopes: ['PREMIUM', 'COMPLETE'],
  },
  {
    id: 'ui_select',
    group: 'micro_ui',
    labelTr: 'Seçim / Onay',
    descriptionTr: 'Liste öğesi veya aksiyon onayı; tıklamadan daha dolgun ve doğal sönümlenmeli.',
    importance: 'interaction',
    variantCount: 1,
    minPreferredSec: 0.2,
    maxPreferredSec: 0.6,
    idealSec: 0.35,
    hardMinSec: 0.2,
    hardMaxSec: 2.5,
    cooldownMs: 55,
    polyphonyPolicy: 'replace_same',
    inScopes: ['PREMIUM', 'COMPLETE'],
  },
  {
    id: 'ui_hover',
    group: 'micro_ui',
    labelTr: 'Üzerine Gelme (Opsiyonel)',
    descriptionTr: 'Çok yumuşak mikro nefes/tık; Flow varsayılanında kapalı, yalnızca Immersive profilde açık.',
    importance: 'micro',
    variantCount: 1,
    minPreferredSec: 0.04,
    maxPreferredSec: 0.12,
    idealSec: 0.08,
    hardMinSec: 0.015,
    hardMaxSec: 0.8,
    cooldownMs: 70,
    polyphonyPolicy: 'throttle',
    defaultDisabledInFlow: true,
    inScopes: ['COMPLETE'],
  },
  {
    id: 'ui_open',
    group: 'micro_ui',
    labelTr: 'Panel / Modal Açılış',
    descriptionTr: 'Pencere, çekmece veya diyalog açılış hareketi; doğal decay kuyruğu kesilmeden açılma hissi.',
    importance: 'interaction',
    variantCount: 1,
    minPreferredSec: 0.2,
    maxPreferredSec: 0.6,
    idealSec: 0.4,
    hardMinSec: 0.2,
    hardMaxSec: 2.5,
    cooldownMs: 90,
    polyphonyPolicy: 'replace_same',
    inScopes: ['PREMIUM', 'COMPLETE'],
  },
  {
    id: 'ui_close',
    group: 'micro_ui',
    labelTr: 'Panel / Modal Kapanış',
    descriptionTr: 'Pencere veya menü kapanışı; ui_open ile aynı aileden, doğal kuyruklu geri çekilme.',
    importance: 'interaction',
    variantCount: 1,
    minPreferredSec: 0.2,
    maxPreferredSec: 0.6,
    idealSec: 0.35,
    hardMinSec: 0.2,
    hardMaxSec: 2.5,
    cooldownMs: 90,
    polyphonyPolicy: 'replace_same',
    inScopes: ['PREMIUM', 'COMPLETE'],
  },
  {
    id: 'ui_tab',
    group: 'micro_ui',
    labelTr: 'Sekme Değişimi',
    descriptionTr: 'Görünüm veya sekme geçişi; yatay kayma veya ince mekanik indeksleme hissi.',
    importance: 'micro',
    variantCount: 1,
    minPreferredSec: 0.1,
    maxPreferredSec: 0.3,
    idealSec: 0.18,
    hardMinSec: 0.02,
    hardMaxSec: 1.5,
    cooldownMs: 50,
    polyphonyPolicy: 'throttle',
    inScopes: ['PREMIUM', 'COMPLETE'],
  },
  {
    id: 'ui_toggle_on',
    group: 'micro_ui',
    labelTr: 'Anahtar Aç (ON)',
    descriptionTr: 'Ayar açma; hafif yukarı/parlak kutuplu onay mekaniği.',
    importance: 'interaction',
    variantCount: 1,
    minPreferredSec: 0.2,
    maxPreferredSec: 0.6,
    idealSec: 0.32,
    hardMinSec: 0.2,
    hardMaxSec: 2.5,
    cooldownMs: 60,
    polyphonyPolicy: 'replace_same',
    inScopes: ['PREMIUM', 'COMPLETE'],
  },
  {
    id: 'ui_toggle_off',
    group: 'micro_ui',
    labelTr: 'Anahtar Kapat (OFF)',
    descriptionTr: 'Ayar kapama; ui_toggle_on ile eşleşik, hafif aşağı/mat kapanma tınısı.',
    importance: 'interaction',
    variantCount: 1,
    minPreferredSec: 0.2,
    maxPreferredSec: 0.6,
    idealSec: 0.3,
    hardMinSec: 0.2,
    hardMaxSec: 2.5,
    cooldownMs: 60,
    polyphonyPolicy: 'replace_same',
    inScopes: ['PREMIUM', 'COMPLETE'],
  },
  {
    id: 'ui_slider',
    group: 'micro_ui',
    labelTr: 'Kaydırıcı Adımı (Tick)',
    descriptionTr: 'Hız sınırlı mikro kademe tıkı; art arda 10+ kez duyulduğunda kulak yormaz.',
    importance: 'micro',
    variantCount: 1,
    minPreferredSec: 0.04,
    maxPreferredSec: 0.12,
    idealSec: 0.075,
    hardMinSec: 0.015,
    hardMaxSec: 0.8,
    cooldownMs: 40,
    polyphonyPolicy: 'throttle',
    inScopes: ['PREMIUM', 'COMPLETE'],
  },
  {
    id: 'ui_dropdown',
    group: 'micro_ui',
    labelTr: 'Açılır Menü',
    descriptionTr: 'Seçenek listesi açılma/kapanma hareketi.',
    importance: 'micro',
    variantCount: 1,
    minPreferredSec: 0.1,
    maxPreferredSec: 0.3,
    idealSec: 0.18,
    hardMinSec: 0.02,
    hardMaxSec: 1.5,
    cooldownMs: 60,
    polyphonyPolicy: 'replace_same',
    fallbackAliasOf: 'ui_open',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'ui_check',
    group: 'micro_ui',
    labelTr: 'Görev / Kutu İşaretleme',
    descriptionTr: 'Alt görev veya onay kutusu tamamlama; tatmin edici doğal onay tınısı.',
    importance: 'interaction',
    variantCount: 1,
    minPreferredSec: 0.2,
    maxPreferredSec: 0.6,
    idealSec: 0.32,
    hardMinSec: 0.2,
    hardMaxSec: 2.5,
    cooldownMs: 60,
    polyphonyPolicy: 'replace_same',
    fallbackAliasOf: 'ui_select',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'ui_save',
    group: 'micro_ui',
    labelTr: 'Kaydetme Onayı',
    descriptionTr: 'Ayar veya veri kaydı tamamlandı; güven veren, doğal kuyruklu onay tınısı.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.4,
    maxPreferredSec: 1.0,
    idealSec: 0.65,
    hardMinSec: 0.4,
    hardMaxSec: 3.5,
    cooldownMs: 150,
    polyphonyPolicy: 'duck_lower',
    inScopes: ['PREMIUM', 'COMPLETE'],
  },
  {
    id: 'ui_reset',
    group: 'micro_ui',
    labelTr: 'Sıfırlama / Geri Al',
    descriptionTr: 'Filtre veya sayaç sıfırlama; nötr geri dönüş hissi.',
    importance: 'interaction',
    variantCount: 1,
    minPreferredSec: 0.2,
    maxPreferredSec: 0.6,
    idealSec: 0.35,
    hardMinSec: 0.2,
    hardMaxSec: 2.5,
    cooldownMs: 100,
    polyphonyPolicy: 'replace_same',
    fallbackAliasOf: 'ui_close',
    inScopes: ['COMPLETE'],
  },

  // =========================================================================
  // GROUP B — FOCUS & COGNITIVE FLOW EVENTS (12; start/end = 3 variants each)
  // =========================================================================
  {
    id: 'start',
    group: 'focus_cognitive',
    labelTr: 'Focus Start (3 Varyant)',
    descriptionTr: 'Odak oturumu başlangıç imzası; görev başlangıcı gibi motive edici, doğal sönümlenmeli müzikal ifade.',
    importance: 'signature',
    variantCount: 3,
    minPreferredSec: 1.5,
    maxPreferredSec: 3.0,
    idealSec: 2.2,
    hardMinSec: 1.5,
    hardMaxSec: 6.5,
    cooldownMs: 300,
    polyphonyPolicy: 'exclusive',
    inScopes: ['ESSENTIAL', 'PREMIUM', 'COMPLETE'],
  },
  {
    id: 'end',
    group: 'focus_cognitive',
    labelTr: 'Focus Complete (3 Varyant)',
    descriptionTr: 'Odak tamamlanma imzası; görev başarımı gibi tam müzikal cümle ve doğal kuyruk çözülmesi.',
    importance: 'signature',
    variantCount: 3,
    minPreferredSec: 3.0,
    maxPreferredSec: 5.0,
    idealSec: 4.0,
    hardMinSec: 3.0,
    hardMaxSec: 10.0,
    cooldownMs: 300,
    polyphonyPolicy: 'exclusive',
    inScopes: ['ESSENTIAL', 'PREMIUM', 'COMPLETE'],
  },
  {
    id: 'pause',
    group: 'focus_cognitive',
    labelTr: 'Odak Duraklat',
    descriptionTr: 'Oyun duraklatma menüsü gibi sakin, kontrollü askıya alma tınısı.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.4,
    maxPreferredSec: 1.0,
    idealSec: 0.65,
    hardMinSec: 0.4,
    hardMaxSec: 3.5,
    cooldownMs: 140,
    polyphonyPolicy: 'duck_lower',
    inScopes: ['ESSENTIAL', 'PREMIUM', 'COMPLETE'],
  },
  {
    id: 'resume',
    group: 'focus_cognitive',
    labelTr: 'Odağa Devam Et',
    descriptionTr: 'Duraklatmadan oyuna dönüş; odak akışını kırmadan nazikçe yeniden devreye alma.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.4,
    maxPreferredSec: 1.0,
    idealSec: 0.65,
    hardMinSec: 0.4,
    hardMaxSec: 3.5,
    cooldownMs: 140,
    polyphonyPolicy: 'duck_lower',
    inScopes: ['ESSENTIAL', 'PREMIUM', 'COMPLETE'],
  },
  {
    id: 'cancel',
    group: 'focus_cognitive',
    labelTr: 'Oturum İptal',
    descriptionTr: 'Yargılamayan, yumuşak geri çekilme; asla sert hata alarmı gibi değil.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.4,
    maxPreferredSec: 1.0,
    idealSec: 0.65,
    hardMinSec: 0.4,
    hardMaxSec: 3.5,
    cooldownMs: 140,
    polyphonyPolicy: 'duck_lower',
    fallbackAliasOf: 'ui_close',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'break_start',
    group: 'focus_cognitive',
    labelTr: 'Mola Başlangıcı',
    descriptionTr: 'Gevşeme ve dinlenme geçişi; sıcak, nefes açan müzikal çözülme.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 1.0,
    maxPreferredSec: 2.5,
    idealSec: 1.8,
    hardMinSec: 1.0,
    hardMaxSec: 6.0,
    cooldownMs: 250,
    polyphonyPolicy: 'duck_lower',
    inScopes: ['ESSENTIAL', 'PREMIUM', 'COMPLETE'],
  },
  {
    id: 'break_end',
    group: 'focus_cognitive',
    labelTr: 'Mola Bitişi',
    descriptionTr: 'Çalışmaya nazik dönüş çağrısı; asla çalar saat veya keskin zil gibi değil.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 1.0,
    maxPreferredSec: 2.5,
    idealSec: 1.8,
    hardMinSec: 1.0,
    hardMaxSec: 6.0,
    cooldownMs: 250,
    polyphonyPolicy: 'duck_lower',
    inScopes: ['ESSENTIAL', 'PREMIUM', 'COMPLETE'],
  },
  {
    id: 'breath_start',
    group: 'focus_cognitive',
    labelTr: 'Nefes Egzersizi Başlangıcı',
    descriptionTr: 'Yavaş, yumuşak atakla açılan sakinleştirici ipucu.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 1.0,
    maxPreferredSec: 2.5,
    idealSec: 1.8,
    hardMinSec: 1.0,
    hardMaxSec: 6.0,
    cooldownMs: 300,
    polyphonyPolicy: 'duck_lower',
    fallbackAliasOf: 'break_start',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'hyperfocus_alert',
    group: 'focus_cognitive',
    labelTr: 'Hiperodak Nazik Hatırlatma',
    descriptionTr: 'Uzun süren odaklanmada şok etmeyen, yumuşak farkındalık ipucu.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.8,
    maxPreferredSec: 2.0,
    idealSec: 1.3,
    hardMinSec: 0.8,
    hardMaxSec: 5.0,
    cooldownMs: 400,
    polyphonyPolicy: 'duck_lower',
    fallbackAliasOf: 'notification',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'mindpark_add',
    group: 'focus_cognitive',
    labelTr: 'MindPark Not Ekle',
    descriptionTr: 'Zihinden geçen düşünceyi hızla parka bırakma; hafif ve tatmin edici bırakma sesi.',
    importance: 'interaction',
    variantCount: 1,
    minPreferredSec: 0.2,
    maxPreferredSec: 0.6,
    idealSec: 0.35,
    hardMinSec: 0.2,
    hardMaxSec: 2.5,
    cooldownMs: 80,
    polyphonyPolicy: 'replace_same',
    fallbackAliasOf: 'ui_save',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'return_focus',
    group: 'focus_cognitive',
    labelTr: 'Odağa Geri Dönüş',
    descriptionTr: 'Dikkat dağılmasından sonra yumuşak yeniden hizalanma.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 1.0,
    maxPreferredSec: 2.5,
    idealSec: 1.6,
    hardMinSec: 1.0,
    hardMaxSec: 6.0,
    cooldownMs: 200,
    polyphonyPolicy: 'duck_lower',
    fallbackAliasOf: 'resume',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'stuck_mode',
    group: 'focus_cognitive',
    labelTr: 'Tıkanma Modu Desteği',
    descriptionTr: 'Küçük ilk adımı başlatan destekleyici, baskısız tema tonu.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.4,
    maxPreferredSec: 1.0,
    idealSec: 0.7,
    hardMinSec: 0.4,
    hardMaxSec: 3.5,
    cooldownMs: 250,
    polyphonyPolicy: 'duck_lower',
    fallbackAliasOf: 'break_end',
    inScopes: ['COMPLETE'],
  },

  // =========================================================================
  // GROUP C — SYSTEM & ATMOSPHERIC EVENTS (10)
  // =========================================================================
  {
    id: 'theme_switch',
    group: 'system_atmospheric',
    labelTr: 'Tema Değişimi İmzası',
    descriptionTr: 'Yeni oyun teması seçildiğinde anında o oyunun dünyasını tanıtan tam mühür.',
    importance: 'signature',
    variantCount: 1,
    minPreferredSec: 1.5,
    maxPreferredSec: 3.0,
    idealSec: 2.2,
    hardMinSec: 1.5,
    hardMaxSec: 6.5,
    cooldownMs: 250,
    polyphonyPolicy: 'exclusive',
    inScopes: ['PREMIUM', 'COMPLETE'],
  },
  {
    id: 'app_welcome',
    group: 'system_atmospheric',
    labelTr: 'Uygulama Karşılama',
    descriptionTr: 'Açılışta hafif ve zarif atmosferik karşılama (opsiyonel/sessizleştirilebilir).',
    importance: 'signature',
    variantCount: 1,
    minPreferredSec: 1.5,
    maxPreferredSec: 3.0,
    idealSec: 2.4,
    hardMinSec: 1.5,
    hardMaxSec: 6.5,
    cooldownMs: 500,
    polyphonyPolicy: 'exclusive',
    fallbackAliasOf: 'theme_switch',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'deepfocus_enter',
    group: 'system_atmospheric',
    labelTr: 'Derin Odak Girişi',
    descriptionTr: 'Dış dünyayı kapatan, odaklı bir alana geçiş hissi.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.4,
    maxPreferredSec: 1.5,
    idealSec: 0.95,
    hardMinSec: 0.4,
    hardMaxSec: 4.5,
    cooldownMs: 250,
    polyphonyPolicy: 'duck_lower',
    inScopes: ['PREMIUM', 'COMPLETE'],
  },
  {
    id: 'deepfocus_exit',
    group: 'system_atmospheric',
    labelTr: 'Derin Odak Çıkışı',
    descriptionTr: 'Derin odak katmanından ferah ve yumuşak çıkış.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.4,
    maxPreferredSec: 1.5,
    idealSec: 0.9,
    hardMinSec: 0.4,
    hardMaxSec: 4.5,
    cooldownMs: 250,
    polyphonyPolicy: 'duck_lower',
    fallbackAliasOf: 'ui_close',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'fullscreen',
    group: 'system_atmospheric',
    labelTr: 'Tam Ekran Geçişi',
    descriptionTr: 'Çerçeve genişleme/daralma mekaniği.',
    importance: 'interaction',
    variantCount: 1,
    minPreferredSec: 0.4,
    maxPreferredSec: 1.5,
    idealSec: 0.75,
    hardMinSec: 0.4,
    hardMaxSec: 4.5,
    cooldownMs: 120,
    polyphonyPolicy: 'replace_same',
    fallbackAliasOf: 'ui_open',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'media_import',
    group: 'system_atmospheric',
    labelTr: 'Medya / Veri İçe Aktarım',
    descriptionTr: 'Ses veya dosya başarıyla içeri alındığında temiz onay.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.4,
    maxPreferredSec: 1.5,
    idealSec: 0.85,
    hardMinSec: 0.4,
    hardMaxSec: 4.5,
    cooldownMs: 150,
    polyphonyPolicy: 'duck_lower',
    fallbackAliasOf: 'ui_save',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'backup_success',
    group: 'system_atmospheric',
    labelTr: 'Yedekleme Başarılı',
    descriptionTr: 'Güvenli arşiv tamamlandı onayı.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.4,
    maxPreferredSec: 1.5,
    idealSec: 0.9,
    hardMinSec: 0.4,
    hardMaxSec: 4.5,
    cooldownMs: 200,
    polyphonyPolicy: 'duck_lower',
    fallbackAliasOf: 'ui_save',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'error',
    group: 'system_atmospheric',
    labelTr: 'Hata / Geçersiz İşlem',
    descriptionTr: 'Oyun arayüzündeki "kilitli/geçersiz" uyarısı gibi net ama agresif olmayan düşük tını.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.8,
    maxPreferredSec: 2.0,
    idealSec: 1.2,
    hardMinSec: 0.8,
    hardMaxSec: 5.0,
    cooldownMs: 160,
    polyphonyPolicy: 'duck_lower',
    inScopes: ['PREMIUM', 'COMPLETE'],
  },
  {
    id: 'notification',
    group: 'system_atmospheric',
    labelTr: 'Yumuşak Bildirim',
    descriptionTr: 'Bilgilendirici, telefon zilinden uzak, oyun HUD bildirimi karakterinde.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.8,
    maxPreferredSec: 2.0,
    idealSec: 1.3,
    hardMinSec: 0.8,
    hardMaxSec: 5.0,
    cooldownMs: 250,
    polyphonyPolicy: 'duck_lower',
    inScopes: ['PREMIUM', 'COMPLETE'],
  },
  {
    id: 'library_open',
    group: 'system_atmospheric',
    labelTr: 'Kütüphane / Envanter Açılış',
    descriptionTr: 'Oyun envanteri veya arşiv ekranı açılışı gibi karakteristik ekran geçişi.',
    importance: 'interaction',
    variantCount: 1,
    minPreferredSec: 0.4,
    maxPreferredSec: 1.5,
    idealSec: 0.8,
    hardMinSec: 0.4,
    hardMaxSec: 4.5,
    cooldownMs: 140,
    polyphonyPolicy: 'replace_same',
    fallbackAliasOf: 'ui_open',
    inScopes: ['COMPLETE'],
  },

  // =========================================================================
  // GROUP D — EXTENDED / OPTIONAL EVENTS (9, COMPLETE scope; does not affect Core 35)
  // =========================================================================
  {
    id: 'last_10s_warning',
    group: 'extended',
    labelTr: 'Son 10 Saniye Uyarısı (Opsiyonel)',
    descriptionTr: 'Odak veya mola bitimine son 10 saniye kala nazik, paniksiz zaman ipucu.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.4,
    maxPreferredSec: 1.0,
    idealSec: 0.7,
    hardMinSec: 0.4,
    hardMaxSec: 3.0,
    cooldownMs: 500,
    polyphonyPolicy: 'duck_lower',
    optional: true,
    fallbackAliasOf: 'notification',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'long_break',
    group: 'extended',
    labelTr: 'Uzun Mola Başlangıcı (Opsiyonel)',
    descriptionTr: 'Çoklu odak döngüsü sonrası uzun dinlenme geçişi; geniş ve sıcak çözülme.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 1.0,
    maxPreferredSec: 2.5,
    idealSec: 1.8,
    hardMinSec: 1.0,
    hardMaxSec: 6.0,
    cooldownMs: 300,
    polyphonyPolicy: 'duck_lower',
    optional: true,
    fallbackAliasOf: 'break_start',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'cycle_complete',
    group: 'extended',
    labelTr: 'Odak Döngüsü Tamamlandı (Opsiyonel)',
    descriptionTr: 'Tam Pomodoro/odak döngüsü bitiminde tatmin edici müzikal kapanış.',
    importance: 'signature',
    variantCount: 1,
    minPreferredSec: 2.0,
    maxPreferredSec: 5.0,
    idealSec: 3.5,
    hardMinSec: 1.5,
    hardMaxSec: 9.0,
    cooldownMs: 350,
    polyphonyPolicy: 'exclusive',
    optional: true,
    fallbackAliasOf: 'end',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'task_add',
    group: 'extended',
    labelTr: 'Görev Ekle (Opsiyonel)',
    descriptionTr: 'Yeni görev oluşturulduğunda hafif, net ve dokunsal kayıt onayı.',
    importance: 'interaction',
    variantCount: 1,
    minPreferredSec: 0.2,
    maxPreferredSec: 0.6,
    idealSec: 0.35,
    hardMinSec: 0.2,
    hardMaxSec: 2.5,
    cooldownMs: 80,
    polyphonyPolicy: 'replace_same',
    optional: true,
    fallbackAliasOf: 'ui_select',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'task_complete',
    group: 'extended',
    labelTr: 'Görev Tamamlandı (Opsiyonel)',
    descriptionTr: 'Görev bitirildiğinde ödüllendirici ama abartısız tamamlanma tınısı.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.4,
    maxPreferredSec: 1.2,
    idealSec: 0.75,
    hardMinSec: 0.4,
    hardMaxSec: 3.5,
    cooldownMs: 140,
    polyphonyPolicy: 'duck_lower',
    optional: true,
    fallbackAliasOf: 'ui_save',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'task_delete',
    group: 'extended',
    labelTr: 'Görev Sil (Opsiyonel)',
    descriptionTr: 'Görev kaldırma işlemi için nötr, yumuşak ve yargılamayan geri çekilme.',
    importance: 'interaction',
    variantCount: 1,
    minPreferredSec: 0.2,
    maxPreferredSec: 0.6,
    idealSec: 0.35,
    hardMinSec: 0.2,
    hardMaxSec: 2.5,
    cooldownMs: 80,
    polyphonyPolicy: 'replace_same',
    optional: true,
    fallbackAliasOf: 'ui_close',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'achievement',
    group: 'extended',
    labelTr: 'Başarım Kilidi Açıldı (Opsiyonel)',
    descriptionTr: 'Kilometre taşı başarımı için tema kimliğine sadık olgun müzikal mühür.',
    importance: 'signature',
    variantCount: 1,
    minPreferredSec: 1.5,
    maxPreferredSec: 4.0,
    idealSec: 2.6,
    hardMinSec: 1.5,
    hardMaxSec: 7.5,
    cooldownMs: 400,
    polyphonyPolicy: 'exclusive',
    optional: true,
    fallbackAliasOf: 'end',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'level_up',
    group: 'extended',
    labelTr: 'Seviye Atlama (Opsiyonel)',
    descriptionTr: 'İlerleme eşiği geçişi; çizgi-film jingle yerine temanın gerçek akustik/synth imzası.',
    importance: 'signature',
    variantCount: 1,
    minPreferredSec: 1.5,
    maxPreferredSec: 4.0,
    idealSec: 2.5,
    hardMinSec: 1.5,
    hardMaxSec: 7.5,
    cooldownMs: 400,
    polyphonyPolicy: 'exclusive',
    optional: true,
    fallbackAliasOf: 'start',
    inScopes: ['COMPLETE'],
  },
  {
    id: 'streak',
    group: 'extended',
    labelTr: 'Seri / Streak Korundu (Opsiyonel)',
    descriptionTr: 'Günlük odak serisi devam ettiğinde sıcak ve motive edici kısa onay.',
    importance: 'functional',
    variantCount: 1,
    minPreferredSec: 0.8,
    maxPreferredSec: 2.0,
    idealSec: 1.3,
    hardMinSec: 0.8,
    hardMaxSec: 5.0,
    cooldownMs: 300,
    polyphonyPolicy: 'duck_lower',
    optional: true,
    fallbackAliasOf: 'notification',
    inScopes: ['COMPLETE'],
  },
] as const;

export const CORE_SOUND_EVENTS: readonly SoundEventSpec[] = SOUND_EVENTS.filter(
  (ev) => !ev.optional
);

export const EXTENDED_SOUND_EVENTS: readonly SoundEventSpec[] = SOUND_EVENTS.filter(
  (ev) => ev.group === 'extended'
);

export const SOUND_EVENT_MAP: Record<SoundEventId, SoundEventSpec> = Object.fromEntries(
  SOUND_EVENTS.map((ev) => [ev.id, ev])
) as Record<SoundEventId, SoundEventSpec>;

export const SOUND_EVENT_GROUPS: readonly {
  id: SoundEventGroup;
  labelTr: string;
  descriptionTr: string;
}[] = [
  {
    id: 'micro_ui',
    labelTr: 'Grup A — Mikro Arayüz Etkileşimleri',
    descriptionTr: 'Buton, seçim, sekme, anahtar, kaydırıcı ve panel hareketleri (13 olay).',
  },
  {
    id: 'focus_cognitive',
    labelTr: 'Grup B — Odak ve Bilişsel Akış Olayları',
    descriptionTr: 'Odak başlangıç/bitiş (3’er varyant), duraklatma, mola, nefes ve MindPark (12 olay).',
  },
  {
    id: 'system_atmospheric',
    labelTr: 'Grup C — Sistem ve Atmosfer Olayları',
    descriptionTr: 'Tema değişimi, karşılama, derin odak, bildirim ve hata sesleri (10 olay).',
  },
  {
    id: 'extended',
    labelTr: 'Grup D — Genişletilmiş / Opsiyonel Olaylar',
    descriptionTr:
      'Son 10 sn, uzun mola, döngü, görev yönetimi, başarım, seviye ve seri (9 opsiyonel olay; COMPLETE kapsamında, çekirdek 35’i etkilemez).',
  },
] as const;

export const CURATION_SCOPES: Record<
  CurationScope,
  {
    id: CurationScope;
    labelTr: string;
    shortDescTr: string;
    eventIds: SoundEventId[];
    optionalEventIds: SoundEventId[];
    targetFileCountPerTheme: number;
    optionalFileCountPerTheme: number;
  }
> = {
  ESSENTIAL: {
    id: 'ESSENTIAL',
    labelTr: 'Essential (Temel)',
    shortDescTr: 'Start (3) + End (3) + Pause/Resume + Break Start/End (10 dosya/tema)',
    eventIds: CORE_SOUND_EVENTS.filter((e) => e.inScopes.includes('ESSENTIAL')).map((e) => e.id),
    optionalEventIds: [],
    targetFileCountPerTheme: CORE_SOUND_EVENTS.filter((e) => e.inScopes.includes('ESSENTIAL')).reduce(
      (sum, e) => sum + e.variantCount,
      0
    ),
    optionalFileCountPerTheme: 0,
  },
  PREMIUM: {
    id: 'PREMIUM',
    labelTr: 'Premium Pilot (19 Olay)',
    shortDescTr:
      'İlk pilot kapsamı: 3 Start + 3 End + temel UI ailesi, tema mührü, derin odak, hata ve bildirim (23 dosya/tema)',
    eventIds: CORE_SOUND_EVENTS.filter((e) => e.inScopes.includes('PREMIUM')).map((e) => e.id),
    optionalEventIds: [],
    targetFileCountPerTheme: CORE_SOUND_EVENTS.filter((e) => e.inScopes.includes('PREMIUM')).reduce(
      (sum, e) => sum + e.variantCount,
      0
    ),
    optionalFileCountPerTheme: 0,
  },
  COMPLETE: {
    id: 'COMPLETE',
    labelTr: 'Complete (35 Çekirdek + 9 Opsiyonel)',
    shortDescTr:
      'Tam 35 çekirdek etkileşim olayı (start/end 3’er varyant: 39 dosya/tema) + 9 opsiyonel Grup D olayı',
    eventIds: CORE_SOUND_EVENTS.map((e) => e.id),
    optionalEventIds: EXTENDED_SOUND_EVENTS.map((e) => e.id),
    targetFileCountPerTheme: CORE_SOUND_EVENTS.reduce((sum, e) => sum + e.variantCount, 0),
    optionalFileCountPerTheme: EXTENDED_SOUND_EVENTS.reduce((sum, e) => sum + e.variantCount, 0),
  },
};

export const CALM_ALLOWED_EVENT_IDS: readonly SoundEventId[] = [
  'start',
  'end',
  'pause',
  'resume',
  'break_start',
  'break_end',
  'cycle_complete',
  'long_break',
] as const;

export const FLOW_PLAYBACK_PROFILES: Record<
  FlowPlaybackProfile,
  {
    id: FlowPlaybackProfile;
    labelTr: string;
    descriptionTr: string;
    allowedClasses: EventImportanceClass[];
    allowedEventIds?: readonly SoundEventId[];
    hoverEnabled: boolean;
    masterVolumeMultiplier: number;
  }
> = {
  CALM: {
    id: 'CALM',
    labelTr: 'Calm (Sakin)',
    descriptionTr:
      'Yalnızca 8 temel odak döngüsü olayı (start, end, pause, resume, break_start, break_end, cycle_complete, long_break); diğer tüm UI ve sistem olayları sessizdir.',
    allowedClasses: ['signature', 'functional'],
    allowedEventIds: [...CALM_ALLOWED_EVENT_IDS],
    hoverEnabled: false,
    masterVolumeMultiplier: 0.85,
  },
  PREMIUM: {
    id: 'PREMIUM',
    labelTr: 'Premium (Önerilen)',
    descriptionTr: 'Tüm odak, sistem ve dokunsal UI etkileşimleri dengeli seviyede; hover kapalı.',
    allowedClasses: ['signature', 'functional', 'interaction', 'micro'],
    hoverEnabled: false,
    masterVolumeMultiplier: 1.0,
  },
  IMMERSIVE: {
    id: 'IMMERSIVE',
    labelTr: 'Immersive (Tam Oyun)',
    descriptionTr: 'Hover dahil tüm 35 çekirdek + opsiyonel etkileşim katmanı aktif; sıkı hız sınırı ve polifoni korumalı.',
    allowedClasses: ['signature', 'functional', 'interaction', 'micro'],
    hoverEnabled: true,
    masterVolumeMultiplier: 1.0,
  },
};

export function isValidSoundEventId(value: unknown): value is SoundEventId {
  return typeof value === 'string' && Object.hasOwn(SOUND_EVENT_MAP,value);
}

export function getScopeEvents(
  scope: CurationScope,
  includeOptional = false
): SoundEventSpec[] {
  return SOUND_EVENTS.filter(
    (e) => e.inScopes.includes(scope) && (includeOptional || !e.optional)
  );
}

export const DEFAULT_EXCLUSIVE_CORE_LOCK_MS = 400;

export const SOUND_EVENT_ALIAS_MAP: Partial<Record<SoundEventId, SoundEventId>> =
  Object.fromEntries(
    SOUND_EVENTS.filter((ev) => ev.fallbackAliasOf !== undefined).map((ev) => [
      ev.id,
      ev.fallbackAliasOf!,
    ])
  ) as Partial<Record<SoundEventId, SoundEventId>>;

export function getAllowedEventIdsForProfile(
  profile: FlowPlaybackProfile,
  includeOptional = false
): SoundEventId[] {
  const cfg = FLOW_PLAYBACK_PROFILES[profile];
  if (cfg.allowedEventIds) {
    const explicitSet = new Set<SoundEventId>(cfg.allowedEventIds);
    return cfg.allowedEventIds.filter((id) => {
      const ev = SOUND_EVENT_MAP[id];
      return (
        Boolean(ev) &&
        explicitSet.has(id) &&
        cfg.allowedClasses.includes(ev.importance) &&
        (cfg.hoverEnabled || !ev.defaultDisabledInFlow)
      );
    });
  }
  return SOUND_EVENTS.filter(
    (ev) =>
      (includeOptional || !ev.optional) &&
      cfg.allowedClasses.includes(ev.importance) &&
      (cfg.hoverEnabled || !ev.defaultDisabledInFlow)
  ).map((ev) => ev.id);
}

/**
 * Resolves the semantic manifest `category` for any event:
 * - 'start' / 'end' keep their explicit category name
 * - Group D optional events resolve to 'extended'
 * - Remaining 33 core events resolve to their importance class ('micro' | 'interaction' | 'functional' | 'signature')
 */
export function resolveManifestCategory(eventId: SoundEventId): ManifestCategory {
  if (eventId === 'start') return 'start';
  if (eventId === 'end') return 'end';
  const spec = SOUND_EVENT_MAP[eventId];
  if (spec.group === 'extended') return 'extended';
  return spec.importance;
}
