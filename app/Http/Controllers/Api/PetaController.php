<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\KabupatenKota;
use App\Models\ShpDataset;
use App\Models\ShpFeature;
use App\Models\ShpFeatureValidasi;
use App\Models\WilayahDesa;
use App\Models\WilayahKecamatan;
use App\Support\AnomaliSldBuilder;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * CATATAN (shp_features_validasi): sejak ada tabel KEMBAR
 * `shp_features_validasi` (data hasil impor user ber-type "validator", lihat
 * migrasi create_shp_features_validasi_table & model ShpFeatureValidasi),
 * seluruh method di controller ini SENGAJA membaca dari KEDUA tabel
 * (`shp_features` milik checker + `shp_features_validasi` milik validator)
 * lewat helper modelClasses() di bawah — supaya bidang tanah hasil impor
 * validator ikut tampil di tabel/pencarian & ringkasan peta admin, bukan
 * cuma hasil checker. Rendering RASTER-nya sendiri (WMS) tetap dua layer
 * GeoServer terpisah (lihat config('geoserver.layer')/('geoserver.layer_validasi')
 * & method layers() di bawah) — bukan digabung, supaya frontend tetap bisa
 * menyalakan/mematikan tampilan checker vs validator secara independen.
 */
class PetaController extends Controller
{
    /**
     * Kelas Model checker & validator, dengan key yang dipakai konsisten di
     * seluruh response JSON controller ini (field `sumber` pada tiap baris
     * atribut bidang) — satu sumber kebenaran dipakai bidang(), extent(),
     * fiturSatuan(), show(), dan ringkasanProject() di bawah.
     */
    private function modelClasses(): array
    {
        return [
            'checker' => ShpFeature::class,
            'validator' => ShpFeatureValidasi::class,
        ];
    }

    /**
     * Sub-set modelClasses() yang BOLEH dilihat user saat ini, berdasarkan
     * TIPE user-nya sendiri (kolom `type` pada tabel users, nilai persis
     * 'checker' atau 'validator' — sama dengan key modelClasses() di atas).
     * PENTING: ini atribut USER, BUKAN atribut kantah — `kantah_id` cuma
     * penanda wilayah kerja/isolasi data (lihat terapkanFilterUmum()), dan
     * satu kantah yang sama bisa punya user bertipe checker maupun validator.
     *
     * Ini mengganti perilaku lama yang SELALU membaca kedua tabel
     * (shp_features + shp_features_validasi) apa adanya di semua method
     * (bidang(), extent(), fiturSatuan(), show(), ringkasanProject(),
     * layers()) — sekarang user bertipe "checker" HANYA melihat
     * shp_features, dan user bertipe "validator" HANYA melihat
     * shp_features_validasi, baik di tabel/pencarian MAUPUN di layer WMS.
     *
     * Admin (role='admin', atau user yang kolom `type`-nya kosong/'admin')
     * tetap melihat KEDUA tabel — fallback ke perilaku lama.
     *
     * ASUMSI: kolom `type` ada langsung di tabel users ($user->type — lihat
     * App\Models\User::isChecker()/isValidator(), nilai 'checker'/'validator'
     * atau 'admin' untuk yang bukan keduanya).
     */
    private function modelClassesUntukUser($user): array
    {
        $semua = $this->modelClasses();

        if (! $user) {
            return $semua;
        }

        // SENGAJA TIDAK memakai $user->isAdmin()/role di sini. `role` cuma
        // mengatur ISOLASI KANTAH (lihat terapkanFilterUmum(), dataset milik
        // kantah mana yang boleh dilihat) — dimensi TERPISAH dari `type`
        // (checker/validator/admin) yang menentukan tabel bidang tanah mana
        // yang boleh dilihat. Akun dengan role='admin' TAPI type='checker'
        // tetap harus dibatasi ke shp_features saja di sini; sebaliknya juga
        // begitu. Hanya type bernilai 'admin' (atau kosong/null) yang lihat
        // KEDUA tabel.
        $tipeUser = $user->type;

        if ($tipeUser && isset($semua[$tipeUser])) {
            return [$tipeUser => $semua[$tipeUser]];
        }

        // type null ATAU 'admin' -> fallback lihat keduanya.
        return $semua;
    }

