# Flow Audio Integration Spec (v3.1.0)

Bu belge, Flow AI Sound Curator tarafından üretilen ses paketlerinin (`manifest.json` şema `3.1.0` + `48 kHz 16-bit PCM WAV`) Flow odak uygulaması içinde sıfır gecikmeli, kulak yormayan ve polifoni korumalı biçimde nasıl oynatılacağını tanımlar. Bu dosya, üretilen her ses paketi ZIP arşivinin kök dizininde `manifest.json` dosyasının yanında yer alır.

## 1. Dizin Yapısı ve Dosya Adlandırma
Her tema kendi alt klasöründe standart adlandırmayla paketlenir:
- `<themeId>/<themeId>_start_01.wav` .. `_03.wav` (rastgele veya sırayla döngü; `variantIndex: 1..3`)
- `<themeId>/<themeId>_end_01.wav` .. `_03.wav` (`variantIndex: 1..3`)
- `<themeId>/<themeId>_<eventId>_01.wav` (çekirdek 33 tek-varyant olay ve opsiyonel Grup D / `extended` olaylar; `variantIndex: 1`)
- `category` alanı anlamı: `start`/`end` olayları kendi adını (`"start"` / `"end"`), Grup D opsiyonel olayları (`last_10s_warning`, `long_break`, `cycle_complete`, `task_add`, `task_complete`, `task_delete`, `achievement`, `level_up`, `streak`) `"extended"`, diğer 33 çekirdek olay ise önem sınıfını (`"micro"`, `"interaction"`, `"functional"`, `"signature"`) taşır. Grup D olayları `COMPLETE` kapsamındadır ve çekirdek 35 eksiklik/tamamlama hesabını etkilemez.
- Kök dizinde `manifest.json` (`schemaVersion: "3.1.0"`), `FLOW_AUDIO_INTEGRATION_SPEC.md` ve `CREDITS.txt` bulunur. Paket tek bir temayı (`?gameCode=paper`) veya kullanıcının seçtiği birden fazla temayı (`?themes=cyberpunk,paper`) birlikte içerebilir.

## 2. Çalma Profilleri (`playbackContract.profiles`)
| Profil | İzin Verilen Olay Sınıfları | `ui_hover` | Genel Kazanç Çarpanı |
|---|---|---|---|
| `CALM` | `signature`, `functional` *(yalnızca `allowedEventIds` içindeki 8 temel olay)* | Kapalı (`false`) | `0.85` |
| `PREMIUM` *(Varsayılan)* | `signature`, `functional`, `interaction`, `micro` | Kapalı (`false`) | `1.0` |
| `IMMERSIVE` | `signature`, `functional`, `interaction`, `micro` | Açık (`true`) | `1.0` |

### `CALM` Profili Açık Olay Listesi (8 Odak Döngüsü Olayı — `allowedEventIds`)
`CALM` profili, derin odak sırasında dikkat dağıtıcı UI ve sistem bildirimlerini önlemek için `playbackContract.profiles.CALM.allowedEventIds` (opsiyonel, geriye dönük uyumlu alan) üzerinden yalnızca **8 temel odak döngüsü olayını** çalar:
- **İmza (`signature`, 3):** `start`, `end`, `cycle_complete` *(pakette yoksa opsiyonel alias: `end`)*
- **Temel İşlevsel (`functional`, 5):** `pause`, `resume`, `break_start`, `break_end`, `long_break` *(pakette yoksa opsiyonel alias: `break_start`)*
- Diğer tüm `micro`, `interaction`, sistem/bildirim (`theme_switch`, `notification`, `ui_save`, `error`, `cancel`, `deepfocus_enter`, `deepfocus_exit`, `media_import`, `backup_success` vb.) ve kalan Grup D / `extended` olaylar `CALM` profilinde sessiz bırakılır.
- **Geriye Dönük Uyumluluk:** Bir manifest profilinde `allowedEventIds` alanı tanımlıysa oynatıcı bu listeyi esas alır; eski manifestlerde `allowedEventIds` alanı yoksa mevcut `allowedClasses` + `hoverEnabled` kuralına düşer.

