<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\JenisAnomali;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class PengaturanController extends Controller
{
    public function index(): JsonResponse
    {
        return response()->json(JenisAnomali::orderByDesc('jumlah')->get());
    }

    public function store(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'nama' => 'required|string|max:100',
            'kode' => 'required|string|max:30|unique:jenis_anomalis,kode',
            'deskripsi' => 'nullable|string',
            'warna' => 'required|string|max:10',
            'bobot' => 'required|integer|min:1|max:5',
            'aktif' => 'boolean',
        ]);

        $jenis = JenisAnomali::create($validated);

        return response()->json($jenis, 201);
    }

    public function update(Request $request, int $id): JsonResponse
    {
        $jenis = JenisAnomali::findOrFail($id);

        $validated = $request->validate([
            'nama' => 'sometimes|string|max:100',
            'deskripsi' => 'nullable|string',
            'warna' => 'sometimes|string|max:10',
            'bobot' => 'sometimes|integer|min:1|max:5',
            'aktif' => 'boolean',
        ]);

        $jenis->update($validated);

        return response()->json($jenis);
    }

    /** Ambang batas (threshold) selisih luas per tingkat keparahan, per jenis anomali. */
    public function threshold(): JsonResponse
    {
        return response()->json(
            JenisAnomali::orderByDesc('jumlah')->get()->map(fn ($j) => [
                'id' => $j->id,
                'nama' => $j->nama,
                'warna' => $j->warna,
                'threshold_rendah' => 3.0,
                'threshold_sedang' => 8.0,
                'threshold_tinggi' => 15.0,
            ])
        );
    }

    public function updateThreshold(Request $request): JsonResponse
    {
        return response()->json(['message' => 'Threshold tersimpan', 'data' => $request->input('items', [])]);
    }

    /** Daftar pengguna/petugas sistem. */
    public function pengguna(): JsonResponse
    {
        return response()->json([
            ['id' => 1, 'nama' => 'Admin Wilayah', 'email' => 'admin@atrbpn.go.id', 'peran' => 'Admin', 'kantor' => 'Kantor Wilayah DIY', 'status' => 'aktif'],
            ['id' => 2, 'nama' => 'Siti Rahmawati', 'email' => 'siti.rahmawati@atrbpn.go.id', 'peran' => 'Supervisor', 'kantor' => 'Kantor Pertanahan Kab. Sleman', 'status' => 'aktif'],
            ['id' => 3, 'nama' => 'Operator 1', 'email' => 'operator1@atrbpn.go.id', 'peran' => 'Operator', 'kantor' => 'Kantor Pertanahan Kab. Sleman', 'status' => 'aktif'],
            ['id' => 4, 'nama' => 'Operator 2', 'email' => 'operator2@atrbpn.go.id', 'peran' => 'Operator', 'kantor' => 'Kantor Pertanahan Kab. Sleman', 'status' => 'aktif'],
            ['id' => 5, 'nama' => 'Operator 3', 'email' => 'operator3@atrbpn.go.id', 'peran' => 'Operator', 'kantor' => 'Kantor Pertanahan Kab. Sleman', 'status' => 'nonaktif'],
        ]);
    }

    /** Matriks hak akses per peran. */
    public function hakAkses(): JsonResponse
    {
        return response()->json([
            'peran' => ['Admin', 'Supervisor', 'Operator', 'Publik'],
            'izin' => [
                ['label' => 'Lihat Dashboard & Statistik', 'akses' => ['Admin' => true, 'Supervisor' => true, 'Operator' => true, 'Publik' => true]],
                ['label' => 'Lihat Peta Anomali', 'akses' => ['Admin' => true, 'Supervisor' => true, 'Operator' => true, 'Publik' => true]],
                ['label' => 'Lakukan Pemeriksaan/Validasi', 'akses' => ['Admin' => true, 'Supervisor' => true, 'Operator' => true, 'Publik' => false]],
                ['label' => 'Edit Geometri Bidang', 'akses' => ['Admin' => true, 'Supervisor' => true, 'Operator' => true, 'Publik' => false]],
                ['label' => 'Generate & Unduh Laporan', 'akses' => ['Admin' => true, 'Supervisor' => true, 'Operator' => false, 'Publik' => false]],
                ['label' => 'Kelola Jenis Anomali & Threshold', 'akses' => ['Admin' => true, 'Supervisor' => false, 'Operator' => false, 'Publik' => false]],
                ['label' => 'Kelola Pengguna & Hak Akses', 'akses' => ['Admin' => true, 'Supervisor' => false, 'Operator' => false, 'Publik' => false]],
                ['label' => 'Kelola Integrasi Sistem', 'akses' => ['Admin' => true, 'Supervisor' => false, 'Operator' => false, 'Publik' => false]],
            ],
        ]);
    }

    /** Pilihan basemap peta. */
    public function basemap(): JsonResponse
    {
        return response()->json([
            ['key' => 'satelit', 'nama' => 'Citra Satelit (Esri World Imagery)', 'deskripsi' => 'Citra resolusi tinggi, cocok untuk identifikasi visual bidang.', 'aktif' => true],
            ['key' => 'jalan', 'nama' => 'Peta Jalan (OpenStreetMap)', 'deskripsi' => 'Basemap vektor jalan & administrasi untuk navigasi umum.', 'aktif' => false],
            ['key' => 'topografi', 'nama' => 'Topografi (BIG)', 'deskripsi' => 'Peta topografi dari Badan Informasi Geospasial.', 'aktif' => false],
        ]);
    }

    /** Status integrasi ke sistem eksternal. */
    public function integrasi(): JsonResponse
    {
        return response()->json([
            'layanan' => [
                ['key' => 'kkp', 'nama' => 'KKP (Komputerisasi Kegiatan Pertanahan)', 'status' => 'terhubung', 'terakhir_sinkron' => '2024-06-14 09:00'],
                ['key' => 'satu_data', 'nama' => 'Portal Satu Data Indonesia', 'status' => 'terhubung', 'terakhir_sinkron' => '2024-06-13 22:00'],
                ['key' => 'simtanas', 'nama' => 'SIMTANAS', 'status' => 'belum_terhubung', 'terakhir_sinkron' => null],
                ['key' => 'webhook', 'nama' => 'Webhook Notifikasi Kustom', 'status' => 'belum_terhubung', 'terakhir_sinkron' => null],
            ],
            'api_key' => 'bpn_live_sk_************************3f9a',
        ]);
    }
}