    /**
     * Mengembalikan daftar BIDANG TANAH ASLI (hasil impor SHP, tabel
     * shp_features) sebagai ATRIBUT SAJA (TANPA geometry) — dipakai untuk
     * tabel/daftar & pencarian di halaman Peta admin, dipaginasi.
     *
     * PENTING (arsitektur baru): endpoint ini SENGAJA tidak lagi mengembalikan
     * geometry/GeoJSON seperti sebelumnya. Rendering seluruh bidang di peta
     * sekarang dilakukan GeoServer lewat WMS (lihat method layers() di bawah
     * untuk konfigurasinya), dan geometry SATU fitur (mis. saat baris tabel
     * diklik) diambil terpisah lewat WFS langsung dari frontend ke GeoServer
     * (lihat frontend/src/api/geoserver.js) — bukan lewat endpoint ini.
     * Ini menghindari serialisasi geometry untuk ribuan/jutaan baris sekaligus.
     *
     * Cakupan defaultnya seluruh Indonesia; bisa dipersempit lewat filter
     * wilayah administratif berjenjang (provinsi_id -> kabupaten_kota_id ->
     * kecamatan_id -> desa_id), yang mengacu ke tabel referensi
     * wilayah_provinsis/kabupaten_kotas/wilayah_kecamatans/wilayah_desas
     * (BUKAN tabel "provinsis" lama yang dipakai modul kantor BPN publik).
     */
    public function bidang(Request $request): JsonResponse
    {
        // Halaman/limit atribut saja (ringan, tanpa geometry) — default 2000
        // baris cukup untuk tabel & pencarian; naikkan/kirim limit=0 (semua)
        // saat sudah difilter sampai level sempit. Limit ini berlaku untuk
        // TOTAL gabungan checker+validator (bukan 2000 per tabel), supaya
        // perilakunya konsisten dengan sebelum ada tabel validasi.
        $limit = (int) $request->input('limit', 2000);

        $totalFitur = 0;
        $totalAnomali = 0;
        $totalSehat = 0;
        $fitur = collect();

        foreach ($this->modelClassesUntukUser($request->user()) as $sumber => $modelClass) {
            $query = $modelClass::query()->punyaGeometri();

            // Filter wilayah administratif berjenjang: makin spesifik
            // levelnya, makin diprioritaskan (desa > kecamatan > kab/kota >
            // provinsi). terapkanFilterWilayah()/terapkanFilterUmum() ditulis
            // generik terhadap query builder yang dikirim, jadi dipakai ulang
            // apa adanya untuk kedua tabel (skema kolomnya sama persis).
            $this->terapkanFilterWilayah($query, $request);
            $this->terapkanFilterUmum($query, $request);

            // Total anomali & sehat DARI HASIL FILTER SAAT INI (wilayah, jenis
            // anomali, project, kantah, pencarian — semua filter yang sudah
            // diterapkan di atas) — dipakai frontend untuk menampilkan stat
            // card "Total Bidang / Total Anomali / Total Sehat" di halaman
            // Peta admin, gaya yang sama seperti StatCard di Beranda (lihat
            // BerandaController). Dijumlahkan dari KEDUA tabel.
            $totalFitur += (clone $query)->count();
            $totalAnomali += (clone $query)->where('status_anomali', 'anomali')->count();
            $totalSehat += (clone $query)->where('status_anomali', 'sehat')->count();

            // Sisa kuota limit gabungan — kalau tabel checker sudah memenuhi
            // seluruh limit, tabel validator tidak perlu di-query barisnya
            // sama sekali (tetap dihitung untuk total_fitur/anomali/sehat di
            // atas, hanya baris atributnya yang dilewati).
            $sisaLimit = $limit > 0 ? $limit - $fitur->count() : null;
            if ($sisaLimit !== null && $sisaLimit <= 0) {
                continue;
            }
            if ($sisaLimit !== null) {
                $query->limit($sisaLimit);
            }

            // Tandai tiap baris dengan asal tabelnya ('checker'/'validator')
            // — dipakai frontend untuk badge/filter "Sumber Data" di tabel
            // Peta admin, supaya bidang checker & validator untuk NIB yang
            // sama tidak tertukar/dianggap duplikat.
            $baris = $query->get()->map(
                fn ($f) => array_merge($f->toAtributArray(), ['sumber' => $sumber])
            );
            $fitur = $fitur->concat($baris);
        }

        return response()->json([
            'data' => $fitur->values(),
            'total_fitur' => $totalFitur,
            'total_anomali' => $totalAnomali,
            'total_sehat' => $totalSehat,
            'jumlah_ditampilkan' => $fitur->count(),
        ]);
    }