## 3. Ön Yükleme (Preload) ve Yedek Eşleme (Alias) Kuralı
- Tema seçildiğinde veya `theme_switch` tetiklendiğinde (`preloadOnThemeSwitch: true`), aktif profilin izin verdiği tüm mevcut WAV dosyaları `AudioContext.decodeAudioData` (veya ön belleğe alınmış `AudioBuffer`) ile belleğe yüklenir.
- **Alias Kullanım Politikası — Öneri (Zorunlu Değildir):** `missingEventIdsByTheme[themeId]` içinde yer alan veya pakette bulunmayan bir olay için alias kullanımı **önerilir**, ancak **zorunlu değildir**. Oynatıcı isterse eksik olayı sessizce atlayabilir ya da eksiksiz etkileşim bütünlüğü için manifest içindeki opsiyonel `playbackContract.aliasMap` haritasını (veya aşağıdaki tabloyu) kullanarak yedek olayı çalabilir.
- **Tam Yedek Eşleme Tablosu (`playbackContract.aliasMap` — 15 Çekirdek + 9 Grup D / Extended):**
  - **Çekirdek Olaylar (15):** `ui_dropdown -> ui_open`, `ui_check -> ui_select`, `ui_reset -> ui_close`, `cancel -> ui_close`, `breath_start -> break_start`, `hyperfocus_alert -> notification`, `mindpark_add -> ui_save`, `return_focus -> resume`, `stuck_mode -> break_end`, `app_welcome -> theme_switch`, `deepfocus_exit -> ui_close`, `fullscreen -> ui_open`, `media_import -> ui_save`, `backup_success -> ui_save`, `library_open -> ui_open`
  - **Grup D / Extended Olaylar (9):** `last_10s_warning -> notification`, `long_break -> break_start`, `cycle_complete -> end`, `task_add -> ui_select`, `task_complete -> ui_save`, `task_delete -> ui_close`, `achievement -> end`, `level_up -> start`, `streak -> notification`

## 4. Göreli Ses Seviyesi, Çift Kazanç Koruması ve Master Tavan (`v3.1.0`)
- WAV dosyaları disk üzerinde zaten olay sınıfına göre master edilmiştir. Gömülen kazanç değeri manifest kaydında yalnızca **bilgi amaçlı** `embeddedGainDb` alanında saklanır:
  - `micro`: `embeddedGainDb: -17`
  - `interaction`: `embeddedGainDb: -11`
  - `functional`: `embeddedGainDb: -6`
  - `signature`: `embeddedGainDb: 0` (maksimum tepe -3.0 dBFS)
- **`v3.1.0` Sözleşmesi ve Sınıf Dengesi Tavanı**: Kazanç WAV'a gömülü olduğundan manifestteki `relativePlaybackGainDb` alanı her zaman `0` olarak yazılır. Kullanıcı Simülatörde sınıf kazanç dengesini değiştirdiğinde (`micro`/`interaction`/`functional` için `±3 dB`, `signature` için tavan nedeniyle yalnızca `-3 .. 0 dB`):
  - Kullanıcının istediği değer opsiyonel `requestedClassBalanceDb` alanında tutulur.
  - `-3.0 dBFS` tepe tavanı ve `embeddedGainDb ∈ [-24, 0]` sınırı içinde fiilen uygulanan kazanç ofseti `effectiveClassBalanceDb` ve geriye dönük uyumlu `classBalanceDb` alanlarına yazılır.
  - Böylece `embeddedGainDb = clamp(taban sınıf kazancı + requestedClassBalanceDb, -24, 0)` her zaman disk üzerindeki WAV'a fiilen uygulanan kazancı yansıtır (`signature` için asla pozitif `+2` olmaz). Oynatıcıda `embeddedGainDb` tekrar uygulanmaz; yalnızca kullanıcı ana ses seviyesi (`0.0 .. 1.0`) ve profil `masterVolumeMultiplier` değeri çarpım olarak uygulanır.
