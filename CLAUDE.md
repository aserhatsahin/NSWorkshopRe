# NSWorkshop

Küçük bir resim atölyesi için öğrenci, ders, ödeme ve malzeme takip sistemi.
~70-80 öğrenci, tek atölye. Roller: OWNER, STAFF, STUDENT.

Git akışı için @docs/git-workflow.md · Yayın için docs/yayin-rehberi.md

## Stack

Next.js 16 (App Router, Cache Components açık) · TypeScript strict · PostgreSQL · Prisma 7 (pg adapter) · Auth.js v5 · Tailwind 4 (kendi atölye teması, shadcn/ui yok) · Zod 4 · Vitest

## Komutlar

```bash
npm run dev              # geliştirme sunucusu
npm run build            # production build
npm run lint             # eslint
npm run test             # vitest
npx prisma dev start nsworkshop   # yerel veritabanını başlat
npm run db:seed          # yerel OWNER hesabı (+ SEED_SAMPLE_DATA=true ise örnek veri)
npx prisma migrate dev   # şema değişikliğini uygula
npx prisma studio        # veritabanını görsel incele
npx prisma generate      # client'ı yeniden üret
```

## Klasör yapısı

`src/` klasörü yoktur; her şey proje kökündedir.

```
app/
  (auth)/      # giriş, kayıt, ilk kurulum — oturumsuz
  (staff)/     # OWNER + STAFF: pano, yoklama, öğrenciler, gruplar, malzeme
  (owner)/     # yalnızca OWNER: pano (overview), finans, personel, geçmiş, ayarlar
  (student)/   # öğrenci paneli
  (account)/   # her rol: hesabım
lib/auth|permissions|db/
modules/<alan>/{service,schema,actions}.ts
components/
proxy.ts       # Next.js 16'da middleware.ts'in yeni adı
```

Her `modules/<alan>/` klasöründe üç dosya: `service.ts` (iş mantığı + Prisma),
`schema.ts` (Zod), `actions.ts` (Server Action: guard + service çağrısı).
Test edilecek hesap mantığı ayrı saf dosyalarda durur (örn.
`finance/debt.ts`, `payments/allocation.ts`, `attendance/rules.ts`).

## Değişmez kurallar

Bunlar projenin temelidir, istisnası yoktur:

1. **UI katmanı Prisma'ya doğrudan dokunmaz.** Server Component veya Client
   Component içinde `prisma.*` çağrısı yasak. Her şey service üzerinden geçer.

2. **Borç hiçbir zaman kolonda tutulmaz.** Öğrencinin borcu her zaman
   `FinancialTransaction` toplamından hesaplanır. `StudentProfile` üzerine
   `balance`, `debt` gibi bir alan eklenmez.

3. **Finans defteri append-only.** `FinancialTransaction` üzerinde UPDATE ve
   DELETE yapılmaz. Hatalı kayıt silinmez; ters işaretli yeni bir kayıt yazılır
   ve `reversedTransactionId` ile orijinaline bağlanır.

4. **Para her yerde kuruş (Int).** `4000 TL` = `400000`. Float veya Decimal
   kullanılmaz. Gösterim sırasında formatlanır, saklanırken hep integer.
   Yüzde hesaplarında aşağı yuvarlanır (`Math.floor`).

5. **Yetki kontrolü service içinde yapılır.** Her service fonksiyonu kendi
   `requirePermission()` çağrısını kendisi yapar. Middleware ve layout guard'ları
   sadece ek katmandır, tek başlarına güvenlik sayılmaz.

6. **Rol JWT'den değil DB'den okunur.** `requirePermission()` kullanıcıyı
   DB'den çekip `isActive` ve güncel `role` alanını doğrular. JWT sadece
   "bu kim" bilgisini taşır.

7. **Çok kayıtlı işlemler tek transaction içinde.** Ödeme, dönem oluşturma,
   malzeme satışı — hepsi `prisma.$transaction()` içinde, audit log dahil.

8. **Finans yazımlarında satır kilidi.** Aynı öğrenci üzerinde eşzamanlı
   yazımı önlemek için transaction başında `SELECT ... FOR UPDATE`.

9. **Geçmiş fiyatlar değişmez.** `StudentPeriod.price` ve
   `MaterialSale.unitPrice` snapshot'tır. Düzeltme gerekirse fark kadar
   `ADJUSTMENT` transaction'ı yazılır, alan sessizce güncellenmez.

10. **Dönem yenileme her zaman manuel.** Otomatik dönem açma yoktur, çünkü
    otomatik dönem = onaysız borç üretmek demektir.

