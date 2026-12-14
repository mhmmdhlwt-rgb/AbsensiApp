# Panduan Aktivasi Server Google Sheets — Pesantrenku v31

Seluruh penyimpanan data (database) dan unggahan foto pada aplikasi **Pesantrenku** kini telah dipindahkan sepenuhnya dari Firebase ke **Google Sheets + Google Drive** melalui Google Apps Script.

## 1. Spreadsheet Database
Spreadsheet database sudah dibuat otomatis di Google Drive Anda dengan judul:
- **Pesantrenku Database (Google Sheets Server)**
- ID Spreadsheet: `1VRj_80pPxTmMA-YYmzx8hG_QAMEJ883WZ7BRaJMbPDQ`

## 2. Pasang Backend Google Apps Script (`apps-script/Code.gs`)
1. Buka spreadsheet **Pesantrenku Database (Google Sheets Server)** di Google Sheets.
2. Klik menu **Ekstensi → Apps Script**.
3. Hapus seluruh isi default di `Code.gs`, lalu salin & tempel seluruh isi file `apps-script/Code.gs` dari paket aplikasi ini.
4. Klik tombol **Simpan** (ikon disket / `Ctrl+S`).
5. Klik **Terapkan (Deploy) → Deployment Baru**:
   - Pilih jenis: **Aplikasi Web (Web App)**
   - Jalankan sebagai: **Saya (Me)**
   - Yang memiliki akses: **Siapa saja (Anyone)**
6. Klik **Terapkan**, izinkan akses Google Sheets & Google Drive, lalu **salin URL Aplikasi Web** (`https://script.google.com/macros/s/.../exec`).

## 3. Aktifkan Auto-Lock & Auto-Alpha Otomatis di Server (Opsional tapi Sangat Disarankan)
Agar kegiatan yang waktunya habis tetap otomatis terkunci dan santri yang tidak hadir otomatis ditandai **Alpha** *meskipun semua HP/browser pengurus sedang tertutup*:
1. Di editor Apps Script, pilih fungsi **`setupAutoLockTrigger`** pada dropdown di toolbar atas.
2. Klik **Jalankan (Run)** sekali saja.
3. Server Google Sheets akan otomatis memeriksa jadwal kegiatan setiap 5 menit dan mengunci sesi serta mencatat Alpha + Pelanggaran secara otomatis.

## 4. Hubungkan Aplikasi Pesantrenku ke URL Web App
1. Buka aplikasi `index.html` (disarankan buka dengan `?v=v31-sheets` untuk membersihkan cache lama).
2. Masuk ke menu **Pengaturan → Cek Server / Server Google Sheets**.
3. Tempel **URL Web App** yang sudah disalin, klik **Simpan & Tes Koneksi**.
4. Status koneksi akan berubah menjadi **Terhubung ke Google Sheets Server**, dan seluruh data lokal akan otomatis tersinkronisasi ke Google Sheets.

## Ringkasan Perbaikan Bug (v31)
1. **Auto-Lock Kegiatan Habis Waktu**: Memperbaiki throttle `localStorage` 60 detik yang memblokir pengecekan, mengganti perbandingan jam string ke menit numerik (`nowMin >= endMin`), mendukung jadwal lintas tengah malam, menyapu sesi tanggal sebelumnya yang belum terkunci, serta menambahkan pengecekan otomatis tiap 20 detik + saat aplikasi kembali dibuka (`visibilitychange`/`focus`).
2. **Auto-Alpha Santri Tidak Hadir**: Menghapus `return`/`continue` dini yang sebelumnya mencegah penulisan status `alpha` ke database dan `pelanggaran`, memperbaiki `getEffectiveAttendanceStatus` untuk baris belum absen pada sesi terkunci, memperbaiki `ReferenceError` pada variabel `pelByAbs`/`pelCount`, serta memastikan seluruh santri target yang belum punya record `absensi` tetap diproses (menghormati status aktif Uzur/Sakit/Izin).
3. **Migrasi Penuh ke Google Sheets**: Menghapus seluruh ketergantungan Firebase (Firestore, Auth, Storage, Messaging) dan Vercel `/api/send-notif`, menggantinya dengan adapter `SheetsDB` + `services/sheetsService.js` + `apps-script/Code.gs`.