- **Eski `3.0.0` Manifestlerini Okuma Notu (Geriye Dönük Uyumluluk)**: `schemaVersion: "3.0.0"` paketlerinde `embeddedGainDb` alanı yoktur ve `relativePlaybackGainDb` alanı (`-17`, `-11`, `-6`, `0`) WAV dosyasına **ZATEN gömülü olan** mastering kazancını yansıtır. Flow oynatıcısı `schemaVersion === "3.0.0"` olan bir manifesti okurken `relativePlaybackGainDb` değerini kesinlikle **tekrar uygulamamalı** (`0 dB` olarak işlemeli, bilgi amaçlı `embeddedGainDb` gibi değerlendirmelidir); aksi hâlde çift zayıflatma (ör. micro seslerde `-34 dB` / `-37 dBFS` altına düşme) oluşur.

## 5. Cooldown (Hız Sınırı) ve Polifoni Politikaları
- **Cooldown**: Aynı `eventId`, `manifest` içindeki `cooldownMs` süresi dolmadan tekrar tetiklenemez (ör. `ui_slider`: 40 ms, `ui_click`: 45 ms, `start`/`end`: 250–300 ms).
- **Polifoni**:
  - `throttle`: Hızlı ardışık çağrıları cooldown penceresinde düşürür.
  - `replace_same`: Aynı olayın önceki oynatımını hızlı 15 ms fade-out ile durdurup yenisini başlatır.
  - `duck_lower`: Aktif `micro`/`interaction` seslerini kısa süre -6 dB kısarak işlevsel bildirimi netleştirir.
  - `exclusive` *(İki Aşamalı Kilit)*:
    1. **Çekirdek Kilit Penceresi (`coreLockMs`, varsayılan `400 ms`):** İmza sesi (`start`, `end`, `theme_switch`, `app_welcome`, `cycle_complete`, `achievement`, `level_up`) başladığında manifest girdisindeki opsiyonel `coreLockMs` süresi (tanımlı değilse `400 ms`) boyunca tam kilit uygulanır; tüm alt katman sesleri bastırılır ve yeni alt katman sesi başlatılmaz.
    2. **Doğal Sönüm Kuyruğu Aşaması (`> coreLockMs`):** Çekirdek kilit penceresi dolduktan sonra imza sesinin doğal decay kuyruğu devam ederken gelen daha düşük öncelikli `functional` sesler (`break_start`, `break_end`, `pause`, `resume` vb.), aktif imza kuyruğunu geçici olarak duck ederek (-6 dB) üzerinde çalabilir. Buna karşılık `micro` ve `interaction` sınıfı sesler imza kuyruğu bitene kadar engellenebilir.
- **Hover Varsayılanı**: `ui_hover` yalnızca `IMMERSIVE` modunda ve kullanıcı açıkça etkinleştirdiğinde çalışır.

## 6. Lisanslama, `personalUseOnly` Alanı ve `CREDITS.txt`
- Her `entries[]` kaydında opsiyonel `personalUseOnly` (`boolean`) alanı bulunur; ayrıca kök manifestte `licensingSummary` (`totalEntries`, `commercialSafeCount`, `personalUseOnlyCount`, `personalUseOnlyFiles`) özeti yer alır.
- **Sınıf A / B / C (Orijinal Oyun Varlıkları ve Soundtrack Kesitleri):** `personalUseOnly: true` zorunludur. Uzun Sınıf C soundtrack parçaları (>15 sn) ham hâliyle final pakete giremez; yalnızca **Parça Seçici** ile `≤ 15 sn` aralığına kırpılmış kesitler `personalUseOnly: true` etiketi ve soundtrack kaynak bilgisiyle dahil edilir.
- **Sınıf D ve `paper` CC0 / CC-BY Kayıtları:** `personalUseOnly` değeri doğrulanmış lisans metnine göre belirlenir (CC0 / CC-BY ticari uyumlu kaynaklarda `false`; NC / kişisel kullanım / doğrulanmamış lisanslarda `true`).
- **`CREDITS.txt`:** ZIP kökünde `manifest.json` ve `FLOW_AUDIO_INTEGRATION_SPEC.md` yanında bulunur; ticari kullanıma açık (CC0 / CC-BY) atıflar ile `"YALNIZCA KİŞİSEL KULLANIM (personalUseOnly: true)"` kayıtlarını ayrı bölümlerde listeler.


