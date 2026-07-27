<?php

use App\Http\Controllers\Api\Admin\KantahManajemenController;
use App\Http\Controllers\Api\Admin\UserManajemenController;
use App\Http\Controllers\Api\AnalitikController;
use App\Http\Controllers\Api\AnomaliController;
use App\Http\Controllers\Api\AuthController;
use App\Http\Controllers\Api\BerandaController;
use App\Http\Controllers\Api\ImporShpController;
use App\Http\Controllers\Api\LaporanController;
use App\Http\Controllers\Api\MonitoringController;
use App\Http\Controllers\Api\PemeriksaanController;
use App\Http\Controllers\Api\PerbaikanController;
use App\Http\Controllers\Api\PengaturanController;
use App\Http\Controllers\Api\PetaController;
use App\Http\Controllers\Api\PublikController;
use App\Http\Controllers\Api\WilayahAdministratifController;
use App\Http\Controllers\Api\ValidatorController;
use App\Http\Controllers\Api\WilayahController;
use Illuminate\Support\Facades\Route;

/*
|--------------------------------------------------------------------------
| API Routes - GeoDashboard Anomali Bidang Tanah (ATR/BPN)
|--------------------------------------------------------------------------
| Semua route mengembalikan JSON dan dikonsumsi oleh frontend React.
*/

// Autentikasi — token Bearer (Sanctum), bukan cookie/session.
Route::post('/login', [AuthController::class, 'login']);
Route::middleware('auth:sanctum')->group(function () {
    Route::post('/logout', [AuthController::class, 'logout']);
    Route::get('/me', [AuthController::class, 'me']);
});

Route::get('/wilayah', [WilayahController::class, 'index']);

// 0b. Referensi wilayah administratif nasional (Provinsi -> Kab/Kota -> Kecamatan -> Desa)
Route::get('/wilayah-nasional/provinsi', [WilayahAdministratifController::class, 'provinsi']);
Route::get('/wilayah-nasional/provinsi/{provinsi}/kabupaten-kota', [WilayahAdministratifController::class, 'kabupatenKota']);
Route::get('/wilayah-nasional/kabupaten-kota/{kabupatenKota}/kecamatan', [WilayahAdministratifController::class, 'kecamatan']);
Route::get('/wilayah-nasional/kecamatan/{kecamatan}/desa', [WilayahAdministratifController::class, 'desa']);

// 0. Halaman Publik / Landing Page (peta sebaran kantor BPN se-Indonesia)
Route::get('/publik/provinsi', [PublikController::class, 'provinsi']);
Route::get('/publik/kantor', [PublikController::class, 'kantor']);
Route::get('/publik/kantor/{id}', [PublikController::class, 'kantorShow']);
Route::get('/publik/ringkasan', [PublikController::class, 'ringkasan']);

// 1. Beranda (Dashboard Eksekutif) — WAJIB login: ringkasannya dihitung dari
// data ASLI (shp_features/shp_datasets) dan ikut isolasi per kantah, sama
// seperti /peta/* (lihat BerandaController).
Route::middleware('auth:sanctum')->group(function () {
    Route::get('/beranda', [BerandaController::class, 'index']);
});

/*
|--------------------------------------------------------------------------
| Rute admin yang WAJIB login (auth:sanctum) — di sinilah isolasi data per
| kantah diterapkan: user role "kantah" hanya melihat/mengelola project
| (shp_datasets) milik kantah_id miliknya sendiri; role "admin" melihat semua
| (lihat scoping di ImporShpController & PetaController).
|--------------------------------------------------------------------------
*/
Route::middleware('auth:sanctum')->group(function () {
    // 2. Peta (WebGIS) — rendering massal bidang tanah dilakukan GeoServer (WMS),
    // endpoint di bawah ini hanya melayani atribut/tabel, extent, & fallback fitur satuan.
    Route::get('/peta/bidang', [PetaController::class, 'bidang']);
    Route::get('/peta/bidang-extent', [PetaController::class, 'extent']);
    Route::get('/peta/bidang-satuan', [PetaController::class, 'fiturSatuan']);
    Route::get('/peta/ringkasan-project', [PetaController::class, 'ringkasanProject']);
    Route::get('/peta/layers', [PetaController::class, 'layers']);
    Route::get('/peta/bidang/{nib}', [PetaController::class, 'show']);

    // 2b. Impor SHP (kategori/dataset = "project", mis. cimahi_a, padasuka_a)
    Route::get('/impor/dataset', [ImporShpController::class, 'index']);
    Route::post('/impor/dataset/upload', [ImporShpController::class, 'store']);
    Route::get('/impor/dataset/{kode}', [ImporShpController::class, 'show']);
    Route::delete('/impor/dataset/{kode}', [ImporShpController::class, 'destroy']);
    Route::get('/impor/upload/{upload}/download', [ImporShpController::class, 'download']);
    Route::post('/impor/bersihkan-temp', [ImporShpController::class, 'bersihkanTemp']);

    // 2c. Validator — cocokkan & validasi anomali bidang antar dua project (checker vs validator)
    // Hanya boleh diakses user dengan type=validator atau role=admin (lihat
    // EnsureUserType::handle — admin selalu diloloskan otomatis).
    Route::middleware('user.type:validator')->group(function () {
        Route::get('/validator/dataset', [ValidatorController::class, 'index']);
        Route::get('/validator/bandingkan', [ValidatorController::class, 'bandingkan']);
    });
});