## Yetki matrisi

`lib/permissions/definitions.ts` tek kaynaktır. Özet:

| Yetki | OWNER | STAFF |
|---|:---:|:---:|
| Öğrenci CRUD, onay, durum değiştirme | ✅ | ✅ |
| Dönem oluşturma, fiyat belirleme | ✅ | ✅ |
| Yoklama, ödeme, malzeme satışı | ✅ | ✅ |
| Tek öğrencinin finans geçmişi | ✅ | ✅ |
| **Toplam gelir / toplam alacak / raporlar** | ✅ | ❌ |
| **Borçlular listesi (toplu)** | ✅ | ❌ |
| Personel yönetimi, ADJUSTMENT girme | ✅ | ❌ |
| İndirim, dönem iptali, ödeme iptali, malzeme iadesi | ✅ | ❌ |
| İşlem geçmişi (audit), ayarlar | ✅ | ❌ |
| Grup ve ürün kataloğu yönetimi, öğrenciye şifre verme | ✅ | ✅ |

STAFF'ın genel finansa erişememesi bu projenin en kritik güvenlik
gereksinimidir. Global finans fonksiyonları `modules/finance/global.service.ts`
içinde tutulur ve STAFF'ın eriştiği hiçbir sayfadan import edilmez
(`global.service.test.ts` bunu dosya taramasıyla doğrular).

Öğrencinin kendi verisi `modules/student-panel/service.ts` üzerinden okunur;
kimlik parametreyle alınmaz, oturumdan gelir.

## Dashboard listeleri

Pano iki sayfadır ama aynı bileşenleri kullanır: personel `/dashboard`
(`app/(staff)`), atölye sahibi `/overview` (`app/(owner)`). Atölye sahibinin
panosu genel finans özetini içerdiği için `(staff)` altında duramaz; `/dashboard`
atölye sahibini `/overview`'a yönlendirir. En üstte karşılama ve bugünün
dersleri, altında "Yapılacaklar" (`modules/dashboard/tasks.ts`): bugünün
yoklaması, geçmişte işaretsiz kalmış yoklamalar ve aşağıdaki listelerin özeti.
Boş liste çizilmez.

OWNER ve STAFF'ta ortak:
- dönemi yakında bitecekler (aktif dönem, 3+ ders işlenmiş)
- dönemi bitmiş ama hâlâ aktif olanlar
- aktif olup aktif dönemi bulunmayanlar

Sadece OWNER'da:
- **borçlular listesi** — eşik tutarın üstünde borcu olan aktif öğrenciler,
  borca göre azalan sıralı. Her satırda borç tutarı ve son ödeme tarihi
  görünür ("iki aydır ödeme yok" bilgisi tek başına borç rakamından daha
  çok şey anlatır). Eşik `Settings` üzerinden değiştirilebilir.

## Finans modeli

```
FinancialTransaction = tek gerçek kaynağı

Borcu ARTIRANLAR (+):  PERIOD_FEE, MATERIAL_SALE, MANUAL_CHARGE, PAYMENT_REVERSAL
Borcu AZALTANLAR (-):  PAYMENT, DISCOUNT, MATERIAL_RETURN
Her iki yönde (±):     ADJUSTMENT

kategori: COURSE | MATERIAL | OTHER
```

Bir ödeme birden fazla transaction üretir (kurs/malzeme dağılımı).
Ayrı bir allocation tablosu **yoktur**, dağılım ledger'ın içindedir.

Değişmez: `SUM(bir ödemenin transaction'ları) === -payment.amount`

Ödeme borçtan fazla olamaz — validasyon ve yazım aynı transaction içinde.

## Dönem kuralları

- 1 dönem = 4 ardışık haftalık ders. Takvim ayı kullanılmaz.
- 4 dersin hiçbiri `UNMARKED` değilse dönem `COMPLETED` olur.
- Bir yoklama tekrar `UNMARKED` yapılırsa: sonraki dönem yoksa dönem `ACTIVE`'e
  döner; sonraki dönem varsa engellenir (sadece OWNER düzeltebilir).
- Dönem bitmesi öğrenciyi otomatik pasif yapmaz. Öğrenci durumu ve dönem
  durumu birbirinden bağımsızdır.
- Telafi dersi yoktur. Gelmeyen öğrencinin ders hakkı yanar.
- **Borç yeni dönem açmayı engellemez.** Borcu olan öğrenciye yeni dönem
  açılabilir, ücreti borcuna eklenir ve borç birikir. Ancak onay ekranında
  birikmiş borç uyarı olarak gösterilir — engelleme değil, görünürlük.