    /**
     * Bounding box (extent) dari seluruh hasil filter saat ini, dipakai
     * frontend untuk fitBounds awal ke cakupan data TANPA perlu mengunduh
     * geometry satu-satu — dihitung langsung oleh PostGIS (ST_Extent) di
     * sisi database, bukan di browser.
     */
    public function extent(Request $request): JsonResponse
    {
        // ST_Extent dihitung TERPISAH per tabel (checker & validator), lalu
        // digabung jadi satu bbox gabungan di PHP (ambil minx/miny terkecil
        // & maxx/maxy terbesar antara keduanya) — supaya fitBounds awal di
        // frontend mencakup bidang dari KEDUA sumber data, bukan cuma checker.
        $bboxGabungan = null;

        foreach ($this->modelClassesUntukUser($request->user()) as $modelClass) {
            $query = $modelClass::query()->punyaGeometri();
            $this->terapkanFilterWilayah($query, $request);
            $this->terapkanFilterUmum($query, $request);

            $row = $query->select(DB::raw('ST_Extent(geom) as bbox'))->first();
            $bbox = $row?->bbox; // format teks: "BOX(minx miny,maxx maxy)"

            if (! $bbox || ! preg_match('/BOX\(([-\d.]+) ([-\d.]+),([-\d.]+) ([-\d.]+)\)/', $bbox, $m)) {
                continue;
            }

            $bboxSisi = [
                'minx' => (float) $m[1], 'miny' => (float) $m[2],
                'maxx' => (float) $m[3], 'maxy' => (float) $m[4],
            ];

            $bboxGabungan = $bboxGabungan === null ? $bboxSisi : [
                'minx' => min($bboxGabungan['minx'], $bboxSisi['minx']),
                'miny' => min($bboxGabungan['miny'], $bboxSisi['miny']),
                'maxx' => max($bboxGabungan['maxx'], $bboxSisi['maxx']),
                'maxy' => max($bboxGabungan['maxy'], $bboxSisi['maxy']),
            ];
        }

        return response()->json(['bbox' => $bboxGabungan]);
    }

    /**
     * Fallback endpoint: satu fitur LENGKAP dengan geometry-nya (GeoJSON),
     * dicari berdasarkan `id` ATAU `nib`. Dipakai frontend HANYA sebagai
     * cadangan bila GeoServer/WFS tidak tersedia — jalur utama untuk
     * highlight+fitBounds satu bidang adalah WFS GetFeature langsung ke
     * GeoServer (lihat frontend/src/api/geoserver.js), karena itu lebih
     * dekat ke sumber data & tidak membebani Laravel.
     */
    public function fiturSatuan(Request $request): JsonResponse
    {
        $request->validate([
            'id' => ['required_without:nib', 'integer'],
            'nib' => ['required_without:id', 'string'],
        ]);

        // Coba tabel checker (shp_features) dulu, baru validator
        // (shp_features_validasi) kalau tidak ketemu — `id` numerik ATAU
        // `nib` bisa mengacu ke baris di salah satu dari kedua tabel, jadi
        // keduanya perlu dicoba sebelum benar-benar 404.
        foreach ($this->modelClassesUntukUser($request->user()) as $modelClass) {
            $query = $modelClass::query()->denganGeometri()->punyaGeometri();
            $fitur = $request->filled('id')
                ? $query->where('id', $request->input('id'))->first()
                : $query->where('nib', $request->input('nib'))->first();

            if ($fitur) {
                return response()->json($fitur->toGeoJsonFeature());
            }
        }

        abort(404);
    }

    /**
     * Detail satu bidang tanah (data asli) berdasarkan NIB — termasuk
     * geometry. Dicari di tabel checker (shp_features) dulu, baru validator
     * (shp_features_validasi) kalau tidak ketemu (lihat catatan fiturSatuan()).
     */
    public function show(Request $request, string $nib): JsonResponse
    {
        foreach ($this->modelClassesUntukUser($request->user()) as $modelClass) {
            $fitur = $modelClass::with('dataset')->denganGeometri()->where('nib', $nib)->first();
            if ($fitur) {
                return response()->json($fitur->toGeoJsonFeature());
            }
        }

        abort(404);
    }

