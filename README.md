<p align="center">
  <img src="design/feature_graphic/pulangaman_feature_graphic_1024x500_en.png" alt="PulangAman: getting home safe, every day" width="100%">
</p>

# PulangAman

**School is out. Is your child on the way home?**

PulangAman answers that without a string of "where are you?" messages. Parents see their child on a live map, get an alert when they arrive, and hear right away if they press the panic button.

*Pulang aman* means "get home safely" in Indonesian. The app is made for families in Indonesia and works in Indonesian and English.

[Bahasa Indonesia](#bahasa-indonesia) · [How it works](#how-it-works) · [Privacy](#privacy) · [For developers](#for-developers) · [Security](#security)

<p align="center">
  <img src="design/phone_asset/01_live_map_en.png" alt="Live map showing where the child is" width="24%">
  <img src="design/phone_asset/02_daily_summary_en.png" alt="Parent home screen with the child's location and day" width="24%">
  <img src="design/phone_asset/03_panic_alert_en.png" alt="Panic alert on the parent's phone" width="24%">
  <img src="design/phone_asset/08_child_home_en.png" alt="Child home screen with a large panic button" width="24%">
</p>

## What it does

| When you want to know... | PulangAman gives you |
|---|---|
| Where is my child now? | A live map |
| Did they get to school, or home? | Alerts when they enter or leave the zones you set |
| Are they late? | **Safe Home Time**: a check that they are home by a set time, which can follow Maghrib |
| How is the trip going? | **Safe Route**: trips between saved places that you can follow |
| What if something is wrong? | A panic button, and a meeting point the whole family knows |
| How long are they on their phone? | Daily screen time, and blocking for the apps you choose |

There are also daily reminders, reward points, reports of hazards near the route, and school arrival records for parents.

## How it works

1. **A parent** signs in with a phone number and adds their child.
2. **The child** opens the app on their own phone and joins with a code.
3. **The parent** marks home and school on the map, and can invite guardians they trust, such as a grandparent.

If the child holds the panic button for three seconds, the parent is alerted. If the alert is still open after a minute, up to three approved guardians are alerted too.

## Privacy

This app handles children's locations, so the rules are simple:

- **No strangers.** Location and recent history are for parents and the guardians they approve.
- **The child knows.** The app explains on the child's phone what is shared, why, and with whom.
- **The map trail is short.** Location history is deleted after 7 days. Arrival records are kept longer, and the position sent with a panic alert is kept with that alert.
- **Schools need a yes.** Only after the parent approves can a school see a child's name, phone number, grade, when they were last active, and whether they are at home, at school or on the way. It does not get a map position.
- **You can leave.** Parents and guardians can delete their account in the app or [on the web](https://www.tursinalabs.com/pulangaman/account-deletion). Deleting a parent's account also deletes the children they manage.

Read the full [privacy policy](https://www.tursinalabs.com/pulangaman/privacy).

## Good to know

- The Android app is being prepared for its first release on Google Play. It is not in the store yet.
- Alerts need internet and a charged phone. PulangAman does not replace emergency services.

## Bahasa Indonesia

**Sekolah sudah selesai. Apakah anak sudah di jalan pulang?**

PulangAman membantu orang tua tahu anaknya pulang dengan aman, tanpa harus terus bertanya "sudah sampai mana?".

- **Peta langsung:** lihat lokasi anak saat ini.
- **Zona Aman:** dapat kabar saat anak tiba di atau meninggalkan rumah dan sekolah.
- **Jam Pulang Aman:** cek apakah anak sudah di rumah pada jam yang ditentukan, bisa mengikuti waktu Maghrib.
- **Tombol panik:** anak menahan tombol tiga detik, orang tua langsung diberi tahu. Jika peringatan masih aktif setelah satu menit, paling banyak tiga wali yang disetujui ikut diberi tahu.
- **Rute Aman dan Titik Kumpul Darurat:** pantau perjalanan dan sepakati tempat bertemu saat darurat.
- **Waktu layar:** lihat pemakaian ponsel dan blokir aplikasi tertentu.

Lokasi anak hanya bisa dilihat orang tua dan wali yang disetujui. Riwayat lokasi dihapus setelah 7 hari. Catatan kedatangan disimpan lebih lama, dan posisi yang terkirim bersama peringatan panik tetap tersimpan dengan peringatan itu.

Jika orang tua menyetujui, sekolah dapat melihat nama, nomor HP, kelas, kapan anak terakhir aktif, dan apakah anak di rumah, di sekolah, atau di jalan. Sekolah tidak mendapat posisi anak di peta.

Orang tua dan wali bisa menghapus akun di aplikasi atau [di web](https://www.tursinalabs.com/pulangaman/account-deletion). Menghapus akun orang tua juga menghapus akun anak yang dikelolanya. Selengkapnya ada di [kebijakan privasi](https://www.tursinalabs.com/pulangaman/privacy).

Aplikasi Android sedang disiapkan untuk rilis pertama di Google Play. PulangAman tidak menggantikan layanan darurat.

---

## For developers

| Folder | What is inside |
|---|---|
| [`apps/mobile`](apps/mobile) | The app: Flutter, with Kotlin for Android location and screen time |
| [`services/api`](services/api) | The server: Node.js, Express and WebSocket, with PostgreSQL/PostGIS and Redis |
| [`design`](design) | Icons and store images |

### Run the server

You need Node.js 20 or newer and Docker.

```bash
docker compose up -d
cd services/api
cp .env.example .env
npm install
npm run migrate
npm run dev
```

Open <http://localhost:3000/health> to check that it is running. More in the [API README](services/api/README.md).

### Run the app

You need Flutter 3.35 or newer, an Android emulator, and your own Firebase `google-services.json` in `apps/mobile/android/app`.

```bash
cd apps/mobile
flutter pub get
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:3000 --dart-define=WS_BASE_URL=ws://10.0.2.2:3000 --dart-define=USE_DEV_AUTH=true
```

This signs in against your local server without SMS. Maps need a Google Maps key; see the [app README](apps/mobile/README.md).

### Test

```bash
cd services/api && npm run typecheck && npm run lint && npm test
cd apps/mobile && flutter analyze && flutter test
```

Run each line from the top folder. The server tests need the database from the steps above.

## Security

Found a security problem? Please don't open a public issue. Report it privately, as described in [SECURITY.md](SECURITY.md).