- Ödeme dönem bazında takip edilmez. Ödeme sadece kurs/malzeme kategorisine
  yazılır; "hangi dönemin ücreti kapandı" diye bir kayıt tutulmaz.
- Bir öğrencinin aynı anda tek aktif dönemi olur; dönem yalnızca aktif
  öğrenciye açılır.
- Dönem iptalinde yalnızca işlenmemiş (`UNMARKED`) derslerin ücreti borçtan
  düşülür; kuruş bölünmezse aşağı yuvarlanır.

## Kod tarzı

- TypeScript strict, `any` kullanılmaz.
- Server Action'lar Zod ile doğrulanır; client tarafı validasyon güvenlik
  sayılmaz, server'da her zaman tekrar kontrol edilir.
- Değişken ve fonksiyon isimleri İngilizce, kullanıcıya görünen metinler
  Türkçe.
- Yorum satırları sadece "neden" için yazılır, "ne yaptığını" anlatmak için
  değil.

## Next.js 16 / Cache Components notları

Bu sürüm alışılmış Next.js'ten farklı davranır; kod yazmadan önce
`node_modules/next/dist/docs/` altındaki ilgili rehbere bak (bkz. AGENTS.md).

- Oturum, `params`, `searchParams` okuyan her şey `<Suspense>` içinde olmalı.
- `usePathname` kullanan client bileşenleri de `<Suspense>` içinde olmalı.
- Server Component'te `new Date()` çağırmadan önce `await connection()`.
- `requirePermission()` ayrı bağlantıdan sorgu atar; `prisma.$transaction`
  içinde çağrılmaz, transaction açılmadan önce çağrılır.
- State'e bağlı (`value=`) alan içeren formlar `onSubmit` ile elle gönderilir;
  React form action sonrası formu sıfırlar.
- Branch değiştirdikten sonra `npm run dev` yeniden başlatılmalı; aksi halde
  eski stil dosyası önbellekten gelir.

## Test

Her şey test edilmez, ama şunlar zorunlu (Vitest):

1. Borç hesaplama — farklı transaction kombinasyonları
2. Ödeme dağıtım algoritması — kısmi ödeme, manuel dağılım, borç aşımı hatası
3. Reversal — ters kayıt sonrası bakiyenin doğru dönmesi
4. Permission guard'ları — STAFF'ın `finance.viewGlobal` çağrısının throw etmesi

Servis fonksiyonları veritabanına karşı otomatik test edilmiyor; hesap
mantığı saf fonksiyonlarda, yetki ve kimlik kuralları mock'lu testlerde.

## Geliştirme sırası

```
1. Schema    2. Auth    3. Permissions    4. Öğrenci yönetimi
5. Gruplar   6. Dönemler    7. Yoklama    8. Finans defteri
9. Ödemeler  10. Malzeme    11-13. Paneller    14. Audit    15. Deploy
```

1–15 tamamlandı ve uygulama canlıda. Güncel durum ve bekleyen işler için
aşağıdaki "Güncel durum" bölümüne bak.

3. adım (permissions) atlanmaz — sonraki her şey onun üstüne kurulur.
Audit log 6-10 arası adımlarla paralel yazılır, sona bırakılmaz.

## Güncel durum

Son güncelleme: 2026-10-20. Bu bölüm yeni bir oturumun kaldığı yerden devam
edebilmesi içindir; iş bittikçe güncellenir.

### Canlı ortam

- Uygulama Vercel'de, veritabanı Neon'da (Frankfurt). Depo:
  `aserhatsahin/NSWorkshopRe`. `main`'e birleşen her PR kendiliğinden yayına
  çıkar ve migration'ları uygular (`npm run vercel-build`).
- Ortam değişkenleri yalnızca Vercel'in Production ortamında tanımlı;
  Preview yayınları veritabanına bağlanmaz.
- İlk kurulum `/setup` ile yapıldı; atölye sahibi, bir personel ve deneme
  amaçlı öğrenci hesapları var. Canlıda henüz gerçek öğrenci verisi yok.
- Alan adı `nsatolye.com` (Natro) 2026-10-20'de Vercel'e bağlandı. Ana adres
  `www.nsatolye.com`; `nsatolye.com` oraya 308 ile yönlenir. DNS Natro'da
  (Profesyonel DNS Servisi): `A @ 216.198.79.1` ve
  `CNAME www 94aa8365991e6015.vercel-dns-017.com`. Aynı listedeki MX, SRV,
  TXT ve `autodiscover` kayıtları Natro e-postası içindir, silinmez.
  `ns-workshop-re.vercel.app` adresi de çalışmaya devam eder.