    /**
     * Ringkasan per PROJECT (dataset) untuk tampilan default peta admin:
     * satu titik (pin) per project berisi lokasi pusatnya (rata-rata
     * center_lat/center_lng seluruh fiturnya) + jumlah bidang & anomali —
     * dipakai frontend supaya TIDAK perlu langsung menggambar WMS seluruh
     * Indonesia begitu halaman dibuka (berat), cukup tampilkan pin dulu;
     * WMS baru dimuat setelah pengguna zoom ke satu area atau klik pin ini
     * (lihat kantahScopeDatasetIds pada layers() untuk pola isolasi yang sama).
     *
     * Ikut isolasi per kantah: user role "kantah" hanya melihat pin
     * project miliknya sendiri; role "admin" melihat pin seluruh project.
     */
    public function ringkasanProject(Request $request): JsonResponse
    {
        $user = $request->user();

        // Dihitung TERPISAH per tabel (checker & validator) lalu digabung per
        // dataset_id di PHP — bukan JOIN gabungan satu query, supaya:
        //  - jumlah_fitur/jumlah_anomali per project = total DUA tabel
        //    (dijumlahkan, bukan salah satu menimpa yang lain).
        //  - titik (lat/lng) pin project = rata-rata SEMUA fitur dari kedua
        //    tabel (dihitung dari SUM/COUNT gabungan, bukan rata-rata dari
        //    rata-rata, supaya proyek dengan lebih banyak fitur di satu
        //    tabel tetap punya bobot yang sesuai).
        $gabungan = [];

        foreach ($this->modelClassesUntukUser($user) as $modelClass) {
            $table = (new $modelClass)->getTable();

            $query = ShpDataset::query()
                ->select('shp_datasets.id', 'shp_datasets.kode', 'shp_datasets.nama', 'shp_datasets.wilayah')
                ->selectRaw("SUM({$table}.center_lat) as lat_sum")
                ->selectRaw("SUM({$table}.center_lng) as lng_sum")
                ->selectRaw("COUNT({$table}.id) as jumlah_fitur")
                ->selectRaw("SUM(CASE WHEN {$table}.status_anomali = 'anomali' THEN 1 ELSE 0 END) as jumlah_anomali")
                ->join($table, "{$table}.dataset_id", '=', 'shp_datasets.id')
                ->whereNotNull("{$table}.center_lat")
                ->whereNotNull("{$table}.center_lng")
                ->groupBy('shp_datasets.id', 'shp_datasets.kode', 'shp_datasets.nama', 'shp_datasets.wilayah');

            // Isolasi per kantah — pola yang sama dengan terapkanFilterUmum()/layers().
            if ($user && ! $user->isAdmin()) {
                $query->where('shp_datasets.kantah_id', $user->kantah_id);
            }

            foreach ($query->get() as $row) {
                $id = $row->id;
                $gabungan[$id] ??= [
                    'id' => $row->id, 'kode' => $row->kode, 'nama' => $row->nama, 'wilayah' => $row->wilayah,
                    'lat_sum' => 0.0, 'lng_sum' => 0.0, 'jumlah_titik' => 0,
                    'jumlah_fitur' => 0, 'jumlah_anomali' => 0,
                ];
                $gabungan[$id]['lat_sum'] += (float) $row->lat_sum;
                $gabungan[$id]['lng_sum'] += (float) $row->lng_sum;
                $gabungan[$id]['jumlah_titik'] += (int) $row->jumlah_fitur;
                $gabungan[$id]['jumlah_fitur'] += (int) $row->jumlah_fitur;
                $gabungan[$id]['jumlah_anomali'] += (int) $row->jumlah_anomali;
            }
        }

        $projects = collect($gabungan)->map(fn ($row) => [
            'dataset_id' => $row['id'],
            'kode' => $row['kode'],
            'nama' => $row['nama'],
            'wilayah' => $row['wilayah'],
            'lat' => $row['jumlah_titik'] > 0 ? $row['lat_sum'] / $row['jumlah_titik'] : null,
            'lng' => $row['jumlah_titik'] > 0 ? $row['lng_sum'] / $row['jumlah_titik'] : null,
            'jumlah_fitur' => $row['jumlah_fitur'],
            'jumlah_anomali' => $row['jumlah_anomali'],
        ])->values();

        return response()->json(['data' => $projects]);
    }

