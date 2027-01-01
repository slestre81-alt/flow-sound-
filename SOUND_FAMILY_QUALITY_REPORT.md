> Önceki sürüme ait arşiv belgesidir. Güncel kullanım için README.md dosyasına bakın.

# Sound Family Quality Report — Cyberpunk Pilot & 35-Event Architecture

## 1. Kapsam ve Tamlık Durumu
Flow AI Sound Curator V3, 3 kademeli kürasyon kapsamı tanımlar (`src/shared/taxonomy.ts`):
- **ESSENTIAL**: 5 olay (`start` ×3, `end` ×3, `pause`, `resume`, `break_start`, `break_end`) = **10 WAV/tema**
- **PREMIUM (Pilot)**: 19 olay = **23 WAV/tema** (`ESSENTIAL` + `ui_click`, `ui_select`, `ui_open`, `ui_close`, `ui_tab`, `ui_toggle_on`, `ui_toggle_off`, `ui_slider`, `ui_save`, `theme_switch`, `deepfocus_enter`, `error`, `notification`)
- **COMPLETE**: 35 olay = **39 WAV/tema** (7 tema × 39 = **273 WAV toplam**)

## 2. Mevcut Cyberpunk 2077 Pilot Envanteri (6/6 Pass-2 Onaylı WAV Korundu)
Aşağıdaki 6 dosya sıfır veri kaybı kuralı gereği V2 çalışma alanından birebir korunmuştur:

| Final ID | Olay | Dosya Adı | Kaynak (Sınıf) | Lisans | Süre | Peak / RMS (dBFS) | Neon Puanı | Pass-2 Kararı |
|---|---|---|---|---|---|---|---|---|
| `CP_F01` | `start` (v1) | `cyberpunk_start_01.wav` | Freesound (`D`) | Attribution | 0.88s | -3.00 / -21.58 | 88 | `approve` |
| `CP_F02` | `start` (v2) | `cyberpunk_start_02.wav` | Freesound (`D`) | Attribution | 0.86s | -3.00 / -20.08 | 82 | `approve` |
| `CP_F03` | `start` (v3) | `cyberpunk_start_03.wav` | Freesound (`D`) | Attribution NonCommercial | 0.338s | -3.00 / -24.45 | 75 | `approve` |
| `CP_F04` | `end` (v1) | `cyberpunk_end_01.wav` | Freesound (`D`) | Attribution | 1.928s | -3.00 / -17.85 | 91 | `approve` |
| `CP_F05` | `end` (v2) | `cyberpunk_end_02.wav` | Freesound (`D`) | Creative Commons 0 | 1.868s | -3.00 / -16.70 | 89 | `approve` |
| `CP_F06` | `end` (v3) | `cyberpunk_end_03.wav` | Freesound (`D`) | Creative Commons 0 | 1.839s | -3.43 / -15.95 | 83 | `approve` |

> **Önemli Lisans Notu**: `CP_F03` (`cyberpunk_start_03.wav`) **Attribution NonCommercial** lisansına sahiptir; `licenseVerified: true` olsa da ticari dağıtım öncesinde değiştirilmesi önerilir.

## 3. Eksik (`MISSING`) Pilot Olayları (Dürüst Raporlama)
Cyberpunk 2077 **PREMIUM (23 dosya)** kapsamındaki kalan **17 slot / 17 olay** (`pause`, `resume`, `break_start`, `break_end`, `ui_click`, `ui_select`, `ui_open`, `ui_close`, `ui_tab`, `ui_toggle_on`, `ui_toggle_off`, `ui_slider`, `ui_save`, `theme_switch`, `deepfocus_enter`, `error`, `notification`) henüz kürate edilip master yapılmadığı için manifest ve arayüzde **açıkça `MISSING`** olarak raporlanır; asla jenerik/sahte seslerle doldurulmaz.

## 4. 4 Kademeli Göreli Ses Yüksekliği Hiyerarşisi (`src/server/audioDsp.ts`)
Mikro UI seslerinin Focus Start/End kadar yüksek çalmasını önlemek için her olay sınıfına zorunlu tavan ve hedef uygulanır:

| Önem Sınıfı | Olay Örnekleri | Göreli Kazanç | Maks. Tepe Tavanı | Hedef Algısal LUFS | Cooldown | Polifoni Politikası |
|---|---|---|---|---|---|---|
| Seviye 1 (`micro`) | `ui_click`, `ui_hover`, `ui_tab`, `ui_slider` | **-17 dB** | -20.0 dBFS | -32 LUFS | 40–70 ms | `throttle` |
| Seviye 2 (`interaction`) | `ui_select`, `ui_open`, `ui_close`, `ui_toggle_on/off` | **-11 dB** | -14.0 dBFS | -26 LUFS | 55–140 ms | `replace_same` |
| Seviye 3 (`functional`) | `pause`, `resume`, `break_start`, `break_end`, `error`, `notification` | **-6 dB** | -9.0 dBFS | -21 LUFS | 120–400 ms | `duck_lower` |
| Seviye 4 (`signature`) | `start`, `end`, `theme_switch`, `app_welcome` | **0 dB** | -3.0 dBFS | -16.5 LUFS | 250–500 ms | `exclusive` |

## 5. Etkileşim Stres Testi (`interaction_stress_reel.mp3`)
`buildInteractionStressReel`, üretilen final WAV'ların gerçek göreli seviyelerini (`preserveGain: true`) koruyarak ardışık kullanım sekansı (10× seçim/tık, 5× sekme, 2× aç/kapat, 5× slider adımı, panel aç/kapa, kaydet, tema değişimi, start, end) üretir ve harici Neon kulak yorgunluğu kontrolüne sunar.
