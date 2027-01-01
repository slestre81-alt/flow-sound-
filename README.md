# Flow Sound Curator • Altı oyun

Node.js 22.12+ ve npm kurulu bir bilgisayarda bu klasörde terminal açın. İlk kurulum internet gerektirir.

```sh
npm ci
npm start
```

Tarayıcıda http://127.0.0.1:3000 adresini açın. Kendi ses dosyalarınızı işlemek için ffmpeg ve ffprobe komutlarının sistem yolunda olması gerekir. Çalışmalar data klasöründe tutulur. Yedek almadan silmeyin.

## İlk paket

1. The Witcher 3, RDR2, Cyberpunk 2077, GTA 6, Elden Ring ve Death Stranding 2 arasından oyun seçin.
2. Ses paketi bölümünde Tam seçin. İnternet taraması açıksa Ara ve paketi tamamla düğmesi kayıtlı kaynakları kontrol eder. Kaynak erişimi ve kullanılabilir kayıt sayısı oyuna göre değişir. Katalogda bir ad bulunması, ses dosyası bulunduğu anlamına gelmez.
3. İnternet taramasını kapatırsanız Eksikleri üret düğmesi yerel adaylarla çalışır. Mevcut seçimler korunur. Boş kalan alanlara oyun seslerini kopyalamadan sentezlenmiş efektler yerleştirilir. Orijinal kayıtlarınızı önce yükleyin. Müzik referansları yalnızca katalog bilgisidir. Kendi müzik dosyanızdan kesit seçebilirsiniz.
4. Simülatörde sesleri dinleyin. Tam pakette 44 olay ve varyantlarla toplam 48 WAV vardır. Tema ZIP’ini indir düğmesini kullanın. Pomodoro’ya her oyunun ZIP dosyasını ayrı ayrı aktarın. Harici kayıtları dağıtmadan önce kullanım haklarını kontrol edin.

## Araçlar

- `npx tsx packs.ts` altı sentez paketini geçici çalışma alanında üretir ve packs klasöründeki aynı adlı ZIP dosyalarının üzerine yazar.
- `npm run lint` tür denetimini, `npm run build` arayüz derlemesini, `npm test` testleri çalıştırır.
- Önceki sürümden gelen raporlar tarihsel belgelerdir. Güncel kullanım için bu dosyayı esas alın.