### Çalışma düzeni

- Her iş kendi branch'inde yapılır; Claude push eder ve PR açar, birleştirmeyi
  kullanıcı yapar (Claude `gh pr merge` ve `main`'e push yapmaz).
- Kullanıcı teknik değildir: açıklamalar sade Türkçe, kararlar seçenekli sorulur.
- Yeni bir servis yazıldığında yalnızca mock'lu testle yetinilmez; yerel
  veritabanına karşı da çalıştırılır. (`/setup` canlıda tam bu yüzden kırıldı:
  `$queryRaw` ile `void` dönen sorgu mock'ta fark edilmedi.)
- `prisma migrate dev` etkileşimsiz ortamda çalışmıyor. Migration şöyle üretilir:
  `prisma migrate diff --from-migrations prisma/migrations --to-schema
  prisma/schema.prisma --script` çıktısı yeni bir migration klasörüne yazılır,
  sonra `prisma migrate deploy`.

### 15. adımdan sonra eklenenler

- Kullanıcı adıyla kayıt ve giriş (`User.username`; e-postasız öğrenciler için).
- Öğrenci profil fotoğrafı: veritabanında (`StudentPhoto`), tarayıcıda 320 px
  JPEG'e küçültülür, `/api/students/[id]/photo` üzerinden yetkiyle sunulur.
- Kullanılmamış grup, ürün, öğrenci ve personel kaydı silinebilir; kullanılmış
  olan pasife alınır ya da arşivlenir. Aynı gün ve saatte ikinci aktif grup açılamaz.
- Varsayılan öğrenci şifresi (`Settings.defaultStudentPassword`) ve
  `User.mustChangePassword` hatırlatması.
- Giriş ve kayıt için veritabanı tabanlı deneme sınırı (`AuthAttempt`).
- Yeni pano: karşılama, bugünün dersleri ve "Yapılacaklar" hatırlatmaları;
  atölye sahibine ayrıca para özeti ve en borçlu 5 öğrenci (`/overview`).
- Öğrenciye veli adı (`StudentProfile.guardianName`).
- Eski sistemden tek seferlik aktarım: `scripts/import-legacy.ts`
  (`STUDENT_IMPORTED` audit kaydı; `--sifirla` deneme verisini silen tek yer).

### Kullanıcının kararını bekleyenler

- **Canlıdaki deneme verileri:** gerçek veri girilmeden veritabanını sıfırlamak
  mı, yoksa dönemi/ödemesi olan kayıtlar için atölye sahibine özel "tamamen
  sil" eklemek mi. İkincisi "finans kaydı silinmez" kuralının istisnası olur.
- **Arşivlenen öğrencinin girişi:** şu an arşivlenen öğrenci panele girebiliyor.
- **Kişisel bilgileri silme (KVKK):** borcu sıfır öğrencinin adını, iletişim
  bilgilerini ve fotoğrafını silip finans kayıtlarını isimsiz bırakan seçenek.
- **İlk girişte şifre değiştirmeyi zorunlu yapmak** (şu an yalnızca hatırlatma).
- Daha önce sorulup yanıtlanmamış varsayımlar: durum geçiş kuralları, tek aktif
  dönem, peşin ödeme alınamaması, indirim ve iptallerin yalnızca atölye
  sahibinde olması. PR açıklamalarında "benim kararım" diye işaretli.

### Sıradaki işler

- Eski programdaki verilerin aktarımı: betik hazır (`npm run import:legacy`,
  bkz. docs/eski-veri-aktarimi.md). Eski program atölye bilgisayarında PHP +
  MySQL (WAMP) ve geçişe kadar kullanılmaya devam ediyor; geçişten sonra da
  silinmez, yedek olarak kalır. Borçlar aktarılmadan önce atölye sahibi Excel
  kontrol listesini (2026-12-04 tarihli) dolduruyor; geçiş günü son veri
  atölye bilgisayarından alınıp aktarım oradan yapılacak. Canlıya henüz aktarılmadı.
- Fotoğrafın yoklama ekranına bağlanması (pano ve borçlular listesi bağlandı).
- Pano hatırlatmalarına eklenebilecekler: grubu olmayan aktif öğrenciler,
  şifresini hâlâ değiştirmemiş öğrenciler.
- Telefonda atölye sahibinin alt menüsü 9 öğe; az kullanılanlar tek başlıkta toplanabilir.
- "Şifremi unuttum" akışı yok; sistem e-posta göndermiyor.