// 3. Anomali (Explorer)
Route::get('/anomali', [AnomaliController::class, 'index']);
Route::get('/anomali/stats', [AnomaliController::class, 'stats']);
Route::get('/anomali/{nib}', [AnomaliController::class, 'show']);

// 4. Pemeriksaan (Validasi)
Route::get('/pemeriksaan', [PemeriksaanController::class, 'queue']);
Route::get('/pemeriksaan/{nib}', [PemeriksaanController::class, 'show']);
Route::post('/pemeriksaan/{nib}', [PemeriksaanController::class, 'store']);

// 5. Perbaikan (Editor Geometri)
Route::get('/perbaikan/{nib}', [PerbaikanController::class, 'show']);
Route::post('/perbaikan/{nib}', [PerbaikanController::class, 'store']);
Route::get('/perbaikan/{nib}/riwayat', [PerbaikanController::class, 'riwayat']);

// 6. Monitoring (Progres Pekerjaan)
Route::get('/monitoring', [MonitoringController::class, 'index']);

// 7. Laporan
Route::get('/laporan/jenis', [LaporanController::class, 'jenis']);
Route::post('/laporan/generate', [LaporanController::class, 'generate']);

// 8. Analitik
Route::get('/analitik/heatmap', [AnalitikController::class, 'heatmap']);
Route::get('/analitik/korelasi', [AnalitikController::class, 'korelasi']);
Route::get('/analitik/klaster', [AnalitikController::class, 'klaster']);
Route::get('/analitik/prediksi', [AnalitikController::class, 'prediksi']);
Route::get('/analitik/temporal', [AnalitikController::class, 'temporal']);

/*
|--------------------------------------------------------------------------
| 9b. Manajemen Kantah & Manajemen Pengguna — menu BARU khusus admin.
| Dibatasi middleware `admin.only` (role harus admin, lihat EnsureAdmin),
| terpisah dari `user.type` yang mengatur menu berdasarkan `type` biasa,
| karena dua modul ini mengelola data GLOBAL (siapa boleh login & kantah
| mana yang terdaftar), bukan sekadar alur kerja per `type`.
|--------------------------------------------------------------------------
*/
Route::middleware(['auth:sanctum', 'admin.only'])->prefix('admin')->group(function () {
    Route::get('/kantah', [KantahManajemenController::class, 'index']);
    Route::post('/kantah', [KantahManajemenController::class, 'store']);
    Route::get('/kantah/{kantah}', [KantahManajemenController::class, 'show']);
    Route::put('/kantah/{kantah}', [KantahManajemenController::class, 'update']);
    Route::delete('/kantah/{kantah}', [KantahManajemenController::class, 'destroy']);

    Route::get('/users', [UserManajemenController::class, 'index']);
    Route::post('/users', [UserManajemenController::class, 'store']);
    Route::get('/users/{user}', [UserManajemenController::class, 'show']);
    Route::put('/users/{user}', [UserManajemenController::class, 'update']);
    Route::delete('/users/{user}', [UserManajemenController::class, 'destroy']);
});

// 9. Pengaturan (Admin)
Route::get('/pengaturan/jenis-anomali', [PengaturanController::class, 'index']);
Route::put('/pengaturan/jenis-anomali/{id}', [PengaturanController::class, 'update']);
Route::post('/pengaturan/jenis-anomali', [PengaturanController::class, 'store']);
Route::get('/pengaturan/threshold', [PengaturanController::class, 'threshold']);
Route::put('/pengaturan/threshold', [PengaturanController::class, 'updateThreshold']);
Route::get('/pengaturan/pengguna', [PengaturanController::class, 'pengguna']);
Route::get('/pengaturan/hak-akses', [PengaturanController::class, 'hakAkses']);
Route::get('/pengaturan/basemap', [PengaturanController::class, 'basemap']);
Route::get('/pengaturan/integrasi', [PengaturanController::class, 'integrasi']);