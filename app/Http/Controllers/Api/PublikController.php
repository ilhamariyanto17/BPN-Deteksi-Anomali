<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\KantorBpn;
use App\Models\Provinsi;
use App\Support\DummyGeoGenerator;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class PublikController extends Controller
{
    /** Daftar seluruh provinsi untuk marker cluster pada peta Indonesia. */
    public function provinsi(): JsonResponse
    {
        return response()->json(
            Provinsi::orderByDesc('jumlah_kantor')->get()
        );
    }

    /** Daftar kantor BPN, opsional difilter per provinsi (untuk marker saat di-zoom). */
    public function kantor(Request $request): JsonResponse
    {
        $query = KantorBpn::with('provinsi');

        if ($request->filled('provinsi_id')) {
            $query->where('provinsi_id', $request->provinsi_id);
        }

        return response()->json($query->get());
    }

    /**
     * Detail satu kantor BPN beserta sampel bidang tanah & anomali di
     * sekitarnya (di-generate deterministik, tidak disimpan di DB).
     */
    public function kantorShow(int $id): JsonResponse
    {
        $kantor = KantorBpn::with('provinsi')->findOrFail($id);

        $generator = new DummyGeoGenerator(seed: $kantor->id * 7919 + 13);
        $bidang = $generator->generateBidangSekitarKantor($kantor->lat, $kantor->lng, 28);

        $totalAnomali = collect($bidang)->where('status_anomali', 'anomali')->count();

        return response()->json([
            'kantor' => $kantor,
            'ringkasan' => [
                'total_bidang_sampel' => count($bidang),
                'total_anomali_sampel' => $totalAnomali,
            ],
            'bidang' => $bidang,
        ]);
    }

    /** Ringkasan untuk panel "Informasi Deteksi Anomali" pada Beranda publik. */
    public function ringkasan(Request $request): JsonResponse
    {
        $periode = $request->input('periode', 'bulan_ini');

        $data = [
            'bulan_ini' => [
                'label' => 'Bulan Ini', 'total_deteksi' => 7842, 'risiko_tinggi' => 1248,
                'risiko_sedang' => 2316, 'risiko_rendah' => 4278, 'selesai_ditangani' => 3145,
                'top_lokasi' => [
                    ['nama' => 'Kota Bekasi, Jawa Barat', 'jumlah' => 236],
                    ['nama' => 'Kab. Bogor, Jawa Barat', 'jumlah' => 198],
                    ['nama' => 'Kota Surabaya, Jawa Timur', 'jumlah' => 176],
                    ['nama' => 'Kab. Tangerang, Banten', 'jumlah' => 154],
                    ['nama' => 'Kota Medan, Sumatera Utara', 'jumlah' => 143],
                ],
            ],
            'minggu_ini' => [
                'label' => 'Minggu Ini', 'total_deteksi' => 1926, 'risiko_tinggi' => 312,
                'risiko_sedang' => 587, 'risiko_rendah' => 1027, 'selesai_ditangani' => 704,
                'top_lokasi' => [
                    ['nama' => 'Kota Bekasi, Jawa Barat', 'jumlah' => 58],
                    ['nama' => 'Kab. Bogor, Jawa Barat', 'jumlah' => 49],
                    ['nama' => 'Kota Surabaya, Jawa Timur', 'jumlah' => 41],
                    ['nama' => 'Kab. Tangerang, Banten', 'jumlah' => 37],
                    ['nama' => 'Kota Medan, Sumatera Utara', 'jumlah' => 33],
                ],
            ],
            'tahun_ini' => [
                'label' => 'Tahun Ini', 'total_deteksi' => 88420, 'risiko_tinggi' => 14210,
                'risiko_sedang' => 26380, 'risiko_rendah' => 47830, 'selesai_ditangani' => 35760,
                'top_lokasi' => [
                    ['nama' => 'Kota Bekasi, Jawa Barat', 'jumlah' => 2640],
                    ['nama' => 'Kab. Bogor, Jawa Barat', 'jumlah' => 2215],
                    ['nama' => 'Kota Surabaya, Jawa Timur', 'jumlah' => 1978],
                    ['nama' => 'Kab. Tangerang, Banten', 'jumlah' => 1704],
                    ['nama' => 'Kota Medan, Sumatera Utara', 'jumlah' => 1589],
                ],
            ],
        ];

        return response()->json($data[$periode] ?? $data['bulan_ini']);
    }
}
