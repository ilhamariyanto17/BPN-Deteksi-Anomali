<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\ShpDataset;
use App\Models\ShpFeature;
use App\Models\ShpFeatureValidasi;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Validator;

/**
 * Menu "Validator" — mencocokkan & memvalidasi ANOMALI BIDANG antara dua
 * project (dataset) yang sama wilayahnya: satu sebagai referensi (biasanya
 * hasil checker/PLUGIN otomatis, tabel shp_features) dan satu lagi sebagai
 * pembanding/hasil verifikasi (biasanya hasil validator/VISUAL manual oleh
 * petugas, tabel shp_features_validasi).
 *
 * SUMBER DATA DIPAKSA TETAP (TIDAK ADA FALLBACK/TERTUKAR):
 *  - Project A SELALU dibaca dari tabel `shp_features` (checker — deteksi
 *    otomatis/PLUGIN) — juga layer WMS yang sama dipakai halaman Peta admin
 *    (config 'geoserver').
 *  - Project B SELALU dibaca dari tabel `shp_features_validasi` (validator —
 *    verifikasi manual/VISUAL oleh petugas) — layer WMS-nya config
 *    'geoserver_validasi'.
 *  Dropdown Project A hanya menampilkan dataset yang benar-benar punya baris
 *  di `shp_features` (lihat index(): total_checker > 0), dan Project B hanya
 *  dataset yang punya baris di `shp_features_validasi` (total_validator > 0)
 *  — supaya kedua sisi TIDAK PERNAH diam-diam membaca tabel yang sama
 *  (sebelumnya ada logika "pakai tabel mana saja yang terisi" yang berisiko
 *  membuat perbandingan tumpang tindih/rancu kalau kedua project kebetulan
 *  sama-sama hanya punya data di satu tabel).
 *
 * Klasifikasi baris & pratinjau peta SELALU mengacu ke kolom `status_anomali`
 * yang MEMANG SUDAH ADA di kedua tabel (bukan dihitung ulang/diasumsikan) —
 * satu baris dianggap "anomali" hanya kalau status_anomali = 'anomali'.
 * Pencocokan antar-project dilakukan berdasarkan NIB (nomor identifikasi
 * bidang), dan (PENTING) SELALU dua sisi — baik baris anomali maupun baris
 * sehat di A tetap dicocokkan ke status B, tidak ada kategori yang hanya
 * melihat satu sisi saja:
 *
 *  - "Sama-sama Anomali" (kode: tumpang_tindih) : NIB berstatus anomali yang
 *    muncul di KEDUA project (A & B) — satu bidang yang sama-sama terdeteksi
 *    bermasalah oleh checker & validator. Field `jenis_cocok` menandai apakah
 *    JENIS anomalinya juga sama (mis. sama-sama overlap_gap) atau cuma sama-
 *    sama "anomali" tapi jenisnya berbeda (mis. overlap_gap vs bidang_tdk_tepat)
 *    — status anomali yang sama TIDAK menjamin jenisnya sama.
 *  - "Hanya Terdeteksi Plugin" (kode: unik_a) : NIB berstatus anomali yang
 *    HANYA ada di A (Plugin) — terlewat oleh B (Visual).
 *  - "Hanya Terdeteksi Visual" (kode: unik_b) : NIB berstatus anomali yang
 *    HANYA ada di B (Visual) — terlewat oleh A (Plugin), atau bisa juga
 *    Plugin memang belum bisa mendeteksi pola ini.
 *  - "Terlewat oleh Plugin" (kode: terlewat_plugin) : NIB yang di A (Plugin)
 *    berstatus "sehat" TAPI di B (Visual) berstatus anomali. Ini kategori
 *    yang DULU tertelan begitu saja ke "Tidak Anomali (Referensi)" tanpa
 *    pernah dicek ke B — padahal ini justru temuan paling berharga untuk
 *    mengevaluasi keandalan plugin: kasus di mana plugin melewatkan sesuatu
 *    yang justru tertangkap saat verifikasi visual oleh petugas.
 *  - "Sehat di Keduanya" (kode: sehat_keduanya) : NIB yang di A berstatus
 *    "sehat", dan di B juga sehat (atau memang tidak ada baris anomali untuk
 *    NIB tsb di B). Ini baseline "kecocokan negatif" yang sebenarnya, bukan
 *    sekadar daftar sepihak dari A.
 *
 * Semua project (dataset) tetap tunduk pada isolasi per kantah yang sama
 * seperti fitur Impor SHP (lihat ImporShpController): user role "kantah"
 * hanya bisa memilih/membandingkan project miliknya sendiri.
 */