    /**
     * Konfigurasi layer peta: layer dasar & legenda (seperti sebelumnya),
     * DITAMBAH konfigurasi koneksi GeoServer (WMS/WFS) untuk layer bidang
     * tanah (shp_features) — satu sumber kebenaran di backend supaya
     * frontend tidak perlu meng-hardcode URL/workspace/layer GeoServer.
     */
    public function layers(Request $request): JsonResponse
    {
        // Isolasi per kantah UNTUK LAYER PETA (WMS): karena GeoServer membaca
        // langsung dari Postgres (bukan lewat query Eloquent Laravel), scoping
        // kantah di terapkanFilterUmum() TIDAK otomatis berlaku ke tile WMS —
        // makanya daftar dataset_id yang BOLEH dilihat user (kalau bukan admin)
        // dikirim ke sini, supaya frontend bisa merakit CQL_FILTER
        // "dataset_id IN (...)" sendiri sebelum memanggil WMSTileLayer.
        // null = tidak dibatasi (admin, lihat semua kantah).
        $user = $request->user();
        $datasetIdsDiizinkan = ($user && ! $user->isAdmin())
            ? ShpDataset::where('kantah_id', $user->kantah_id)->pluck('id')->all()
            : null;

        // Wilayah kerja DEFAULT kantah user (kalau bukan admin) — dipakai
        // frontend untuk mengunci filter Provinsi/Kabupaten-Kota di halaman
        // Peta admin otomatis ke wilayah kantah-nya sendiri, TANPA perlu
        // pengguna memilih provinsi manual (lihat Kantah::provinsi()/
        // kabupatenKota() & KantahUserSeeder). null = admin (tetap pilih
        // wilayah nasional secara manual seperti sebelumnya), atau kantah
        // yang wilayah defaultnya belum diisi (fallback ke perilaku lama).
        $wilayahDefault = null;
        if ($user && ! $user->isAdmin() && $user->kantah?->kabupaten_kota_id) {
            $kantah = $user->kantah->loadMissing(['provinsi', 'kabupatenKota']);
            $wilayahDefault = [
                'provinsi_id' => $kantah->provinsi_id,
                'nama_provinsi' => $kantah->provinsi?->nama,
                'kabupaten_kota_id' => $kantah->kabupaten_kota_id,
                'nama_kabupaten_kota' => $kantah->kabupatenKota?->nama,
            ];
        }

        // Jumlah bidang per jenis anomali — dihitung LANGSUNG dari data
        // shp_features saat ini (bukan angka statis), jadi otomatis mengikuti
        // berapa pun jumlah project/dataset yang sudah diimpor: makin banyak
        // project makin banyak bidang yang ikut terhitung, tanpa perlu
        // konfigurasi ulang. Ikut ter-isolasi per kantah untuk user non-admin
        // (pola sama seperti terapkanFilterUmum()).
        //
        // Kalau frontend sedang memfilter ke SATU project tertentu (dataset_id
        // di query, lihat datasetIdFilter/pilihProjectDariPin di halaman Peta
        // admin), angka jumlah_bidang di sini HANYA dihitung dari project itu
        // saja — bukan dari seluruh project — supaya panel "Jenis Anomali"
        // selalu menunjukkan angka yang sesuai dengan apa yang sedang dilihat
        // pengguna di peta. Kalau tidak ada dataset_id (mode "Semua Project"),
        // tetap dihitung dari semua project seperti sebelumnya.
        $datasetIdDipilih = $request->integer('dataset_id') ?: null;

        // Kategori (jenis) anomali yang SEDANG dipilih user di kartu
        // "Distribusi 7 Kategori Anomali" (lihat AnomaliBarChart & Dashboard.jsx
        // di frontend, klik salah satu bar/dropdown -> apiGetPetaLayers(datasetId,
        // kategori)). Kalau diisi, sld_body di bawah HANYA berisi warna kategori
        // ini (lihat AnomaliSldBuilder::build()) — SEBELUMNYA parameter ini tidak
        // pernah dibaca di sini sama sekali, jadi klik kategori di dashboard cuma
        // menyaring bidang mana yang tampil (lewat CQL_FILTER di frontend), TAPI
        // warnanya tetap warna gabungan default (tidak pernah berubah ikut warna
        // kategori yang diklik).
        $kategoriTerpilih = $request->filled('kategori') ? $request->input('kategori') : null;

        // Tabel checker/validator mana yang BOLEH dilihat user saat ini —
        // user bertipe "checker" hanya shp_features, user bertipe "validator"
        // hanya shp_features_validasi, admin/user tanpa type tetap dua-duanya
        // (lihat modelClassesUntukUser()). Dipakai untuk jumlahBidangPerJenis
        // DI BAWAH, dan untuk menentukan config GeoServer mana yang dikirim
        // ke frontend (field 'geoserver'/'geoserver_validasi' di response).
        $modelClassesUser = $this->modelClassesUntukUser($user);
        $tampilkanChecker = array_key_exists('checker', $modelClassesUser);
        $tampilkanValidator = array_key_exists('validator', $modelClassesUser);

        // Query per jenis anomali dijalankan ke tabel yang diizinkan saja
        // (lihat $modelClassesUser di atas) lalu dijumlahkan, supaya badge
        // angka di panel Layer tidak ikut menghitung tabel yang memang tidak
        // boleh dilihat user ini.
        $buatQueryFitur = function (string $modelClass) use ($request, $user, $datasetIdDipilih) {
            $q = $modelClass::query()->punyaGeometri();
            if ($user && ! $user->isAdmin()) {
                $q->whereHas('dataset', fn ($qq) => $qq->where('kantah_id', $user->kantah_id));
            }
            if ($datasetIdDipilih) {
                $q->where('dataset_id', $datasetIdDipilih);
            }

            return $q;
        };

        $jumlahBidangPerJenis = collect(ShpFeature::KOLOM_JENIS_ANOMALI)
            ->map(function ($kolom) use ($buatQueryFitur, $modelClassesUser) {
                $jumlah = 0;
                foreach ($modelClassesUser as $modelClass) {
                    $jumlah += $buatQueryFitur($modelClass)->where($kolom, true)->count();
                }

                return $jumlah;
            });

        $jumlahProject = ShpDataset::when(
            $user && ! $user->isAdmin(),
            fn ($q) => $q->where('kantah_id', $user->kantah_id)
        )->when(
            $datasetIdDipilih,
            fn ($q) => $q->where('id', $datasetIdDipilih)
        )->count();

        return response()->json([
            'layer_dasar' => [
                ['key' => 'bidang_tanah', 'label' => 'Bidang Tanah', 'default' => true],
                ['key' => 'batas_administrasi', 'label' => 'Batas Administrasi', 'default' => true],
                ['key' => 'jalan', 'label' => 'Jalan', 'default' => true],
                ['key' => 'sungai', 'label' => 'Sungai', 'default' => true],
                ['key' => 'bangunan', 'label' => 'Bangunan', 'default' => false],
                ['key' => 'orthophoto', 'label' => 'Orthophoto 2024', 'default' => true],
                ['key' => 'tutupan_lahan', 'label' => 'Tutupan Lahan', 'default' => false],
                ['key' => 'kontur', 'label' => 'Kontur', 'default' => false],
            ],
            'legend' => [
                ['key' => 'tinggi', 'label' => 'Prioritas Tinggi', 'warna' => '#E53935'],
                ['key' => 'sedang', 'label' => 'Prioritas Sedang', 'warna' => '#FB8C00'],
                // Indikator "Sehat" — bidang yang TIDAK terdeteksi anomali sama
                // sekali (status_anomali = 'sehat'), lihat catatan di
                // terapkanFilterUmum() untuk kenapa ini bukan bagian dari
                // tingkat_keparahan.
                ['key' => 'sehat', 'label' => 'Sehat', 'warna' => '#43A047'],
                ['key' => 'belum_diperiksa', 'label' => 'Belum Diperiksa', 'warna' => '#9E9E9E'],
            ],
            // Daftar kode+label jenis anomali (satu sumber kebenaran, sama persis
            // dengan ShpFeature::LABEL_JENIS_ANOMALI) — dikonsumsi checkbox filter
            // "Jenis Anomali" di halaman Peta admin (lihat GET /peta/bidang?jenis[]=...).
            // `kolom`: nama kolom boolean scalar-nya di shp_features (lihat
            // ShpFeature::KOLOM_JENIS_ANOMALI) — dipakai frontend merakit
            // CQL_FILTER WMS langsung (mis. "anomali_overlap_gap = true"),
            // TANPA perlu daftar ID (yang sebelumnya gagal untuk kategori
            // dengan hasil banyak, mis. Overlap-gap).
            // `jumlah_bidang`: jumlah bidang tanah untuk jenis anomali ini SAAT
            // INI (lihat $jumlahBidangPerJenis di atas) — otomatis naik/turun
            // mengikuti jumlah project yang sudah diimpor, dipakai frontend
            // untuk menampilkan badge angka di sebelah tiap checkbox jenis
            // anomali pada panel Layer (lihat halaman Peta admin).
            'jenis_anomali' => collect(ShpFeature::LABEL_JENIS_ANOMALI)
                ->map(fn ($label, $kode) => [
                    'kode' => $kode,
                    'label' => $label,
                    'kolom' => ShpFeature::KOLOM_JENIS_ANOMALI[$kode] ?? null,
                    'jumlah_bidang' => $jumlahBidangPerJenis[$kode] ?? 0,
                ])
                ->values(),
            // Total jumlah project (dataset) yang menjadi sumber angka
            // jumlah_bidang di atas — ditampilkan sebagai konteks ("dihitung
            // dari sekian project") di panel Layer.
            'jumlah_project' => $jumlahProject,
            // Wilayah kerja default kantah (lihat komentar $wilayahDefault di
            // atas) — null untuk admin.
            'wilayah_default' => $wilayahDefault,
            // Echo balik kategori (`?kategori=`) yang diminta pada request INI —
            // BUKAN cuma informasi, tapi PENANDA SINKRONISASI untuk frontend.
            // Dashboard.jsx menyimpan seluruh response ini sebagai state `layers`
            // (termasuk `sld_body` di 'geoserver' di bawah, yang sudah dibangun
            // KHUSUS untuk $kategoriTerpilih). Karena request ini async (fetch ke
            // sini butuh waktu), frontend BUTUH cara memastikan `sld_body` yang lagi
            // dipakai memang sudah "milik" kategori yang SEDANG dipilih user saat
            // ini — bukan sisa response dari kategori sebelumnya yang responsnya
            // baru datang belakangan. Tanpa field ini, frontend gampang menghitung
            // CQL_FILTER (penyaring bidang mana yang tampil) dari kategori yang
            // BARU diklik, padahal sld_body (pewarnanya) masih dari kategori LAMA
            // -> bidang yang baru difilter itu tidak match rule SLD lama manapun,
            // sehingga sempat tergambar HIJAU (fallback ElseFilter/ruleSehat) dulu
            // sebelum sld_body baru datang & warnanya "loncat" ke warna yang benar.
            'kategori_terpilih' => $kategoriTerpilih,
            // Dikonsumsi oleh frontend/src/api/geoserver.js untuk membangun
            // URL WMS (WMSTileLayer) & WFS (GetFeature/GetFeatureInfo).
            // Config layer checker (shp_features) HANYA dikirim kalau tipe
            // kantah user memang boleh melihatnya ($tampilkanChecker di atas)
            // — null kalau tidak, supaya frontend TIDAK merender WMS layer
            // checker sama sekali untuk kantah bertipe "validator".
            'geoserver' => ! $tampilkanChecker ? null : [
                'base_url' => rtrim(config('geoserver.base_url'), '/'),
                'workspace' => config('geoserver.workspace'),
                'layer' => config('geoserver.layer'),
                // Nama lengkap "workspace:layer", format yang dipakai GeoServer
                // pada parameter LAYERS/TYPENAME WMS & WFS.
                'layer_qualified' => config('geoserver.workspace').':'.config('geoserver.layer'),
                // SLD dinamis (warna per 7 jenis anomali, lihat
                // App\Support\AnomaliSldBuilder) — dikirim ke frontend supaya
                // buildWmsLayerProps() (resources/js/api/geoserver.js)
                // menyisipkannya sebagai parameter WMS `sld_body`. SEBELUMNYA
                // endpoint ini tidak pernah mengirim field ini sama sekali,
                // jadi peta di halaman Beranda & Peta admin (yang mengambil
                // config dari SINI, bukan dari ImporShpController::show())
                // selalu memakai default style bawaan GeoServer (tampak hitam
                // solid, bukan warna per jenis anomali).
                'sld_body' => AnomaliSldBuilder::build(config('geoserver.layer'), $kategoriTerpilih),
            ],
            // Konfigurasi layer KEDUA (data validator, tabel
            // shp_features_validasi) — bentuknya SENGAJA sama persis dengan
            // 'geoserver' di atas (base_url & workspace sama, cuma nama layer
            // yang beda, lihat catatan di config/geoserver.php) supaya
            // frontend bisa memakai buildWmsLayerProps() yang sama dari
            // resources/js/api/geoserver.js untuk merakit <WMSTileLayer>.
            // Untuk ADMIN (atau kantah tanpa tipe) tetap dikirim DUA-DUANYA
            // supaya checker & validator ditampilkan berdampingan seperti
            // sebelumnya. Untuk kantah bertipe TERTENTU, HANYA config
            // tipenya sendiri yang dikirim (yang lain null) — supaya peta
            // hanya menampilkan data sesuai tipe kantahnya, bukan seluruhnya.
            'geoserver_validasi' => ! $tampilkanValidator ? null : [
                'base_url' => rtrim(config('geoserver.base_url'), '/'),
                'workspace' => config('geoserver.workspace'),
                'layer' => config('geoserver.layer_validasi'),
                'layer_qualified' => config('geoserver.workspace').':'.config('geoserver.layer_validasi'),
                'sld_body' => AnomaliSldBuilder::build(config('geoserver.layer_validasi'), $kategoriTerpilih),
            ],
            // Dipakai frontend merakit CQL_FILTER "dataset_id IN (...)" pada WMS
            // supaya user role "kantah" TIDAK melihat bidang tanah milik kantah
            // lain di peta (lihat komentar di atas). null = admin, tidak dibatasi.
            'kantah_scope_dataset_ids' => $datasetIdsDiizinkan,
        ]);
    }

