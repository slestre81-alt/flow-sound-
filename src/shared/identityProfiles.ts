import type { GameAudioIdentityProfile, GameCode } from './types';

export const GAME_AUDIO_IDENTITY_PROFILES: Record<GameCode, GameAudioIdentityProfile> = {
  cyberpunk: {
    gameCode: 'cyberpunk',
    gameName: 'Cyberpunk 2077',
    signatureSummary:
      'Kiroshi optik HUD, Netrunner arayüzü ve 2077 Night City donanımının keskin, cam-metal mikro klikleri ile sıcak analog/dijital hibrit synth çözülüşlerinin birleşimi.',
    uiSoundCharacter:
      'Kuru, ultra-temiz optik/dijital röle tıkları (`ui_menu_*`, `ui_hacking_*`), ince yüksek-orta netlikte veri onayları, mikro glitch veya filtre taraması hissi taşıyan ama asla cırtlak olmayan HUD tepkileri.',
    instrumentsAndMaterials: [
      'Analog polifonik synth (Prophet / CS-80 karakteri, sıcak düşük-orta gövde)',
      'Mikro cam-metal elektro-optik anahtar ve kısa dijital transient',
      'İnce bant-geçişli (band-pass) veri akışı ve hologram tarama dokusu',
      'Kontrollü sub-bass temel (boğucu olmayan, net gövde)',
    ],
    transientProfile:
      'Mikro UI seslerinde 2–10 ms keskin ama yuvarlatılmış dijital atak; imza stingerlarda yumuşak filtre açılımı + temiz armonik oturma.',
    timbreAndTexture:
      'Soğuk cam/krom arayüz yüzeyi ile sıcak analog tüp/synth armonisinin dengeli kontrastı; yüksek teknolojili ama endüstriyel/kaba olmayan modern Night City estetiği.',
    frequencyBalance:
      'Mikro UI: 1.2–4.5 kHz netlik, 8 kHz üstü keskin sibilans yok. İmza sesler: 180–600 Hz sıcak analog gövde + 2–5 kHz kristal parlaklık.',
    harmonicStructure:
      'Minör-dokuzlu veya askıda (sus2/sus4) fütüristik aralıklar; bitişte ferah ve kararlı akor çözülmesi.',
    decayAndReverb:
      'Mikro UI kuru ve net (100–300 ms; slider/hover 40–120 ms), etkileşim sesleri 200–600 ms. Focus Start 1.5–3.0 s sıkı ama doğal sönümleme; Focus Complete 3.0–5.0 s kontrollü analog oda/synth kuyruğu (-50 dBFS’e dek kesilmeden).',
    menuInteractionLanguage:
      'Hızlı, kesin, taktiksel Kiroshi/Cyberdeck geri bildirimi: açılışta kısa filtreli açılma, kapanışta düşük tonlu geri çekilme, hatada çift-vuruşlu erişim reddi.',
    missionAndFocusCharacter:
      'Start: Görev / Gig / Netrunner bağlantısı aktifleşti hissi. End: Görev tamamlandı (`ui_jingle_quest_*`) rahatlaması ve temiz analog synth çözülüşü.',
    atmosphericMotifs: [
      'Kiroshi optik odaklanma ve tarama',
      'Holocall / Shard veri senkronizasyonu',
      'Night City gece yağmuru altında sıcak analog pad',
    ],
    mustNotConfuseWith: [
      'GTA 6: Tropikal 80’ler güneşli synthwave/electric piano sıcaklığına kaymamalı; Cyberpunk daha koyu, teknik ve donanımsal HUD karakterindedir.',
      'Death Stranding 2: DS2 daha steril, melankolik, geniş boşluklu ve organik-elektronik minimalizmdir; Cyberpunk daha keskin ve sibernetik arayüzlüdür.',
      'Jenerik uzay/lazer sci-fi: 1990’lar arcade lazeri, kaba oscillator beep veya ucuz robot bleep kesinlikle elenir.',
    ],
    bannedGenericSounds: [
      'Ucuz sine/square oscillator beep',
      'Telefon bildirim zili / WhatsApp ding',
      'Aşırı distorted glitch gürültüsü veya kulak tırmalayan 8 kHz+ tiz ötme',
      'Silah, patlama, konuşma veya bitişsiz/döngüsel uzun ambient drone',
    ],
    referenceKeywords: [
      'ui_menu',
      'ui_hacking',
      'ui_jingle',
      'ui_scanner',
      'ui_shard',
      'ui_focus',
      'ui_generic',
    ],
  },

  gta6: {
    gameCode: 'gta6',
    gameName: 'GTA 6 (Leonida / Vice City)',
    signatureSummary:
      'Modern Rockstar Frontend & akıllı telefon (`PHONE_APP_SOUNDSET`) dokunsallığı ile sıcak Miami/Leonida güneşli analog synth, Rhodes/electric piano ve rafine pop-sinematik başarı hissi.',
    uiSoundCharacter:
      'Rockstar’a özgü pürüzsüz, tok, yüksek prodüksiyonlu modern UI tıkları (`NAV_UP`, `NAV_DOWN`, `ACCEPT`, `BACK`, `SELECT`); akıllı telefon haptik dokunuşu ile sinematik menü ağırlığının dengesi.',
    instrumentsAndMaterials: [
      'Sıcak analog polifonik synth & hafif chorus’lu modern Miami pad',
      'Rhodes / elektrik piyano ve yumuşak analog pluck',
      'Haptik modern telefon/cam dokunma tıkları ve tok düşük-orta onay vurgusu',
      'Rafine bas-gitar / analog sub vurgusu (imza görev geçişlerinde)',
    ],
    transientProfile:
      'Yumuşak-tok haptik atak (4–15 ms), asla cam kırığı gibi sivri değil; menü navigasyonunda son derece pürüzsüz.',
    timbreAndTexture:
      'Sıcak, güneşli, sinematik, lüks modern sahil metropolü; yüksek cilalı prodüksiyon kalitesi.',
    frequencyBalance:
      'Dengeli sıcak alt-orta (150–500 Hz) + ipeksi üst-orta (1.5–4 kHz); metalik veya siber sertlik yok.',
    harmonicStructure:
      'Majör-yedili, sıcak 9’lu ve rahatlatıcı soul/synth-pop armonik çözülüşler.',
    decayAndReverb:
      'Mikro telefon/UI tıkları temiz (100–300 ms; slider/hover 40–120 ms), etkileşim sesleri 200–600 ms. Focus Start 1.5–3.0 s, Focus Complete 3.0–5.0 s sıcak analog kuyruklu (doğal decay kesilmeden).',
    menuInteractionLanguage:
      'Hızlı, modern telefon & harita/waypoint arayüzü (`PHONE_APP_SOUNDSET`, Pause, Settings, Waypoint); her aksiyon tok ve kendinden emin.',
    missionAndFocusCharacter:
      'Start: Görev aktivasyonu / Leonida akışına giriş — enerjik ama telaşsız modern synth pluck. End: Mission Passed ferahlığı — sıcak, tatmin edici müzikal akor.',
    atmosphericMotifs: [
      'Modern akıllı telefon haptik arayüzü',
      'Vice/Leonida gün batımı sıcak analog armoni',
      'Rockstar harita waypoint işaretleme ağırlığı',
    ],
    mustNotConfuseWith: [
      'Cyberpunk 2077: Sibernetik soğuk dijital glitch veya Kiroshi optik keskinliği olmamalı; GTA 6 çok daha sıcak, insan-odaklı ve modern yaşam tarzı hislidir.',
      'GTA V / GTA Online / Vice City (2002): Eski oyunların ikonik sesleri asla GTA 6 orijinali gibi etiketlenmez.',
    ],
    bannedGenericSounds: [
      'Eski 8-bit / retro arcade sesleri',
      'Siber lazer / robotik bilgisayar bip sesleri',
      'Agresif siren, silah, motor gürültüsü veya kalabalık konuşması',
      'Ucuz stok telefon mesaj bildirimleri',
    ],
    referenceKeywords: [
      'PHONE_APP_SOUNDSET',
      'NAV_UP',
      'NAV_DOWN',
      'ACCEPT',
      'BACK',
      'SELECT',
      'WAYPOINT',
      'PAUSE',
    ],
  },

  rdr2: {
    gameCode: 'rdr2',
    gameName: 'Red Dead Redemption 2',
    signatureSummary:
      '1899 sınır dönemi dokunsal katalog kağıdı, ahşap/pirinç mekanik tıklar (`HUD_PLAYER_MENU`), doğal akustik/resonator gitar ve ağırbaşlı pastoral western dinginliği.',
    uiSoundCharacter:
      'Tamamen organik ve fiziksel: kalın katalog sayfası hışırtısı, deri/ahşap dokunma, mat pirinç/demir kilit tıkı; hiçbir dijital synth veya elektronik bip içermez.',
    instrumentsAndMaterials: [
      'Akustik steel-string gitar, resonator / Dobro ve hafif slide armonikleri',
      'Kalın basılı katalog kağıdı, deri defter ve cilalı ahşap mekanik tık',
      'Mat pirinç/çelik hafif dokunma (silah sesi değil, cep saati / kilit ağırlığı)',
      'Sıcak kontrbas veya alçak yaylı/harmonika nefesi (çok ölçülü)',
    ],
    transientProfile:
      'Doğal organik atak: ahşap/kağıt sürtünmesi ve parmakla çekilmiş gitar teli yumuşaklığı.',
    timbreAndTexture:
      'Tozlu, sıcak, el yapımı, analog oda akustiğine sahip 19. yüzyıl sonu gerçekçiliği.',
    frequencyBalance:
      'Zengin ahşap alt-orta (200–800 Hz) ve doğal akustik üst armonikler (1.5–4 kHz); yapay parlaklık yok.',
    harmonicStructure:
      'Açık beşliler, doğal minör/dorian ve sıcak pastoral akustik akorlar.',
    decayAndReverb:
      'Mikro UI sesleri yakın mikrofonlu, kuru oda sesi (100–300 ms; slider/hover 40–120 ms), etkileşim 200–600 ms. Focus Start 1.5–3.0 s, Focus Complete 3.0–5.0 s doğal ahşap gitar gövdesi ve yumuşak salon sönümlemesi (doğal kuyruk kesilmeden).',
    menuInteractionLanguage:
      'Ağırbaşlı, acele etmeyen katalog/günlük çevirme ve ahşap seçim vurgusu (`HUD_PLAYER_MENU`, `MENU_ENTER`, `MENU_CLOSE`).',
    missionAndFocusCharacter:
      'Start: Akustik gitar tek nota/harmonik veya sıcak slide girişi. End: Mission Complete dinginliği — doğal akustik gitar arpeji veya sıcak akor çözülmesi.',
    atmosphericMotifs: [
      'Arthur’un günlüğü / Wheeler Rawson kataloğu sayfa dokusu',
      'Akşam kampı sıcak akustik gitar tınısı',
      'Ağırbaşlı cep saati / ahşap mekanik onay',
    ],
    mustNotConfuseWith: [
      'The Witcher 3: Ortaçağ lavta/kelt arpı/slav folkloru değil; Amerikan sınır dönemi akustik/steel gitar ve katalog kağıdıdır.',
      'Paper: Paper daha modern, steril ve minimalist ofis/piyano sadeliğindedir; RDR2 daha sıcak, tozlu, ahşap ve western karakterlidir.',
    ],
    bannedGenericSounds: [
      'Her türlü dijital synth, sci-fi blip veya elektronik bildirim',
      'Karikatür western kamçı şaklaması, at kişnemesi veya kovboy ıslığı klişesi',
      'Silah patlaması veya yüksek metalik çınlama',
    ],
    referenceKeywords: [
      'HUD_PLAYER_MENU',
      'MENU_ENTER',
      'MENU_CLOSE',
      'NAV_UP',
      'Mission_Complete_Sounds',
      'CATALOGUE',
    ],
  },

  witcher3: {
    gameCode: 'witcher3',
    gameName: 'The Witcher 3: Wild Hunt',
    signatureSummary:
      'Ortaçağ parşömen/deri arayüz dokusu, Slav-folklorik lavta, lir, kelt arpı ve hafif orkestral/koro nefesli görev kabul-tamamlama asaleti.',
    uiSoundCharacter:
      'Parşömen açılışı, ahşap envanter tıkı, yumuşak deri/çelik toka hissi; fantastik ama çocuksu veya çizgi-film parıltılı değil, olgun ve edebi.',
    instrumentsAndMaterials: [
      'Lavta (lute), mandolin, bağlama/saz ailesine yakın tel çekişleri ve kelt arpı',
      'Parşömen kağıdı, ahşap sandık/envanter ve mat demir/deri dokusu',
      'Yumuşak yaylı pizzicato veya sıcak ortaçağ flütü/keman nefesi',
      'Çok ölçülü madalyon/büyü titreşimi (imza geçişlerde, asla aşırı parlak değil)',
    ],
    transientProfile:
      'Net tel çekişi (pluck) veya parşömen sürtünmesi; yumuşak ama belirgin ortaçağ akustik karakteri.',
    timbreAndTexture:
      'Doğal ahşap, parşömen, taş salon ve otantik akustik halk enstrümanı sıcaklığı.',
    frequencyBalance:
      'Orta frekans odaklı doğal ahşap rezonansı (250–3.5 kHz); modern elektronik sub-bass veya dijital tiz yok.',
    harmonicStructure:
      'Modal (Dorian / Aeolian / Phrygian dokunuşlu) pastoral ve destansı akor çözülüşleri.',
    decayAndReverb:
      'Mikro UI sesleri kuru-yakın (100–300 ms; slider/hover 40–120 ms), etkileşim 200–600 ms. Focus Start 1.5–3.0 s, Focus Complete 3.0–5.0 s orta büyüklükte taş/ahşap salon yankısı (doğal kuyruk kesilmeden).',
    menuInteractionLanguage:
      'Bestiary/Journal sayfası çevirme, harita işaretleme, simya/envanter seçimi; organik ve tutarlı.',
    missionAndFocusCharacter:
      'Start: Quest Accepted asaleti — kısa lavta/arp veya yumuşak vurgu. End: Quest Completed huzuru — doğal pastoral enstrümantal çözülme.',
    atmosphericMotifs: [
      'Kaer Morhen / Toussaint pastoral enstrümantal tını',
      'Parşömen günlük ve mühür dokunsallığı',
      'Olgun karanlık-fantastik akustik sadelik',
    ],
    mustNotConfuseWith: [
      'Elden Ring: Elden Ring daha kutsal, yankılı, taş-katedral, gizemli ve hüzünlüdür; Witcher 3 daha dünyevi, folklorik, parşömen/lavta ve canlı hikaye anlatımlıdır.',
      'RDR2: Western steel-gitar/katalog değil, Avrupa ortaçağ parşömen/lavta/arp dokusudur.',
    ],
    bannedGenericSounds: [
      'Çizgi-film peri tozu / aşırı yüksek ışıltılı chime klişesi',
      'Dijital synth veya modern UI beep',
      'Kılıç çarpışması, canavar kükremesi veya bağıran vokal',
    ],
    referenceKeywords: [
      'gui_menu',
      'quest_accepted',
      'quest_completed',
      'ui_journal',
      'lute',
      'parchment',
    ],
  },

  eldenring: {
    gameCode: 'eldenring',
    gameName: 'Elden Ring',
    signatureSummary:
      'Site of Grace dinginliği, antik taş/altın çan rezonansı, kontrollü katedral yankısı ve gizemli, vakur, ağırbaşlı FromSoftware UI mimarisi.',
    uiSoundCharacter:
      'Minimalist, vakur ve dokunsal: antik taş/parşömen dokunuşu, çok düşük seviyeli metalik/altın çan fısıltısı, ağır ama yormayan FromSoftware menü geçişleri.',
    instrumentsAndMaterials: [
      'Yumuşak tibet/antik bronz-altın çan ve armonik rezonans (tizsiz, sıcak)',
      'Taş/mermer sürtünme ve mat demir/deri mikro UI tıkları',
      'Çok hafif eterik yaylı/koro armonik gövdesi (insan konuşması değil, saf armonik)',
      'Site of Grace tarzı altın ışık titreşimi (kontrollü düşük-orta temel)',
    ],
    transientProfile:
      'Yumuşak yükselişli (soft swell) imza sesleri; mikro UI’da kuru, ağır ve sade taş/metal dokunuşu.',
    timbreAndTexture:
      'Kutsal, antik, hafif gizemli ve derinlikli; yüksek sükunet ve ağırbaşlılık.',
    frequencyBalance:
      'Dengeli 180–900 Hz antik gövde + 1.5–3.5 kHz altın armonik parıltı; keskin 6 kHz+ metalik çınlama bastırılmış.',
    harmonicStructure:
      'Açık beşliler, dörtlüler ve kutsal/modal çözülüşler; modern pop akorları yok.',
    decayAndReverb:
      'Mikro UI tıkları kısa ve kontrollü (100–300 ms; slider/hover 40–120 ms), etkileşim 200–600 ms. Focus Start 1.5–3.0 s, Focus Complete / Grace çözülmesi 3.0–5.0 s zarif katedral/hava sönümlemesi (doğal kuyruk kesilmeden).',
    menuInteractionLanguage:
      'Sade, sessizliğe saygılı, kutsal bir el yazması veya kadim sunak arayüzü kullanıyormuş hissi.',
    missionAndFocusCharacter:
      'Start: Kadim odak çağrısı — gizemli, kontrollü ve vakur kısa rezonans. End: Site of Grace keşfi — derin huzur ve tatmin veren mistik çözülme.',
    atmosphericMotifs: [
      'Site of Grace altın huzuru',
      'Kadim taş tapınak yankısı (kontrollü)',
      'Minimalist vakur menü disiplini',
    ],
    mustNotConfuseWith: [
      'The Witcher 3: Halk müziği, lavta veya canlı tavern/folklor tınısı olmamalı; Elden Ring çok daha kutsal, soyut, taş/altın ve mistiktir.',
      'Korku/ambient drone: Karanlık korku efekti veya rahatsız edici uyumsuz (dissonant) sesler kesinlikle elenir.',
    ],
    bannedGenericSounds: [
      'Korku filmi jumpscare / dissonant screech',
      'Ucuz kilise çanı veya yüksek tizli metal vurma',
      'Dijital synth, lazer veya modern telefon bip sesi',
    ],
    referenceKeywords: [
      'wwise_ui',
      'site_of_grace',
      'menu_select',
      'menu_open',
      'grace_discovered',
    ],
  },

  ds2: {
    gameCode: 'ds2',
    gameName: 'Death Stranding 2: On The Beach',
    signatureSummary:
      'Odradek / Bridges / Drawbridge terminal hassasiyeti, ultra-temiz minimalist Japon sci-fi donanım sesleri ve melankolik, geniş, zarif atmosferik kapanışlar.',
    uiSoundCharacter:
      'Klinik ama duygusal: hassas optik tarayıcı klikleri, mikro mekanik röle/kilit tıkları, sade sinüzoidal-organik hibrit onaylar; son derece temiz ve boşluklu.',
    instrumentsAndMaterials: [
      'Hassas optik-mekanik tarayıcı (Odradek tarzı mikro kademeli klik)',
      'Sade, kristal temizliğinde minimalist dijital-analog tonlar (tizsiz)',
      'Hafif hava/okyanus esintili atmosferik synth pad (duygusal, geniş)',
      'Yumuşak cam/seramik dokunsal terminal tıkları',
    ],
    transientProfile:
      'Ultra-temiz, cerrahi hassasiyette mikro atak (2–8 ms) ve pürüzsüz üstel sönümleme.',
    timbreAndTexture:
      'Minimalist, geniş, sinematik, yüksek tasarım hassasiyetli (Kojima Productions endüstriyel tasarım hissi).',
    frequencyBalance:
      'Temiz 250–3.2 kHz odak, çok düşük gürültü tabanı; ne Cyberpunk gibi agresif/yoğun ne de ucuz beep gibi çıplak.',
    harmonicStructure:
      'Geniş aralıklı (open fifths, maj7, add9) melankolik ama umutlu ve zarif çözülüşler.',
    decayAndReverb:
      'Mikro UI tıkları ultra-kuru ve hassas (100–300 ms; slider/hover 40–120 ms), etkileşim 200–600 ms. Focus Start 1.5–3.0 s, teslimat/Focus Complete 3.0–5.0 s zarif, ferah ve duygusal kuyruklu (doğal decay kesilmeden).',
    menuInteractionLanguage:
      'Cuff Link / Terminal arayüzü gibi düzenli, sakin, yüksek hassasiyetli veri onayı ve rota planlama.',
    missionAndFocusCharacter:
      'Start: Yolculuk / bağlantı başlatma — sade, net, odak açıcı minimalist sinyal. End: Delivery Complete zarafeti — sakin, duygusal ve tatmin edici kapanış.',
    atmosphericMotifs: [
      'Hassas tarayıcı ve kargo/terminal onayı',
      'Geniş sahil / ufuk minimalizmi',
      'Duygusal ama abartısız modern Japon sci-fi estetiği',
    ],
    mustNotConfuseWith: [
      'Cyberpunk 2077: Night City’nin yoğun, sert, 80’ler analog-glitch enerjisi olmamalı; DS2 çok daha sakin, minimalist, steril ve duygusaldır.',
      'Death Stranding 1 (2019): DS1 sesleri referans ipucu olabilir ancak asla DS2_ORIGINAL olarak etiketlenmez.',
    ],
    bannedGenericSounds: [
      'Aşırı kalabalık synthwave veya ağır endüstriyel glitch',
      'Standart telefon bildirimi veya alarm sesi',
      'Kaba 1 kHz test tonu / ham osilatör bip',
    ],
    referenceKeywords: [
      'odradek',
      'terminal',
      'delivery_complete',
      'ui_scan',
      'drawbridge',
      'cufflink',
    ],
  },

  paper: {
    gameCode: 'paper',
    gameName: 'Paper (Minimal Organik)',
    signatureSummary:
      'El yapımı kağıt dokusu, yumuşak keçe piyano tuşu, doğal ahşap/kalimba tınısı ve sıfır yapaylık taşıyan huzurlu çalışma masası minimalizmi.',
    uiSoundCharacter:
      'Ultra-yumuşak organik dokunuş: ince defter sayfası çevirme, ahşap kalem/tuş tıkı, sıcak keçe/karton temasları; saatlerce çalışırken sıfır kulak yorgunluğu.',
    instrumentsAndMaterials: [
      'Gerçek kağıt/sayfa çevirme ve yumuşak karton dokunuşları (LaSonotheque CC0)',
      'Keçe piyano (felt piano) tek nota ve sıcak yakın mikrofonlu akorlar',
      'Ahşap marimba, kalimba ve yumuşak doğal ahşap/seramik tıklar',
      'Doğal oda sessizliği (yapay dijital efekt yok)',
    ],
    transientProfile:
      'Yuvarlak, keçe-yumuşaklığında organik atak; keskin yüksek frekanslı tıklama kesinlikle yok.',
    timbreAndTexture:
      'Sıcak, mat, kağıt-ahşap dokulu, son derece sakin ve dikkat dağıtmayan doğal ses ortamı.',
    frequencyBalance:
      'Sıcak 200–2.5 kHz organik gövde; 5 kHz üstü tamamen doğal ve yumuşak düşüşlü.',
    harmonicStructure:
      'Sade majör/add9 veya açık sıcak piyano/kalimba armonileri.',
    decayAndReverb:
      'Mikro UI sesleri yakın ve yumuşak (100–300 ms; slider/hover 40–120 ms), etkileşim 200–600 ms. Focus Start 1.5–3.0 s doğal piyano/kalimba ifadesi; Focus Complete 3.0–5.0 s doğal piyano/kalimba çözülmesi (kuyruk kesilmeden).',
    menuInteractionLanguage:
      'Fiziksel bir tasarım defteri ve ahşap çalışma masası kullanıyormuş hissi; zarif, sessiz, ölçülü.',
    missionAndFocusCharacter:
      'Start: Sakin bir nefes gibi yumuşak piyano/kalimba vurgusu. End: Temiz, doğal ve huzurlu armonik tamamlanma.',
    atmosphericMotifs: [
      'Gerçek sayfa çevirme ve defter dokunsallığı',
      'Keçe piyano ve ahşap çalışma masası huzuru',
      'Sıfır dijital yorgunluk',
    ],
    mustNotConfuseWith: [
      'RDR2: Western/resonator gitar veya 1899 tozlu katalog değil; Paper daha çağdaş, sade, keçe piyano ve temiz defter minimalizmidir.',
      'Elektronik/sci-fi temalar: Hiçbir sentetik synth, dijital bip veya fütüristik filtre içermez.',
    ],
    bannedGenericSounds: [
      'Sentetik synth / dijital UI beep',
      'Keskin plastik fare tıklaması veya tiz zil',
      'Uzun hışırtılı arka plan gürültüsü',
    ],
    referenceKeywords: [
      'page_turn',
      'paper_click',
      'felt_piano',
      'wood_tap',
      'kalimba',
      'kenney_interface',
    ],
  },
};

Reflect.deleteProperty(GAME_AUDIO_IDENTITY_PROFILES,'paper');
export const GAME_AUDIO_IDENTITY_LIST = Object.values(GAME_AUDIO_IDENTITY_PROFILES);