class ValidatorController extends Controller
{
    /** Kolom yang diambil dari shp_features / shp_features_validasi — TANPA geometry (lihat MapView ringan berbasis titik pusat). */
    private const KOLOM = [
        'id', 'dataset_id', 'nib', 'kode_wilayah', 'kecamatan', 'kelurahan',
        'tipe_hak', 'luas_tertulis', 'luas_peta', 'luas_su',
        'selisih_luas', 'selisih_persen', 'status_anomali', 'tingkat_keparahan', 'jenis_anomali',
        'center_lat', 'center_lng',
    ];

    /**
     * Daftar project yang bisa dipilih untuk dibandingkan (dropdown Project A
     * & Project B) — gabungan seluruh dataset beserta jumlah bidang yang
     * tersimpan di masing-masing tabel (checker & validator), supaya
     * frontend tahu project mana isinya di shp_features vs shp_features_validasi.
     */
    public function index(Request $request): JsonResponse
    {
        $query = ShpDataset::with('kantah');
        $this->batasiKeKantahSendiri($query, $request);

        $datasets = $query->orderBy('nama')->get()->map(function (ShpDataset $d) {
            $totalChecker = $d->features()->count();
            $totalValidator = $d->featuresValidasi()->count();

            return [
                'id' => $d->id,
                'kode' => $d->kode,
                'nama' => $d->nama,
                'wilayah' => $d->wilayah,
                'kantah' => $d->kantah ? ['id' => $d->kantah->id, 'nama' => $d->kantah->nama] : null,
                'total_checker' => $totalChecker,
                'total_validator' => $totalValidator,
                'total_bidang' => $totalChecker + $totalValidator,
                // Bisa dipilih sbg Project A hanya kalau punya baris di
                // shp_features (checker), dan Project B hanya kalau punya
                // baris di shp_features_validasi (validator) — TIDAK ADA
                // fallback ke tabel lain, supaya WMS yang tampil di peta A/B
                // selalu sesuai tabel yang dijanjikan (lihat docblock kelas).
                'bisa_a' => $totalChecker > 0,
                'bisa_b' => $totalValidator > 0,
            ];
        })->filter(fn ($d) => $d['bisa_a'] || $d['bisa_b'])->values();

        return response()->json(['data' => $datasets]);
    }