    /**
     * Menerapkan filter wilayah administratif berjenjang (desa > kecamatan >
     * kabupaten/kota > provinsi) ke query — diekstrak dari bidang() supaya
     * bisa dipakai ulang oleh extent().
     */
    private function terapkanFilterWilayah($query, Request $request): void
    {
        $namaKecamatan = null;
        $namaKelurahan = null;
        $namaKecamatanList = [];

        if ($request->filled('desa_id')) {
            $desa = WilayahDesa::find($request->input('desa_id'));
            $namaKelurahan = $desa?->nama;
        }

        if ($request->filled('kecamatan_id')) {
            $kec = WilayahKecamatan::find($request->input('kecamatan_id'));
            $namaKecamatan = $kec?->nama;
        } elseif ($request->filled('kabupaten_kota_id')) {
            $namaKecamatanList = WilayahKecamatan::where('kabupaten_kota_id', $request->input('kabupaten_kota_id'))
                ->pluck('nama')->all();
        } elseif ($request->filled('provinsi_id')) {
            $kabupatenIds = KabupatenKota::where('provinsi_id', $request->input('provinsi_id'))->pluck('id');
            $namaKecamatanList = WilayahKecamatan::whereIn('kabupaten_kota_id', $kabupatenIds)
                ->pluck('nama')->all();
        }

        if ($namaKelurahan) {
            $query->whereRaw('LOWER(kelurahan) = ?', [Str::lower($namaKelurahan)]);
        } elseif ($namaKecamatan) {
            $query->whereRaw('LOWER(kecamatan) = ?', [Str::lower($namaKecamatan)]);
        } elseif (! empty($namaKecamatanList)) {
            $query->where(function ($q) use ($namaKecamatanList) {
                foreach ($namaKecamatanList as $i => $nama) {
                    $method = $i === 0 ? 'whereRaw' : 'orWhereRaw';
                    $q->{$method}('LOWER(kecamatan) = ?', [Str::lower($nama)]);
                }
            });
        }
    }

