<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\ShpFeature;
use App\Models\ShpFeatureValidasi;
use Illuminate\Database\Query\Builder;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class BerandaController extends Controller
{
    /** Palet warna tetap per kode jenis anomali — dipakai donut chart distribusi_anomali. */
    private const WARNA_JENIS_ANOMALI = [
        'overlap_gap' => '#E53935',
        'non_bidang' => '#8E24AA',
        'luar_adm' => '#3949AB',
        'bidang_tdk_tepat' => '#00897B',
        'luas_tdk_sesuai_su' => '#FB8C00',
        'bentuk_tdk_seragam' => '#6D4C41',
        'luas_tdk_wajar' => '#546E7A',
    ];

    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        $isAdmin = $user && $user->isAdmin();

        // Query dasar: GABUNGAN shp_features (checker) + shp_features_validasi
        // (validator) yang boleh dilihat user ini — filter isolasi kantah &
        // dataset_id diterapkan ke MASING-MASING tabel sebelum di-UNION ALL
        // (lihat queryGabungan()), sama persis pola isolasinya dengan
        // PetaController::terapkanFilterUmum(). Hasilnya query builder biasa
        // (bukan Eloquent), tapi tetap mendukung where/count/groupBy/get
        // seperti sebelumnya, jadi seluruh kode agregat di bawah ini tidak
        // perlu berubah bentuk.
        $base = $this->queryGabungan($request, $user, $isAdmin);

        $totalBidang = (clone $base)->count();
        $bidangSehat = (clone $base)->where('status_anomali', 'sehat')->count();
        $bidangAnomali = (clone $base)->where('status_anomali', 'anomali')->count();

        $pct = fn (int $bagian, int $total) => $total > 0 ? round($bagian / $total * 100, 2) : 0.0;

        $summary = [
            'total_bidang' => $totalBidang,
            'bidang_sehat' => $bidangSehat,
            'bidang_sehat_pct' => $pct($bidangSehat, $totalBidang),
            'bidang_anomali' => $bidangAnomali,
            'bidang_anomali_pct' => $pct($bidangAnomali, $totalBidang),
        ];

        // Distribusi per jenis anomali — pakai kolom boolean scalar
        // (ShpFeature::KOLOM_JENIS_ANOMALI), satu sumber kebenaran yang sama
        // dipakai CQL_FILTER WMS di halaman Peta.
        $distribusiAnomali = collect(ShpFeature::LABEL_JENIS_ANOMALI)
            ->map(function ($label, $kode) use ($base, $bidangAnomali, $pct) {
                $kolom = ShpFeature::KOLOM_JENIS_ANOMALI[$kode] ?? null;
                $jumlah = $kolom ? (clone $base)->where($kolom, true)->count() : 0;

                return [
                    'nama' => $label,
                    'kode' => $kode,
                    'warna' => self::WARNA_JENIS_ANOMALI[$kode] ?? '#94A3B8',
                    'jumlah' => $jumlah,
                    'persentase' => $pct($jumlah, $bidangAnomali),
                ];
            })
            ->sortByDesc('jumlah')
            ->values();

        // Tren bulanan — dihitung dari tanggal impor (created_at) 12 bulan
        // terakhir, karena shp_features tidak menyimpan "tanggal temuan"
        // terpisah dari tanggal diimpor. SEKARANG mengembalikan DUA seri
        // sekaligus per bulan (bidang_sehat & bidang_anomali), bukan cuma
        // anomali saja — dipakai chart FE untuk 2 garis/bar: hijau (sehat)
        // & merah (anomali).
        $trendMentah = (clone $base)
            ->select(
                DB::raw("to_char(created_at, 'YYYY-MM') as periode"),
                'status_anomali',
                DB::raw('COUNT(*) as jumlah')
            )
            ->where('created_at', '>=', now()->subMonths(11)->startOfMonth())
            ->groupBy('periode', 'status_anomali')
            ->get();

        // Bangun 12 bulan berurutan secara EKSPLISIT (bukan hanya dari bulan
        // yang punya baris di DB) — supaya bulan yang kebetulan nihil data
        // tetap muncul di chart dengan angka 0, bukan hilang/meloncat.
        $trend = collect(range(0, 11))
            ->map(function (int $i) use ($trendMentah) {
                $tanggal = now()->subMonths(11 - $i)->startOfMonth();
                $periode = $tanggal->format('Y-m');
                $baris = $trendMentah->where('periode', $periode);

                $ambil = fn (string $status) => (int) ($baris->firstWhere('status_anomali', $status)->jumlah ?? 0);

                return [
                    'bulan' => $tanggal->format('M'),
                    'periode' => $periode,
                    'bidang_sehat' => $ambil('sehat'),
                    'bidang_anomali' => $ambil('anomali'),
                ];
            })
            ->values();

        return response()->json([
            'summary' => $summary,
            'distribusi_anomali' => $distribusiAnomali,
            'trend_anomali' => $trend,
            // Panel "User Checker" (kartu profil kanan-bawah di beranda) —
            // null kalau user yang login bukan checker (mis. admin/validator),
            // FE menyembunyikan kartunya kalau null.
            'checker_info' => $this->checkerInfo($user),
            // Panel "Overall Accuracy" (donut) — membandingkan baris
            // shp_features_validasi terhadap shp_features asal yang
            // divalidasinya. Lihat catatan ASUMSI di akurasiValidasi().
            'akurasi' => $this->akurasiValidasi($request, $user, $isAdmin),
        ]);
    }

    /**
     * Data kartu "User Checker" — profil ringkas checker yang sedang login
     * beserta ringkasan pekerjaannya (dipakai kartu kanan-bawah di beranda,
     * lihat gambar referensi desain: nama, role, wilayah tugas, total bidang
     * yang sudah diperiksa, & kapan terakhir dia mengimpor/mengubah data).
     *
     * CATATAN SKEMA (dikonfirmasi dari migrasi create_kantah_table &
     * create_users_table): tabel `users` TIDAK punya kolom `desa`/
     * `kecamatan`/`kabupaten` sama sekali. Wilayah kerja disimpan di tabel
     * `kantah` — TAPI cuma SATU kolom teks bebas `wilayah` (mis. "Kota
     * Cimahi" atau "Padasuka"), bukan tiga level administratif terpisah,
     * karena cakupan kerja satu kantah bisa berupa level kota/kabupaten ATAU
     * level kecamatan/kelurahan (lihat komentar di migrasinya).
     *
     * Data kantah di sini diambil LANGSUNG lewat query ke tabel `kantah`
     * pakai `kantah_id` milik user (bukan lewat relasi Eloquent
     * `$user->kantah()`) — supaya tidak bergantung pada relasi itu ada/tidak
     * ada atau namanya cocok di model User; selama kolom `kantah_id` user
     * terisi & baris kantah-nya ada, datanya pasti muncul.
     *
     * "Total Diperiksa" & "Terakhir Update" tetap dihitung dari
     * shp_features MILIK KANTAH user ini saja (pola isolasi sama dengan
     * queryGabungan), BUKAN dari seluruh sistem.
     */
    private function checkerInfo($user): ?array
    {
        if (! $user?->isChecker()) {
            return null;
        }

        $agg = ShpFeature::query()
            ->punyaGeometri()
            ->whereHas('dataset', fn ($q) => $q->where('kantah_id', $user->kantah_id))
            ->selectRaw('COUNT(*) as total, MAX(updated_at) as terakhir_update')
            ->first();

        $kantah = $user->kantah_id
            ? DB::table('kantah')->where('id', $user->kantah_id)->first()
            : null;

        return [
            'nama' => $user->name,
            'role' => 'Checker',
            'kantah_kode' => $kantah->kode ?? null,
            'kantah_nama' => $kantah->nama ?? null,
            'wilayah' => $kantah->wilayah ?? null,
            'total_diperiksa' => (int) ($agg->total ?? 0),
            'terakhir_update' => optional($agg?->terakhir_update)->toIso8601String(),
        ];
    }

    /**
     * Data kartu "Overall Accuracy" — persentase temuan checker
     * (shp_features) yang DIKONFIRMASI SAMA oleh validator (baris terkait di
     * shp_features_validasi), dipakai donut akurasi di beranda.
     *
     * CATATAN ASUMSI PENTING: perhitungan "benar vs salah" di bawah ini
     * MENGASUMSIKAN shp_features_validasi punya kolom FK nullable
     * `shp_feature_id` yang menunjuk balik ke baris shp_features yang sedang
     * divalidasi baris itu, dan validator boleh mengoreksi `status_anomali`
     * pada baris hasil validasinya. Baris shp_features_validasi yang BUKAN
     * hasil validasi (independen dari checker, `shp_feature_id` null) tidak
     * ikut dihitung.
     *
     * KALAU kolom `shp_feature_id` ini TIDAK ADA di skema Anda (skema saat
     * ini kelihatannya memang tidak — shp_features_validasi dikomentari
     * sebagai "data hasil impor independen" di controller lama, bukan hasil
     * review baris checker), method ini akan mengembalikan semua null &
     * FE menampilkan "Data belum tersedia" alih-alih angka palsu. Supaya
     * kartu ini menampilkan angka SUNGGUHAN, tambahkan kolom penghubung itu
     * (atau sesuaikan query ini ke mekanisme pencocokan checker<->validator
     * yang sebenarnya Anda pakai) lalu beri tahu saya nama kolomnya.
     */
    private function akurasiValidasi(Request $request, $user, bool $isAdmin): array
    {
        $kosong = ['benar' => null, 'salah' => null, 'total' => null, 'persentase' => null];

        if (! Schema::hasTable('shp_features_validasi') || ! Schema::hasColumn('shp_features_validasi', 'shp_feature_id')) {
            return $kosong;
        }

        $query = ShpFeatureValidasi::query()
            ->punyaGeometri()
            ->whereNotNull('shp_feature_id');

        if (! $isAdmin) {
            $query->whereHas('dataset', fn ($q) => $q->where('kantah_id', $user?->kantah_id));
        }

        if ($request->filled('dataset_id')) {
            $query->where('dataset_id', $request->integer('dataset_id'));
        }

        $total = (clone $query)->count();

        if ($total === 0) {
            return $kosong;
        }

        $benar = (clone $query)
            ->join('shp_features', 'shp_features.id', '=', 'shp_features_validasi.shp_feature_id')
            ->whereColumn('shp_features_validasi.status_anomali', 'shp_features.status_anomali')
            ->count();

        $salah = $total - $benar;

        return [
            'benar' => $benar,
            'salah' => $salah,
            'total' => $total,
            'persentase' => round($benar / $total * 100, 2),
        ];
    }

    /**
     * Kelas Model yang dipakai queryGabungan() — TERGANTUNG `type` user yang
     * login (lihat User::isChecker()/isValidator(), dimensi TERPISAH dari
     * isAdmin()/kantah_id yang mengatur isolasi per kantah):
     *  - checker   -> hanya lihat data yang mereka deteksi sendiri (shp_features)
     *  - validator -> hanya lihat data yang mereka verifikasi sendiri (shp_features_validasi)
     *  - admin / user tanpa type spesifik (mis. token API lama) -> tetap
     *    lihat GABUNGAN keduanya, supaya admin memantau semuanya sekaligus.
     */
    private function modelClasses($user): array
    {
        if ($user?->isChecker()) {
            return [ShpFeature::class];
        }

        if ($user?->isValidator()) {
            return [ShpFeatureValidasi::class];
        }

        return [ShpFeature::class, ShpFeatureValidasi::class];
    }

    /**
     * Membangun query shp_features dan/atau shp_features_validasi sesuai
     * modelClasses($user) di atas, dengan filter isolasi kantah & dataset_id
     * yang SAMA diterapkan ke tiap tabel SEBELUM digabung (bukan sesudahnya)
     * — supaya user role "kantah" tetap hanya melihat baris dari project
     * miliknya sendiri, persis seperti pola isolasi lama.
     *
     * Kalau modelClasses() cuma mengembalikan SATU kelas (checker/validator),
     * tidak ada UNION ALL sama sekali — query dari tabel itu saja langsung
     * dipakai sebagai subquery. Kalau dua kelas (admin), digabung lewat
     * UNION ALL seperti sebelumnya.
     *
     * Hasilnya query builder DB (bukan Eloquent) yang membungkus hasil
     * sebagai subquery ("gabungan_fitur") — dipilih ketimbang menggabung
     * koleksi PHP secara manual supaya count()/groupBy()/agregat lain di
     * index() di atas tetap dihitung langsung oleh database (benar & tidak
     * perlu ditulis dua kali untuk tiap angka).
     */
    private function queryGabungan(Request $request, $user, bool $isAdmin): Builder
    {
        $buatQuery = function (string $modelClass) use ($request, $user, $isAdmin) {
            $query = $modelClass::query()->punyaGeometri();

            if (! $isAdmin) {
                $query->whereHas('dataset', fn ($q) => $q->where('kantah_id', $user?->kantah_id));
            }

            if ($request->filled('dataset_id')) {
                $query->where('dataset_id', $request->integer('dataset_id'));
            }

            // WAJIB pakai daftar kolom eksplisit (bukan '*') supaya posisi
            // kolom kedua sisi UNION ALL cocok — lihat catatan lengkap di
            // ShpFeature::KOLOM_UNTUK_UNION.
            return $query->select(ShpFeature::KOLOM_UNTUK_UNION)->toBase();
        };

        $queries = array_map($buatQuery, $this->modelClasses($user));

        $gabungan = array_shift($queries);
        foreach ($queries as $sisanya) {
            $gabungan = $gabungan->unionAll($sisanya);
        }

        return DB::query()->fromSub($gabungan, 'gabungan_fitur');
    }
}