    /**
     * Bandingkan dua project. Query string:
     *  - kode_a, kode_b   (wajib) kode dataset yang dibandingkan
     *  - status           (opsional) tumpang_tindih | unik_a | unik_b | sehat_keduanya | terlewat_plugin — tab yang sedang aktif di tabel detail
     *  - jenis_anomali    (opsional) filter jenis anomali, mis. overlap_gap
     *  - search           (opsional) cari NIB / kelurahan / kecamatan
     *  - page, per_page   (opsional) paginasi tabel detail (default 10/halaman)
     */
    public function bandingkan(Request $request): JsonResponse
    {
        $validator = Validator::make($request->all(), [
            'kode_a' => ['required', 'string'],
            'kode_b' => ['required', 'string'],
            'status' => ['nullable', 'in:tumpang_tindih,unik_a,unik_b,sehat_keduanya,terlewat_plugin'],
            'jenis_anomali' => ['nullable', 'string'],
            // Ambang IoU (Intersection over Union) minimal supaya dua bidang
            // dianggap "bidang yang sama secara geometri" saat NIB tidak bisa
            // dipakai (kosong/tidak ketemu) — lihat cocokkanGeometri(). Default
            // 0.5 (overlap >= 50%) kalau tidak dikirim frontend.
            'ambang_geometri' => ['nullable', 'numeric', 'min:0', 'max:1'],
            'search' => ['nullable', 'string', 'max:150'],
            'sort' => ['nullable', 'in:nib,lokasi,luas_a,luas_b,selisih_luas,perbedaan_persen'],
            'dir' => ['nullable', 'in:asc,desc'],
            'page' => ['nullable', 'integer', 'min:1'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:2000'],
        ]);

        if ($validator->fails()) {
            return response()->json(['message' => 'Data tidak valid', 'errors' => $validator->errors()], 422);
        }

        $datasetA = ShpDataset::where('kode', $request->kode_a)->firstOrFail();
        $datasetB = ShpDataset::where('kode', $request->kode_b)->firstOrFail();
        $this->tolakJikaBukanKantahSendiri($request, $datasetA);
        $this->tolakJikaBukanKantahSendiri($request, $datasetB);

        // Sumber data DIPAKSA TETAP, tidak ada fallback ke tabel lain:
        // Project A SELALU shp_features (checker), Project B SELALU
        // shp_features_validasi (validator) — lihat docblock kelas ini.
        $fiturA = ShpFeature::where('dataset_id', $datasetA->id)->get(self::KOLOM);
        if ($fiturA->isEmpty()) {
            return response()->json([
                'message' => "Project A ({$datasetA->nama}) belum punya data di tabel shp_features (checker).",
            ], 422);
        }

        $fiturB = ShpFeatureValidasi::where('dataset_id', $datasetB->id)->get(self::KOLOM);
        if ($fiturB->isEmpty()) {
            return response()->json([
                'message' => "Project B ({$datasetB->nama}) belum punya data di tabel shp_features_validasi (validator).",
            ], 422);
        }

        $anomaliA = $fiturA->where('status_anomali', 'anomali')->values();
        $anomaliB = $fiturB->where('status_anomali', 'anomali')->values();
        $sehatA = $fiturA->where('status_anomali', 'sehat')->values();
        $sehatB = $fiturB->where('status_anomali', 'sehat')->values();

        // Ambang IoU (overlap) minimal untuk tahap fallback geometry di bawah
        // — lihat cocokkanGeometri(). Bisa dikirim frontend lewat query string
        // ?ambang_geometri=0.6, default 0.5 (overlap >= 50%).
        $ambangIou = (float) $request->input('ambang_geometri', 0.5);

        $mapBByNib = $anomaliB->filter(fn ($f) => filled($f->nib))->keyBy('nib');
        $mapBSehatByNib = $sehatB->filter(fn ($f) => filled($f->nib))->keyBy('nib');
        $matchedBNib = [];
        $matchedBSehatNib = [];

        $baris = collect();

        // ============================================================
        // TAHAP 1 — cocokkan by NIB (persis logika lama, prioritas utama
        // karena paling akurat kalau NIB terisi & valid di kedua sisi).
        // Baris yang GAGAL dapat pasangan di tahap ini (NIB kosong, ATAU
        // NIB terisi tapi tidak ditemukan lawannya) TIDAK langsung divonis
        // unik_a/unik_b/terlewat_plugin — ditampung dulu ke $sisa* supaya
        // masih sempat dicoba dicocokkan lewat geometry di TAHAP 2 sebelum
        // benar-benar dianggap tidak punya pasangan. Ini menutup celah:
        // sebelumnya bidang dengan NIB kosong LANGSUNG divonis unik/terlewat
        // tanpa pernah dicek apakah sebenarnya ada di sisi lain (secara
        // lokasi), padahal kekosongan NIB bukan berarti datanya tidak ada.
        // ============================================================
        $sisaAnomaliA = collect();
        $sisaAnomaliB = collect();
        $sisaSehatA = collect();

        foreach ($anomaliA as $a) {
            $b = filled($a->nib) ? $mapBByNib->get($a->nib) : null;
            if ($b) {
                $matchedBNib[$b->nib] = true;
                $baris->push($this->buatBaris('tumpang_tindih', $a, $b, 'nib'));
            } else {
                $sisaAnomaliA->push($a);
            }
        }

        foreach ($anomaliB as $b) {
            if (filled($b->nib) && isset($matchedBNib[$b->nib])) {
                continue; // sudah kepakai pasangan NIB di atas
            }
            $sisaAnomaliB->push($b);
        }

        foreach ($sehatA as $a) {
            $bAnomali = filled($a->nib) ? $mapBByNib->get($a->nib) : null;
            if ($bAnomali) {
                $baris->push($this->buatBaris('terlewat_plugin', $a, $bAnomali, 'nib'));
                continue;
            }
            $bSehat = filled($a->nib) ? $mapBSehatByNib->get($a->nib) : null;
            if ($bSehat) {
                $matchedBSehatNib[$bSehat->nib] = true;
                $baris->push($this->buatBaris('sehat_keduanya', $a, $bSehat, 'nib'));
                continue;
            }
            $sisaSehatA->push($a);
        }

        $sisaSehatB = $sehatB->filter(
            fn ($f) => ! filled($f->nib) || ! isset($matchedBSehatNib[$f->nib])
        )->values();

        // ============================================================
        // TAHAP 2 — fallback geometry (PostGIS) untuk baris yang gagal di
        // TAHAP 1. Urutan prioritas SENGAJA dibuat sama seperti prioritas
        // NIB di atas (anomali-vs-anomali dulu, baru sehat-vs-anomali, baru
        // sehat-vs-sehat), supaya satu bidang di B tidak "direbut" kategori
        // yang lebih rendah prioritasnya sebelum sempat dicek ke kategori
        // yang lebih penting (mis. jangan sampai dianggap 'sehat_keduanya'
        // padahal sebenarnya cocok ke bidang anomali -> harusnya
        // 'terlewat_plugin').
        // ============================================================

        // 2a. Anomali A x Anomali B -> tetap 'tumpang_tindih', tapi lewat lokasi.
        $pasanganAnomali = $this->cocokkanGeometri($sisaAnomaliA, $sisaAnomaliB, $ambangIou);
        $sisaAnomaliBById = $sisaAnomaliB->keyBy('id');
        $anomaliBTerpakaiGeom = [];

        $sisaAnomaliASetelahGeom = collect();
        foreach ($sisaAnomaliA as $a) {
            $bId = $pasanganAnomali[$a->id] ?? null;
            if ($bId !== null) {
                $baris->push($this->buatBaris('tumpang_tindih', $a, $sisaAnomaliBById->get($bId), 'geometry'));
                $anomaliBTerpakaiGeom[$bId] = true;
            } else {
                $sisaAnomaliASetelahGeom->push($a);
            }
        }
        // Anomali B yang BELUM kepakai di 2a masih jadi kandidat di 2b
        // (siapa tahu cocok ke sehat-A -> 'terlewat_plugin'), bukan langsung
        // divonis unik_b.
        $sisaAnomaliBSetelahGeomA = $sisaAnomaliB->filter(
            fn ($f) => ! isset($anomaliBTerpakaiGeom[$f->id])
        )->values();

        // 2b. Sehat A (sisa) x Anomali B (sisa 2a) -> 'terlewat_plugin' lewat lokasi.
        $pasanganTerlewat = $this->cocokkanGeometri($sisaSehatA, $sisaAnomaliBSetelahGeomA, $ambangIou);
        $sisaAnomaliBSetelahGeomAById = $sisaAnomaliBSetelahGeomA->keyBy('id');
        $anomaliBTerpakaiTerlewat = [];

        $sisaSehatASetelahGeomB = collect();
        foreach ($sisaSehatA as $a) {
            $bId = $pasanganTerlewat[$a->id] ?? null;
            if ($bId !== null) {
                $baris->push($this->buatBaris('terlewat_plugin', $a, $sisaAnomaliBSetelahGeomAById->get($bId), 'geometry'));
                $anomaliBTerpakaiTerlewat[$bId] = true;
            } else {
                $sisaSehatASetelahGeomB->push($a);
            }
        }

        // Anomali B yang sampai di sini masih belum kepakai -> benar-benar
        // tidak ketemu pasangan di A (baik via NIB maupun lokasi) -> unik_b.
        foreach ($sisaAnomaliBSetelahGeomA as $b) {
            if (! isset($anomaliBTerpakaiTerlewat[$b->id])) {
                $baris->push($this->buatBaris('unik_b', null, $b));
            }
        }

        // Anomali A yang sampai di sini masih belum kepakai (gagal NIB & 2a)
        // -> benar-benar tidak ketemu pasangan di B -> unik_a.
        foreach ($sisaAnomaliASetelahGeom as $a) {
            $baris->push($this->buatBaris('unik_a', $a, null));
        }

        // 2c. Sehat A (sisa 2b) x Sehat B (sisa) -> 'sehat_keduanya' lewat
        // lokasi, supaya baris yang sama-sama tidak punya NIB dan sama-sama
        // sehat tetap benar-benar TERKONFIRMASI cocok, bukan sekadar ditebak
        // "sehat_keduanya" karena tidak ada cara lain untuk mengeceknya.
        $pasanganSehat = $this->cocokkanGeometri($sisaSehatASetelahGeomB, $sisaSehatB, $ambangIou);
        $sisaSehatBById = $sisaSehatB->keyBy('id');

        foreach ($sisaSehatASetelahGeomB as $a) {
            $bId = $pasanganSehat[$a->id] ?? null;
            $b = $bId !== null ? $sisaSehatBById->get($bId) : null;
            $baris->push($this->buatBaris('sehat_keduanya', $a, $b, $b ? 'geometry' : null));
        }

        // Ringkasan dihitung dari SELURUH baris (sebelum filter tab/pencarian)
        // supaya angka di panel "Ringkasan Perbandingan" & badge jumlah tab
        // selalu mencerminkan keseluruhan data, bukan hasil filter saat ini.
        $jumlahPerStatus = $baris->countBy('status');
        $totalA = $anomaliA->count();
        $totalB = $anomaliB->count();
        $tumpangTindih = $jumlahPerStatus->get('tumpang_tindih', 0);
        $unikA = $jumlahPerStatus->get('unik_a', 0);
        $unikB = $jumlahPerStatus->get('unik_b', 0);
        $sehatKeduanya = $jumlahPerStatus->get('sehat_keduanya', 0);
        $terlewatPlugin = $jumlahPerStatus->get('terlewat_plugin', 0);
        // Kesesuaian dihitung dari SELURUH bidang yang dibandingkan (anomali
        // MAUPUN sehat), bukan cuma dari total anomali -- supaya baris
        // 'sehat_keduanya' (plugin & validator sama-sama bilang sehat, yang
        // biasanya justru jumlahnya paling banyak di data nyata) ikut
        // dihitung sebagai kecocokan, bukan diabaikan sama sekali:
        //  - 'tumpang_tindih'  -> sama-sama anomali -> cocok
        //  - 'sehat_keduanya'  -> sama-sama sehat   -> cocok
        //  - 'unik_a'/'unik_b'/'terlewat_plugin' -> status A & B berbeda -> tidak cocok
        $totalSeluruhBaris = $tumpangTindih + $unikA + $unikB + $sehatKeduanya + $terlewatPlugin;
        $persentaseKesesuaian = $totalSeluruhBaris > 0
            ? round((($tumpangTindih + $sehatKeduanya) / $totalSeluruhBaris) * 100, 2)
            : 0.0;

        // Persentase kesesuaian KHUSUS bidang anomali saja (tidak ikut
        // menghitung sehat_keduanya) -- penyebutnya SELURUH bidang yang di
        // SALAH SATU sisi terdeteksi anomali: 'tumpang_tindih' (sama-sama
        // anomali), 'unik_a'/'unik_b' (anomali di satu sisi, tidak ketemu
        // pasangan sama sekali di sisi lain), DAN 'terlewat_plugin' (anomali
        // di B tapi A bilang sehat -- ini JUGA kasus anomali yang tidak
        // disepakati, jadi wajib ikut masuk penyebut, bukan cuma unik_a/unik_b).
        // Pembilangnya cuma 'tumpang_tindih' -- satu-satunya kategori yang
        // anomalinya benar-benar disepakati kedua sisi.
        $totalAnomaliGabungan = $tumpangTindih + $unikA + $unikB + $terlewatPlugin;
        $persentaseKesesuaianAnomali = $totalAnomaliGabungan > 0
            ? round(($tumpangTindih / $totalAnomaliGabungan) * 100, 2)
            : 0.0;

        // Titik pusat bidang (ringan, tanpa polygon) untuk pratinjau peta —
        // dibatasi jumlahnya per sisi supaya tetap ringan di browser.
        $titikA = $fiturA->filter(fn ($f) => $f->center_lat && $f->center_lng)->take(4000)
            ->map(fn ($f) => [
                'lat' => (float) $f->center_lat,
                'lng' => (float) $f->center_lng,
                'status' => $f->status_anomali === 'anomali'
                    ? (filled($f->nib) && $mapBByNib->has($f->nib) ? 'tumpang_tindih' : 'anomali')
                    : 'sehat',
            ])->values();
        $mapAByNib = $anomaliA->filter(fn ($f) => filled($f->nib))->keyBy('nib');
        $titikB = $fiturB->filter(fn ($f) => $f->center_lat && $f->center_lng)->take(4000)
            ->map(fn ($f) => [
                'lat' => (float) $f->center_lat,
                'lng' => (float) $f->center_lng,
                'status' => $f->status_anomali === 'anomali'
                    ? (filled($f->nib) && $mapAByNib->has($f->nib) ? 'tumpang_tindih' : 'anomali')
                    : 'sehat',
            ])->values();

        // ---- Terapkan filter tab/jenis-anomali/pencarian + paginasi manual ----
        $status = $request->input('status', 'tumpang_tindih');
        $hasil = $baris->where('status', $status)->values();

        if ($jenis = $request->input('jenis_anomali')) {
            $hasil = $hasil->filter(function ($row) use ($jenis) {
                $daftar = $row['jenis_anomali_a'] ?? [];
                $daftarB = $row['jenis_anomali_b'] ?? [];
                return in_array($jenis, $daftar, true) || in_array($jenis, $daftarB, true);
            })->values();
        }

        if ($cari = $request->input('search')) {
            $cariLower = mb_strtolower($cari);
            $hasil = $hasil->filter(function ($row) use ($cariLower) {
                $gabungan = mb_strtolower(implode(' ', [
                    $row['nib'] ?? '', $row['kelurahan'] ?? '', $row['kecamatan'] ?? '',
                    $row['id_anomali_a'] ?? '', $row['id_anomali_b'] ?? '',
                ]));
                return str_contains($gabungan, $cariLower);
            })->values();
        }

        // Urutkan SEBELUM paginasi supaya urutannya konsisten di seluruh hasil
        // (bukan cuma di 10 baris yang sedang tampil per halaman). Nilai null
        // (mis. luas_b kosong karena bidang tidak ada di B) otomatis diperlakukan
        // sebagai paling kecil oleh sortBy() bawaan Laravel.
        if ($sortBy = $request->input('sort')) {
            $menurun = $request->input('dir', 'asc') === 'desc';
            $hasil = $hasil->sortBy($sortBy, SORT_REGULAR, $menurun)->values();
        }

        $totalHasil = $hasil->count();
        $perPage = (int) $request->input('per_page', 10);
        $halaman = max(1, (int) $request->input('page', 1));
        $dataHalaman = $hasil->forPage($halaman, $perPage)->values();

        return response()->json([
            'project_a' => [
                'id' => $datasetA->id, 'kode' => $datasetA->kode, 'nama' => $datasetA->nama, 'wilayah' => $datasetA->wilayah,
                'total_bidang' => $fiturA->count(),
            ],
            'project_b' => [
                'id' => $datasetB->id, 'kode' => $datasetB->kode, 'nama' => $datasetB->nama, 'wilayah' => $datasetB->wilayah,
                'total_bidang' => $fiturB->count(),
            ],
            // Konfigurasi WMS GeoServer untuk peta Project A (layer shp_features,
            // SELALU) & Project B (layer shp_features_validasi, SELALU) — bentuk
            // & nama field SENGAJA sama persis dengan 'geoserver'/'geoserver_validasi'
            // di PetaController::layers(), supaya frontend bisa memakai
            // buildWmsLayerProps() yang sama dari api/geoserver.js. `cql_dataset`
            // adalah potongan CQL_FILTER "dataset_id = X" siap pakai per sisi.
            'geoserver' => [
                'base_url' => rtrim(config('geoserver.base_url'), '/'),
                'workspace' => config('geoserver.workspace'),
                'layer' => config('geoserver.layer'),
                'layer_qualified' => config('geoserver.workspace').':'.config('geoserver.layer'),
                'cql_dataset' => "dataset_id = {$datasetA->id}",
            ],
            'geoserver_validasi' => [
                'base_url' => rtrim(config('geoserver.base_url'), '/'),
                'workspace' => config('geoserver.workspace'),
                'layer' => config('geoserver.layer_validasi'),
                'layer_qualified' => config('geoserver.workspace').':'.config('geoserver.layer_validasi'),
                'cql_dataset' => "dataset_id = {$datasetB->id}",
            ],
            'wilayah_sama' => $this->wilayahSama($datasetA->wilayah, $datasetB->wilayah),
            // Ambang IoU yang benar-benar dipakai untuk fallback geometry di
            // perbandingan ini -- supaya frontend bisa tampilkan "cocok
            // berdasarkan lokasi (irisan >= X%)" dengan angka yang akurat,
            // bukan angka default yang di-hardcode di UI.
            'ambang_geometri' => $ambangIou,
            'ringkasan' => [
                'total_anomali_a' => $totalA,
                'total_anomali_b' => $totalB,
                'tumpang_tindih' => $tumpangTindih,
                'unik_a' => $unikA,
                'unik_b' => $unikB,
                'sehat_keduanya' => $sehatKeduanya,
                'terlewat_plugin' => $terlewatPlugin,
                'persentase_kesesuaian' => $persentaseKesesuaian,
                // Versi khusus anomali saja (tidak menghitung sehat_keduanya) --
                // lihat perhitungan di atas untuk kenapa penyebutnya termasuk
                // terlewat_plugin, bukan cuma tumpang_tindih+unik_a+unik_b.
                'persentase_kesesuaian_anomali' => $persentaseKesesuaianAnomali,
            ],
            'jumlah_per_tab' => [
                'tumpang_tindih' => $tumpangTindih,
                'unik_a' => $unikA,
                'unik_b' => $unikB,
                'sehat_keduanya' => $sehatKeduanya,
                'terlewat_plugin' => $terlewatPlugin,
            ],
            'peta' => ['titik_a' => $titikA, 'titik_b' => $titikB],
            'data' => $dataHalaman,
            'meta' => [
                'current_page' => $halaman,
                'per_page' => $perPage,
                'total' => $totalHasil,
                'last_page' => max(1, (int) ceil($totalHasil / max(1, $perPage))),
            ],
        ]);
    }

    /**
     * Bentuk satu baris tabel "Perbandingan Detail Anomali" dari fitur A dan/atau B (salah satu boleh null).
     *
     * @param  string|null  $cocokVia  'nib' kalau pasangan A/B ditemukan lewat kecocokan NIB (pasti),
     *                                  'geometry' kalau ditemukan lewat overlap lokasi karena NIB kosong/tidak
     *                                  ketemu (perlu ditinjau petugas), atau null kalau baris ini tidak
     *                                  punya pasangan sama sekali (unik_a/unik_b/sehat_keduanya tanpa B).
     */
    private function buatBaris(string $status, $a, $b, ?string $cocokVia = null): array
    {
        $luasA = $a->luas_peta ?? $a->luas_tertulis ?? null;
        $luasB = $b->luas_peta ?? $b->luas_tertulis ?? null;
        $selisih = ($luasA !== null && $luasB !== null) ? round($luasA - $luasB, 2) : null;
        $persen = ($selisih !== null && $luasA > 0) ? round((abs($selisih) / $luasA) * 100, 2) : null;

        $labelA = array_map(fn ($k) => ShpFeature::LABEL_JENIS_ANOMALI[$k] ?? $k, $a->jenis_anomali ?? []);
        $labelB = array_map(fn ($k) => ShpFeature::LABEL_JENIS_ANOMALI[$k] ?? $k, $b->jenis_anomali ?? []);
        $jenisGabungan = array_values(array_unique(array_merge($labelA, $labelB)));

        // Status "anomali" yang sama di A & B TIDAK berarti jenis anomalinya
        // sama juga (mis. A = overlap_gap, B = bidang_tdk_tepat tetap saja
        // masuk kategori 'tumpang_tindih' karena keduanya sama-sama anomali).
        // `jenis_cocok` menjawab pertanyaan yang berbeda itu secara eksplisit,
        // supaya frontend bisa menandai "jenis sama" vs "jenis berbeda" alih-
        // alih menyamaratakan semua baris tumpang_tindih.
        $jenisA = $a->jenis_anomali ?? [];
        $jenisB = $b->jenis_anomali ?? [];
        $jenisCocok = ($jenisA && $jenisB) ? (count(array_intersect($jenisA, $jenisB)) > 0) : null;

        return [
            'status' => $status,
            // 'nib' = pasangan A/B pasti (NIB sama persis). 'geometry' = pasangan
            // ditemukan lewat overlap lokasi karena NIB kosong/tidak cocok --
            // tandai di UI sebagai "cocok berdasarkan lokasi, mohon ditinjau",
            // beda dari match NIB yang sudah pasti. null = tidak ada pasangan
            // sama sekali (baris unik_a/unik_b, atau sehat_keduanya tanpa B).
            'cocok_via' => $cocokVia,
            'jenis_cocok' => $jenisCocok,
            'id_anomali_a' => $a ? 'A-'.str_pad((string) $a->id, 4, '0', STR_PAD_LEFT) : null,
            'id_anomali_b' => $b ? 'B-'.str_pad((string) $b->id, 4, '0', STR_PAD_LEFT) : null,
            // ID mentah (bukan label "A-0001") + dataset_id masing-masing sisi —
            // dipakai frontend merakit CQL_FILTER "id = ..." saat menyorot lokasi
            // baris ini secara spesifik di peta lewat WMS (lihat drawer detail
            // "Info Anomali" di Validator.jsx).
            'raw_id_a' => $a?->id,
            'raw_id_b' => $b?->id,
            'status_anomali_a' => $a?->status_anomali,
            'status_anomali_b' => $b?->status_anomali,
            'nib' => $a->nib ?? $b->nib ?? null,
            'kelurahan' => $a->kelurahan ?? $b->kelurahan ?? null,
            'kecamatan' => $a->kecamatan ?? $b->kecamatan ?? null,
            'lokasi' => trim(implode(', ', array_filter([$a->kelurahan ?? $b->kelurahan, $a->kecamatan ?? $b->kecamatan])), ', ') ?: '-',
            'luas_a' => $a ? ($a->luas_peta ?? $a->luas_tertulis) : null,
            'luas_b' => $b ? ($b->luas_peta ?? $b->luas_tertulis) : null,
            'selisih_luas' => $selisih,
            'perbedaan_persen' => $persen,
            'jenis_anomali_a' => $a->jenis_anomali ?? [],
            'jenis_anomali_b' => $b->jenis_anomali ?? [],
            'jenis_anomali_label' => $jenisGabungan,
            'tingkat_keparahan' => $a->tingkat_keparahan ?? $b->tingkat_keparahan ?? 'tidak_ada',
            'center_lat' => (float) ($a->center_lat ?? $b->center_lat ?? 0) ?: null,
            'center_lng' => (float) ($a->center_lng ?? $b->center_lng ?? 0) ?: null,
        ];
    }

    /**
     * Cocokkan fitur yang GAGAL dapat pasangan lewat NIB (kosong atau tidak
     * ditemukan) menggunakan overlap geometry asli (kolom PostGIS `geom`,
     * MultiPolygon 4326) — dipanggil HANYA untuk baris yang sudah gagal di
     * pencocokan NIB, bukan pengganti join NIB yang sudah murah.
     *
     * ST_Intersects dijalankan dulu (dipercepat GiST index
     * shp_features_geom_gist / shp_features_validasi_geom_gist) supaya
     * PostGIS baru menghitung ST_Intersection/ST_Union (lebih berat) pada
     * pasangan yang memang sudah pasti bersinggungan — bukan brute-force
     * seluruh kandidat A x seluruh kandidat B.
     *
     * Kecocokan diukur pakai IoU (Intersection over Union): luas irisan
     * dibagi luas gabungan kedua polygon. Dipilih greedy: pasangan dengan
     * IoU tertinggi diprioritaskan lebih dulu, dan satu id di salah satu
     * sisi hanya boleh dipakai untuk SATU pasangan (supaya bidang yang sama
     * tidak "dobel-pakai" untuk dua baris berbeda). Ini pendekatan greedy,
     * bukan optimal-assignment global — cukup akurat untuk kasus nyata
     * (bidang bertetangga jarang overlap signifikan satu sama lain) dan jauh
     * lebih murah dibanding hitung matching optimal (Hungarian, dst).
     *
     * @param  \Illuminate\Support\Collection  $kandidatA  fitur ShpFeature (tabel A) yang belum dapat pasangan NIB
     * @param  \Illuminate\Support\Collection  $kandidatB  fitur ShpFeatureValidasi (tabel B) yang belum dapat pasangan NIB
     * @return array<int,int> peta [id_a => id_b] hasil pencocokan
     */
    private function cocokkanGeometri($kandidatA, $kandidatB, float $ambangIou): array
    {
        $idsA = $kandidatA->pluck('id')->all();
        $idsB = $kandidatB->pluck('id')->all();

        if (empty($idsA) || empty($idsB)) {
            return [];
        }

        $pasangan = DB::table('shp_features as a')
            ->join('shp_features_validasi as b', function ($join) {
                $join->whereRaw('ST_Intersects(a.geom, b.geom)');
            })
            ->whereIn('a.id', $idsA)
            ->whereIn('b.id', $idsB)
            ->whereNotNull('a.geom')
            ->whereNotNull('b.geom')
            ->selectRaw('a.id as a_id, b.id as b_id, (ST_Area(ST_Intersection(a.geom, b.geom)) / NULLIF(ST_Area(ST_Union(a.geom, b.geom)), 0)) as iou')
            ->orderByDesc('iou')
            ->get();

        $aTerpakai = [];
        $bTerpakai = [];
        $hasil = [];

        foreach ($pasangan as $p) {
            // Sudah diurutkan IoU menurun -- begitu ketemu di bawah ambang,
            // sisanya pasti juga di bawah ambang, jadi aman untuk berhenti.
            if ($p->iou === null || (float) $p->iou < $ambangIou) {
                break;
            }
            if (isset($aTerpakai[$p->a_id]) || isset($bTerpakai[$p->b_id])) {
                continue; // salah satu sisi sudah kepakai pasangan lain yang overlap-nya lebih tinggi
            }
            $aTerpakai[$p->a_id] = true;
            $bTerpakai[$p->b_id] = true;
            $hasil[$p->a_id] = $p->b_id;
        }

        return $hasil;
    }

    /** Bandingkan wilayah dua dataset secara longgar (tidak case sensitive, abaikan spasi ganda). */
    private function wilayahSama(?string $a, ?string $b): bool
    {
        $bersih = fn (?string $s) => trim(preg_replace('/\s+/', ' ', mb_strtolower((string) $s)));

        return $a && $b && $bersih($a) === $bersih($b);
    }

    /** Membatasi query dataset ke kantah_id milik user, kecuali user admin (lihat semua) — sama seperti ImporShpController. */
    private function batasiKeKantahSendiri($query, Request $request): void
    {
        $user = $request->user();
        if ($user && ! $user->isAdmin()) {
            $query->where('kantah_id', $user->kantah_id);
        }
    }

    /** Melempar 403 kalau dataset ini bukan milik kantah user yang sedang login (dan user bukan admin). */
    private function tolakJikaBukanKantahSendiri(Request $request, ShpDataset $dataset): void
    {
        $user = $request->user();
        if ($user && ! $user->isAdmin() && $dataset->kantah_id !== $user->kantah_id) {
            abort(403, 'Anda tidak punya akses ke project ini.');
        }
    }
}