    /** Filter umum (dataset, status, tingkat, pencarian teks) — dipakai bidang() & extent(). */
    private function terapkanFilterUmum($query, Request $request): void
    {
        if ($request->filled('dataset')) {
            $query->whereHas('dataset', fn ($q) => $q->where('kode', $request->input('dataset')));
        }

        // Dipakai link "Buka di Peta WebGIS" dari halaman Impor Data (tahu
        // dataset_id numerik-nya langsung, tanpa perlu tahu kode-nya).
        if ($request->filled('dataset_id')) {
            $query->where('dataset_id', $request->integer('dataset_id'));
        }

        // Isolasi per kantah: user role "kantah" hanya melihat bidang tanah dari
        // project (dataset) milik kantah-nya sendiri; role "admin" melihat semua.
        $user = $request->user();
        if ($user && ! $user->isAdmin()) {
            $query->whereHas('dataset', fn ($q) => $q->where('kantah_id', $user->kantah_id));
        }

        // Filter "Prioritas" (dropdown di halaman Peta admin): tingkat_keparahan
        // ('tinggi'/'sedang'/'rendah') DAN/ATAU status_anomali='sehat' (indikator
        // "Sehat" — bidang TANPA anomali sama sekali, kolom tingkat_keparahan-nya
        // bernilai 'tidak_ada', BUKAN 'sehat', jadi harus dicek lewat status_anomali,
        // bukan disamakan ke tingkat_keparahan). Digabung pakai OR di dalam SATU
        // grup where supaya kalau pengguna mencentang keduanya sekaligus (mis.
        // "Prioritas Tinggi" + "Sehat"), hasilnya union dari keduanya — bukan AND
        // (yang mustahil dipenuhi satu baris yang sama sekaligus).
        if ($request->filled('status') || $request->filled('tingkat')) {
            $query->where(function ($q) use ($request) {
                if ($request->filled('status')) {
                    $q->orWhere('status_anomali', $request->input('status'));
                }
                if ($request->filled('tingkat')) {
                    $q->orWhereIn('tingkat_keparahan', (array) $request->input('tingkat'));
                }
            });
        }

        // Filter jenis anomali (checkbox multi-pilih di halaman Peta): satu
        // bidang bisa punya lebih dari satu jenis sekaligus, jadi semantik OR
        // — bidang ditampilkan kalau punya SALAH SATU dari jenis yang
        // dicentang. Memakai kolom boolean (ShpFeature::KOLOM_JENIS_ANOMALI),
        // BUKAN whereJsonContains ke kolom `jenis_anomali` — kolom boolean
        // sudah terindeks & satu sumber kebenaran yang sama dipakai CQL_FILTER
        // WMS di peta, supaya tabel/pencarian dan peta selalu konsisten.
        if ($request->filled('jenis')) {
            $jenisList = array_values(array_filter((array) $request->input('jenis')));
            $kolomList = array_values(array_filter(array_map(
                fn ($kode) => ShpFeature::KOLOM_JENIS_ANOMALI[$kode] ?? null,
                $jenisList
            )));
            if (! empty($kolomList)) {
                $query->where(function ($q) use ($kolomList) {
                    foreach ($kolomList as $i => $kolom) {
                        $method = $i === 0 ? 'where' : 'orWhere';
                        $q->{$method}($kolom, true);
                    }
                });
            }
        }

       if ($request->filled('search')) {
    $s = trim($request->input('search'));

    $query->where(function ($q) use ($s) {
        $q->where('nib', 'ILIKE', "%{$s}%")
          ->orWhere('kelurahan', 'ILIKE', "%{$s}%")
          ->orWhere('kecamatan', 'ILIKE', "%{$s}%");
    });
}
    }
}