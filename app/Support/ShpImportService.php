<?php

namespace App\Support;

use App\Models\ShpDataset;
use App\Models\ShpFeature;
use App\Models\ShpFeatureValidasi;
use App\Models\ShpUpload;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use RuntimeException;
use Shapefile\Shapefile;
use Shapefile\ShapefileReader;
use ZipArchive;

/**
 * Menangani satu siklus upload SHP:
 *  1. Menyimpan file .zip ASLI ke storage (agar bisa didownload ulang).
 *  2. Mengekstrak zip ke folder sementara & mencari file .shp/.dbf/.shx/.prj.
 *  3. Membaca setiap fitur dengan pustaka gasparesganga/php-shapefile
 *     (composer require gasparesganga/php-shapefile) lalu memetakan atribut
 *     KKP/BPN (KODEWILAYA, KECAMATAN, LUASTERTUL, LUASPETA, dst) ke kolom
 *     tabel shp_features.
 *  4. Menjalankan deteksi anomali sederhana (selisih luas tertulis vs peta)
 *     dan menyimpan hasilnya per baris.
 *  5. Memperbarui ringkasan pada shp_datasets & shp_uploads.
 *
 * Catatan proyeksi: jika .prj menunjukkan sistem koordinat proyeksi Transverse
 * Mercator (mis. TM-3 zone yang umum dipakai BPN, atau UTM) — bukan EPSG:4326/
 * WGS84 — koordinat otomatis ditransformasi balik ke WGS84 (lon/lat derajat)
 * lewat PrjTransformer sebelum disimpan, agar geometry cocok ditampilkan di
 * Leaflet dan center_lat/center_lng tidak overflow. Proyeksi non-Transverse-
 * Mercator (jarang dipakai untuk data SHP BPN) belum ditangani; koordinatnya
 * akan dibiarkan apa adanya.
 */
class ShpImportService
{
    private const UKURAN_CHUNK = 500;      // jumlah baris per batch insert saat streaming
    private const AMBANG_TINGGI = 10.0;   // selisih% >= ini => tinggi
    private const AMBANG_SEDANG = 5.0;    // selisih% >= ini => sedang
    private const AMBANG_RENDAH = 1.5;    // selisih% >= ini => rendah

    /**
     * `tipe_data` ('checker'|'validator', lihat User::isChecker()/isValidator())
     * -> Model Eloquent yang jadi TUJUAN INSERT baris hasil impor. Ini SATU-
     * SATUNYA titik yang menentukan bidang tanah disimpan ke shp_features
     * ATAU shp_features_validasi — bukan flag/kolom di dalam satu tabel yang
     * sama, supaya data checker & validator untuk project yang sama benar-
     * benar terpisah tabelnya (lihat migrasi create_shp_features_validasi_table).
     */
    private const MODEL_PER_TIPE_DATA = [
        'checker' => ShpFeature::class,
        'validator' => ShpFeatureValidasi::class,
    ];

    /**
     * Pemetaan 7 jenis anomali (sesuai tabel Manual/Otomatis) ke kolom atribut
     * SHP-nya. Kolom OVERLAP_GA berisi teks kondisi (bukan true/false) — nilai
     * apa pun selain kosong/"-"/"0"/"tidak ada" dianggap menandakan anomali.
     * Kolom lain (LUAS_SU, LU_TDK_WAJ, NON_BIDANG, BATAS_ADM, POTONGTAHU,
     * BID_TDKTEP) berisi true/false dari hasil pemeriksaan lapangan/QC BPN.
     *
     * "Otomatis" pada tabel berarti: sistem ini SELALU membaca & menandai
     * kategori tsb secara otomatis saat impor, tanpa perlu aksi tambahan.
     * "Manual" (khusus Bidang tidak tepat & Luas tidak sesuai SU) berarti:
     * kategori itu JUGA bisa dipicu oleh perhitungan otomatis sistem sendiri
     * (selisih luas tertulis vs peta), di luar nilai true/false yang sudah
     * dibawa dari SHP — makanya dua kategori itu kolom "Manual"-nya tercentang
     * sedangkan 5 lainnya murni mengikuti nilai atribut SHP apa adanya.
     */
    private const PEMETAAN_JENIS_ANOMALI = [
        'overlap_gap'        => ['kolom' => 'overlap_ga',    'label' => 'Overlap-gap',                         'tipe' => 'teks'],
        'non_bidang'         => ['kolom' => 'non_bidang',    'label' => 'Non Bidang',                          'tipe' => 'boolean'],
        'luar_adm'           => ['kolom' => 'batas_adm',     'label' => 'Di luar ADM',                         'tipe' => 'boolean'],
        'bidang_tdk_tepat'   => ['kolom' => 'bid_tdk_tepat', 'label' => 'Bidang tidak tepat',                  'tipe' => 'boolean'],
        'luas_tdk_sesuai_su' => ['kolom' => 'luas_su',       'label' => 'Luas tidak sesuai SU',                'tipe' => 'boolean'],
        'bentuk_tdk_seragam' => ['kolom' => 'potong_tahun',  'label' => 'Bentuk bidang seragam tidak sesuai',  'tipe' => 'boolean'],
        'luas_tdk_wajar'     => ['kolom' => 'lu_tdk_wajib',  'label' => 'Luas bidang tidak wajar',             'tipe' => 'boolean'],
    ];

    /** Nilai teks yang dianggap "tidak ada kondisi" untuk kolom bertipe teks seperti OVERLAP_GA. */
    private const TEKS_KOSONG_DIANGGAP_SEHAT = ['', '-', '0', 'tidak ada', 'tidak_ada', 'none', 'nihil', 'null'];

    /**
     * Menemukan atau membuat dataset (kategori) berdasarkan kode, mis. "cimahi_a".
     */
    public function temukanAtauBuatDataset(string $kode, ?string $nama = null, ?string $wilayah = null, ?int $kantahId = null): ShpDataset
    {
        $kode = Str::slug($kode, '_');

        return ShpDataset::firstOrCreate(
            ['kode' => $kode],
            ['nama' => $nama ?: Str::headline($kode), 'wilayah' => $wilayah, 'kantah_id' => $kantahId]
        );
    }

    /**
     * Memproses file zip yang diunggah untuk sebuah dataset.
     * Mengembalikan model ShpUpload yang sudah selesai diproses.
     *
     * @param  string  $tipeData  'checker' (default, -> shp_features) atau
     *                            'validator' (-> shp_features_validasi).
     *                            Lihat MODEL_PER_TIPE_DATA & User::isValidator().
     */
    public function proses(ShpDataset $dataset, UploadedFile $zipFile, ?string $diunggahOleh = null, string $tipeData = 'checker'): ShpUpload
    {
        $modelClass = self::MODEL_PER_TIPE_DATA[$tipeData] ?? ShpFeature::class;

        // Jaring pengaman: file 500MB+ butuh waktu & memori lebih dari default PHP.
        // Ini TIDAK menggantikan pengaturan upload_max_filesize/post_max_size di
        // php.ini (itu diperiksa PHP SEBELUM baris ini sempat dieksekusi, jadi tetap
        // wajib dinaikkan di sana) — ini hanya menjaga proses baca+insert setelah
        // file diterima agar tidak terhenti oleh max_execution_time/memory_limit.
        @set_time_limit(0);
        $memoryLimit = (int) ini_get('memory_limit');
        if ($memoryLimit > 0 && $memoryLimit < 1024) {
            @ini_set('memory_limit', '1024M');
        }

        $folderTemp = null;

        // Jaring pengaman TAMBAHAN di luar try/finally biasa: kalau proses mati
        // karena fatal error murni (mis. "Allowed memory size exhausted" saat
        // membaca file SHP/DBF berukuran ratusan MB), PHP MELEWATI blok finally
        // di bawah tapi tetap menjalankan shutdown function terdaftar ini —
        // jadi folder ekstraksi sementara (bisa ratusan MB) tidak tertinggal
        // menumpuk di storage/app/tmp. (Ini tidak menolong kalau prosesnya
        // di-SIGKILL langsung oleh OS/timeout worker; untuk itu jalankan
        // `php artisan shp:bersihkan-temp` terjadwal, lihat routes/console.php.)
        register_shutdown_function(function () use (&$folderTemp) {
            if ($folderTemp && File::isDirectory($folderTemp)) {
                File::deleteDirectory($folderTemp);
            }
        });

        try {
            // PENTING (ketentuan "jangan simpan SHP & jangan tambah data kalau
            // belum berhasil"): diekstrak LANGSUNG dari file upload sementara
            // milik PHP ($zipFile->getRealPath()), BUKAN dari salinan yang
            // sudah dipindah ke storage permanen. Zip ASLI baru disalin ke
            // storage permanen di bawah, SETELAH seluruh validasi & seluruh
            // baris berhasil dibaca+disimpan — jadi kalau proses gagal di
            // titik mana pun, tidak ada file zip maupun baris shp_uploads/
            // shp_features yang tertinggal sama sekali.
            [$shpPath, $folderTemp] = $this->ekstrakZipKeTemp($zipFile->getRealPath());

            // (2) & (3): tipe geometri harus Polygon/MultiPolygon dan TIDAK
            // boleh varian Z/3D — dicek dari header .shp SEBELUM baris data
            // apa pun dibaca, supaya file yang salah tipe ditolak seketika.
            $this->validasiTipeGeometri($shpPath);

            // (4): kombinasi kecamatan+kelurahan di file ini belum pernah
            // tersimpan SAMA SEKALI di tabel tujuan (shp_features untuk
            // checker, shp_features_validasi untuk validator) — dicek dari
            // isi atribut SEBELUM baris data apa pun disimpan. Dicek di
            // SELURUH project (termasuk project yang sama ini sendiri),
            // BUKAN cuma project lain — sekali kelurahan itu tersimpan lewat
            // jalur checker/validator ini, tidak bisa dipublish/diupload
            // ulang lewat jalur yang sama, di project mana pun, supaya tidak
            // duplikat. Jalur checker & validator dicek TERPISAH (tabel
            // beda) karena keduanya memang boleh sama-sama punya kelurahan
            // yang sama (dua "salinan" independen untuk keperluan berbeda).
            $this->validasiKecamatanKelurahanBelumAda($shpPath, $modelClass);

            // LOLOS SEMUA VALIDASI: baru sekarang zip ASLI disalin ke storage
            // permanen supaya bisa didownload ulang kapan saja.
            $namaTersimpan = Str::uuid().'.zip';
            $pathZip = $zipFile->storeAs("shp-zip/{$dataset->kode}", $namaTersimpan, 'local');

            try {
                $upload = DB::transaction(function () use ($dataset, $pathZip, $zipFile, $diunggahOleh, $tipeData, $shpPath, $modelClass) {
                    $upload = ShpUpload::create([
                        'dataset_id' => $dataset->id,
                        'tipe_data' => $tipeData,
                        'nama_file_asli' => $zipFile->getClientOriginalName(),
                        'path_zip' => $pathZip,
                        'ukuran_bytes' => $zipFile->getSize(),
                        'status' => 'diproses',
                        'diunggah_oleh' => $diunggahOleh,
                        'diunggah_pada' => now(),
                    ]);

                    // (1): bacaDanSimpan() meng-insert per-chunk (bukan satu
                    // insert raksasa), TAPI seluruhnya tetap berada di dalam
                    // SATU transaksi DB di sini — kalau baris ke sekian gagal
                    // (mis. geometry rusak), seluruh chunk yang SUDAH sempat
                    // ter-insert sebelumnya ikut di-rollback otomatis, bukan
                    // tertinggal sebagian saja di database.
                    [$jumlahFitur, $jumlahAnomali] = $this->bacaDanSimpan($shpPath, $dataset, $upload, $modelClass);

                    $upload->update([
                        'status' => 'berhasil',
                        'jumlah_fitur' => $jumlahFitur,
                        'jumlah_anomali' => $jumlahAnomali,
                    ]);

                    return $upload;
                });
            } catch (\Throwable $e) {
                // Transaksi DB di atas sudah otomatis rollback (baris
                // shp_uploads & shp_features/shp_features_validasi TIDAK jadi
                // tersimpan) — tapi file zip yang SUDAH terlanjur disalin ke
                // storage permanen sesaat sebelumnya berada DI LUAR transaksi
                // DB (filesystem bukan bagian dari transaksi database), jadi
                // harus ikut dihapus manual di sini supaya tidak ada file
                // yatim yang tertinggal di storage.
                Storage::disk('local')->delete($pathZip);
                throw $e;
            }
        } finally {
            // Folder ekstraksi sementara hanya dipakai untuk dibaca library shapefile;
            // setelah dibaca (berhasil maupun gagal) tidak perlu disimpan lagi.
            if ($folderTemp && File::isDirectory($folderTemp)) {
                File::deleteDirectory($folderTemp);
            }
        }

        $dataset->segarkanRingkasan();

        return $upload->fresh();
    }

    /**
     * (Ketentuan #2 & #3) Memastikan file .shp ini bertipe Polygon — yang
     * mencakup MultiPolygon, karena pada spesifikasi Shapefile MultiPolygon
     * tetap disimpan sebagai shape type "Polygon" (bedanya satu record boleh
     * punya lebih dari satu part/ring). Tipe lain (Point, PolyLine,
     * MultiPoint) DITOLAK, begitu pula SEMUA varian Z/3D (PolygonZ dkk.) dan
     * varian M (measure) — kolom `geom` di database
     * (geometry(MultiPolygon,4326)) memang didesain hanya untuk Polygon 2D.
     *
     * Dicek dari HEADER file .shp (getShapeType(), tanpa perlu membaca baris
     * data satu per satu) makanya sangat cepat & dijalankan sebelum apa pun
     * disimpan.
     */
    private function validasiTipeGeometri(string $shpPath): void
    {
        $reader = new ShapefileReader($shpPath, [
            Shapefile::OPTION_SUPPRESS_Z => true,
        ]);
        $tipeShape = $reader->getShapeType(Shapefile::FORMAT_INT);
        $labelShape = $reader->getShapeType(Shapefile::FORMAT_STR);
        $reader = null; // ShapefileReader tidak punya method close(); file ditutup otomatis saat instance di-destroy.

        if ($tipeShape === Shapefile::SHAPE_TYPE_POLYGON) {
            return;
        }

        $variasiZ = [
            Shapefile::SHAPE_TYPE_POINTZ,
            Shapefile::SHAPE_TYPE_POLYLINEZ,
            Shapefile::SHAPE_TYPE_POLYGONZ,
            Shapefile::SHAPE_TYPE_MULTIPOINTZ,
        ];
        if (in_array($tipeShape, $variasiZ, true)) {
            throw new RuntimeException(
                "File SHP ini bertipe {$labelShape} (mengandung nilai Z/koordinat 3D). "
                .'Sistem hanya menerima data Polygon/MultiPolygon 2D — silakan ekspor ulang tanpa nilai Z (2D saja) lalu unggah kembali.'
            );
        }

        throw new RuntimeException(
            "Tipe geometri file SHP ini adalah \"{$labelShape}\", sedangkan sistem hanya menerima Polygon/MultiPolygon."
        );
    }

    /**
     * (Ketentuan #4 — versi baru) Memastikan kombinasi KECAMATAN+KELURAHAN
     * yang ada di dalam file ini belum pernah tersimpan SAMA SEKALI di tabel
     * tujuan upload ini ($modelClass — shp_features untuk checker,
     * shp_features_validasi untuk validator).
     *
     * BERBEDA dari versi lama:
     *  - Dicek di SELURUH dataset/project (TERMASUK project yang sama ini
     *    sendiri) — bukan cuma project lain. Jadi kalau kecamatan+kelurahan
     *    "Baros" sudah pernah tersimpan lewat jalur checker (di project mana
     *    pun), upload berikutnya yang mengandung "Baros" lewat jalur checker
     *    akan DITOLAK, mau itu ke project yang sama ataupun project baru,
     *    dan mau kapan pun waktunya — supaya datanya tidak dobel/duplikat.
     *  - Cocokkan KECAMATAN + KELURAHAN sekaligus (bukan kelurahan saja),
     *    dibaca langsung dari atribut baris SHP & kolom `kecamatan`/
     *    `kelurahan` yang sudah tersimpan di tabel fitur — bukan lagi dari
     *    kolom `wilayah` di shp_datasets (yang levelnya per-project, bukan
     *    per-baris).
     *  - TIDAK lagi dibatasi harus `wilayah` project terisi dulu — cek ini
     *    selalu aktif selama file yang diupload punya kolom KELURAHAN berisi.
     *  - Jalur checker & validator dicek TERPISAH (tabel berbeda): kelurahan
     *    yang sama BOLEH ada di kedua tabel sekaligus (mis. checker sudah
     *    punya "Baros", validator tetap boleh mengimpor "Baros" miliknya
     *    sendiri) — yang tidak boleh dobel hanya DALAM tabel yang sama.
     *
     * Dicek dari ATRIBUT SAJA lewat pembacaan file .shp/.dbf yang TERPISAH
     * dari pembacaan utama di bacaDanSimpan(), dilakukan SEBELUM data apa
     * pun disimpan — supaya file yang bentrok ditolak tanpa perlu memproses
     * (dan menyimpan) ratusan ribu baris dulu baru gagal di akhir.
     *
     * Catatan: kalau memang perlu mengganti/memperbaiki data kecamatan+
     * kelurahan yang sudah ada, baris lama di jalur tsb harus dihapus dulu
     * (mis. hapus project lamanya) sebelum bisa upload ulang — upload ulang
     * tanpa hapus dulu tidak lagi diizinkan lewat jalur yang sama.
     */
    private function validasiKecamatanKelurahanBelumAda(string $shpPath, string $modelClass): void
    {
        $reader = new ShapefileReader($shpPath, [
            Shapefile::OPTION_SUPPRESS_Z => true,
            Shapefile::OPTION_POLYGON_CLOSED_RINGS_ACTION => Shapefile::ACTION_FORCE,
        ]);

        // key = "kecamatan|kelurahan" versi lowercase+trim (untuk pencocokan
        // case-insensitive), value = [kecamatan asli, kelurahan asli] untuk
        // pesan error yang enak dibaca.
        $pasanganDiFile = [];

        while ($record = $reader->fetchRecord()) {
            if ($record->isDeleted()) {
                continue;
            }
            $data = $record->getDataArray();
            $kec = $this->ambilNilai($data, ['KECAMATAN']);
            $kel = $this->ambilNilai($data, ['KELURAHAN']);

            if ($kel !== null && trim($kel) !== '') {
                $kecBersih = $kec !== null ? mb_strtolower(trim($kec)) : '';
                $kelBersih = mb_strtolower(trim($kel));
                $pasanganDiFile["{$kecBersih}|{$kelBersih}"] = [trim((string) $kec), trim($kel)];
            }
        }
        $reader = null;

        if (empty($pasanganDiFile)) {
            return; // Tidak ada kolom KELURAHAN berisi di file ini — tidak ada yang bisa dicek.
        }

        $tabelFitur = (new $modelClass())->getTable();

        $placeholder = implode(',', array_fill(0, count($pasanganDiFile), '?'));
        $bentrok = DB::table($tabelFitur)
            ->whereNotNull('kelurahan')
            // Digabung jadi satu string "kecamatan|kelurahan" di level SQL
            // supaya pencocokan pasangannya presisi (bukan cuma kelurahan
            // sendirian) dan tetap satu query saja walau pasangannya banyak.
            ->whereRaw(
                "LOWER(TRIM(COALESCE(kecamatan, ''))) || '|' || LOWER(TRIM(kelurahan)) IN ({$placeholder})",
                array_keys($pasanganDiFile)
            )
            ->select('kecamatan', 'kelurahan')
            ->first();

        if ($bentrok !== null) {
            $labelJalur = $modelClass === ShpFeatureValidasi::class ? 'validator' : 'checker';
            throw new RuntimeException(
                "Kecamatan \"{$bentrok->kecamatan}\" - Kelurahan/Desa \"{$bentrok->kelurahan}\" sudah pernah "
                ."tersimpan sebelumnya di jalur {$labelJalur} (baik di project ini sendiri maupun project "
                .'lain) — data yang sama tidak boleh diupload/dipublish ulang lewat jalur yang sama untuk '
                .'mencegah duplikat. Hapus data lama terlebih dahulu kalau memang ingin menggantinya.'
            );
        }
    }

    /**
     * Mengekstrak zip ke folder sementara, mengembalikan [path file .shp, path folder sementara].
     * Folder sementara ini murni perantara agar library shapefile bisa membaca file fisik
     * (bukan langsung dari dalam zip) — dihapus lagi oleh pemanggil (proses()) setelah selesai dibaca.
     */
    private function ekstrakZipKeTemp(string $absoluteZipPath): array
    {
        $tujuan = storage_path('app/tmp/shp-'.Str::uuid());
        mkdir($tujuan, 0755, true);

        $zip = new ZipArchive();
        if ($zip->open($absoluteZipPath) !== true) {
            throw new RuntimeException('Berkas zip tidak valid atau rusak.');
        }
        $zip->extractTo($tujuan);
        $zip->close();

        $shpFiles = glob($tujuan.'/*.shp') ?: glob($tujuan.'/**/*.shp');
        if (empty($shpFiles)) {
            throw new RuntimeException('File .shp tidak ditemukan di dalam zip. Pastikan zip berisi .shp, .dbf, .shx (dan .prj).');
        }

        return [$shpFiles[0], $tujuan];
    }

    /**
     * Membaca file .shp + .dbf lalu meng-insert ke shp_features per-chunk SAMBIL
     * membaca (streaming). Dipakai untuk menggantikan pendekatan lama yang
     * menumpuk seluruh fitur ke satu array PHP dulu baru insert di akhir —
     * untuk file besar (ratusan ribu fitur) itu bisa membengkakkan memory_limit
     * jauh lebih tinggi dari yang seharusnya perlu.
     *
     * @return array{0:int,1:int} [jumlah_fitur, jumlah_anomali]
     */
    private function bacaDanSimpan(string $shpPath, ShpDataset $dataset, ShpUpload $upload, string $modelClass): array
    {
        // Beberapa file SHP lapangan (termasuk data BPN) punya polygon dengan ring
        // yang tidak persis tertutup (titik awal != titik akhir, biasanya cuma beda
        // sedikit karena pembulatan saat digitasi/export). Default library ini
        // (ACTION_CHECK) akan MENOLAK file semacam itu dengan error "Polygons cannot
        // contain open rings". Karena ini soal kualitas data yang lumrah, bukan file
        // yang benar-benar korup, kita minta library MENUTUP otomatis ring yang
        // terbuka (ACTION_FORCE) alih-alih menggagalkan seluruh proses impor.
        $reader = new ShapefileReader($shpPath, [
            Shapefile::OPTION_SUPPRESS_Z => true,
            Shapefile::OPTION_POLYGON_CLOSED_RINGS_ACTION => Shapefile::ACTION_FORCE,
        ]);

        // Banyak data SHP BPN memakai proyeksi lokal (mis. TM-3 Zone 48.2), bukan
        // WGS84 lon/lat. Jika .prj menandakan proyeksi Transverse Mercator, seluruh
        // koordinat ditransformasi balik ke WGS84 di sini sebelum disimpan — tanpa
        // ini, center_lat/center_lng akan berisi nilai dalam meter (bisa ratusan
        // ribu) dan geometry tidak akan cocok ditampilkan di Leaflet.
        $prjPath = preg_replace('/\.shp$/i', '.prj', $shpPath);
        $transformer = PrjTransformer::fromPrjFile(is_file($prjPath) ? $prjPath : null);

        $chunk = [];
        $jumlahFitur = 0;
        $jumlahAnomali = 0;

        $simpanChunk = function () use (&$chunk, $modelClass) {
            if (empty($chunk)) {
                return;
            }
            // Insert per-chunk di luar satu transaksi raksasa: kalau baris ke
            // 300.000 gagal, 299.500 baris sebelumnya yang sudah masuk tidak
            // ikut hilang lewat rollback masif, dan memory tidak menumpuk
            // menunggu commit di akhir.
            //
            // $modelClass: ShpFeature (checker) ATAU ShpFeatureValidasi
            // (validator) — lihat MODEL_PER_TIPE_DATA di proses(). Ini SATU
            // baris kode yang menentukan tabel tujuan penyimpanan.
            $modelClass::insert($chunk);
            $chunk = [];
        };

        while ($record = $reader->fetchRecord()) {
            if ($record->isDeleted()) {
                continue;
            }

            $data = $record->getDataArray();
            $ambil = fn (string ...$kunci) => $this->ambilNilai($data, $kunci);
            $ambilNumerik = fn (string ...$kunci) => $this->ambilNilaiNumerik($data, $kunci);

            $luasTertulis = (float) $ambil('LUASTERTUL', 'LUAS_TERTULIS');
            $luasPeta = (float) $ambil('LUASPETA', 'LUAS_PETA');
            [$selisih, $selisihPersen, $statusLuas, $tingkatLuas] = $this->deteksiAnomaliLuas($luasTertulis, $luasPeta);

            // Nilai mentah 7 kolom atribut anomali BPN, dibaca sekali agar bisa
            // dipakai baik untuk klasifikasi jenis anomali maupun disimpan apa
            // adanya ke kolomnya masing-masing di bawah.
            $overlapGa = $ambil('OVERLAP_GA');
            $batasAdm = $ambil('BATAS_ADM');
            $luasSu = $ambil('LUAS_SU');
            $luTdkWajib = $ambil('LU_TDK_WAJ');
            $nonBidang = $ambil('NON_BIDANG');
            $bidTdkTepat = $ambil('BIDTDKTEPA');
            $potongTahun = $ambil('POTONGTAHU');

            [$jenisAnomali, $status, $tingkat] = $this->deteksiJenisAnomali(
                [
                    'overlap_ga' => $overlapGa,
                    'batas_adm' => $batasAdm,
                    'luas_su' => $luasSu,
                    'lu_tdk_wajib' => $luTdkWajib,
                    'non_bidang' => $nonBidang,
                    'bid_tdk_tepat' => $bidTdkTepat,
                    'potong_tahun' => $potongTahun,
                ],
                $statusLuas,
                $tingkatLuas
            );

            $geojson = json_decode($record->getGeoJSON(), true);

            // Baris SHP boleh punya geometri kosong ("null shape" — record dengan
            // atribut tapi tanpa bentuk sama sekali; ini sah menurut spesifikasi
            // Shapefile). Dalam kasus itu getGeoJSON() mengembalikan null, dan
            // baris ini tetap disimpan (atributnya tetap berguna) hanya saja tanpa
            // geometry/centroid/vertex.
            if (! is_array($geojson)) {
                $geojson = null;
            }

            if ($geojson && $transformer->isProjected() && isset($geojson['coordinates'])) {
                $geojson['coordinates'] = $this->transformKoordinat(
                    $geojson['coordinates'],
                    fn (float $x, float $y) => $transformer->toWgs84($x, $y)
                );
                unset($geojson['bbox']); // bbox lama dalam satuan meter proyeksi, sudah tidak relevan
            }

            $centroid = $geojson ? $this->hitungCentroid($geojson) : [];

            if ($status === 'anomali') {
                $jumlahAnomali++;
            }
            $jumlahFitur++;

            $chunk[] = [
                'dataset_id' => $dataset->id,
                'upload_id' => $upload->id,
                'kode_wilayah' => $ambil('KODEWILAYA', 'KODEWILAYAH'),
                'kecamatan' => $ambil('KECAMATAN'),
                'kelurahan' => $ambil('KELURAHAN'),
                'tipe_hak' => $ambil('TIPEHAK'),
                'tipe_produk' => $ambil('TIPEPRODUK'),
                'tahun' => $ambilNumerik('TAHUN'),
                'nib' => $ambil('NIB'),
                'luas_tertulis' => $luasTertulis ?: null,
                'luas_peta' => $luasPeta ?: null,
                'sumber_geom' => $ambilNumerik('SUMBERGEOM'),
                'alat_ukur' => $ambil('ALATUKUR'),
                'penggunaan' => $ambil('PENGGUNAAN'),
                'metode_ukur' => $ambil('METODUKUR'),
                'overlap_ga' => $overlapGa,
                'batas_adm' => $batasAdm,
                'luas_su' => $luasSu,
                'lu_tdk_wajib' => $luTdkWajib,
                'non_bidang' => $nonBidang,
                'bid_tdk_tepat' => $bidTdkTepat,
                'potong_tahun' => $potongTahun,
                'keterangan' => $ambil('KETERANGAN'),
                // Kolom PostGIS `geom` (geometry(MultiPolygon,4326)) TIDAK bisa
                // di-bind sebagai parameter string biasa lewat PDO — makanya di
                // sini nilainya berupa ekspresi SQL mentah (DB::raw), bukan
                // json_encode() seperti versi lama (kolom `geometry` json).
                // - ST_GeomFromGeoJSON membaca bentuk GeoJSON hasil pembacaan SHP.
                // - ST_SetSRID menandai proyeksinya WGS84 (4326), konsisten
                //   dengan koordinat yang sudah ditransformasi PrjTransformer.
                // - ST_Multi memaksa Polygon tunggal menjadi MultiPolygon agar
                //   sesuai tipe kolom (kebanyakan SHP BPN per-baris = 1 polygon,
                //   tapi kolomnya didesain menampung MultiPolygon juga).
                'geom' => $geojson ? $this->geomExpression($geojson) : null,
                'center_lat' => $centroid[1] ?? null,
                'center_lng' => $centroid[0] ?? null,
                'jumlah_vertex' => $geojson ? $this->hitungVertex($geojson) : 0,
                'selisih_luas' => $selisih,
                'selisih_persen' => $selisihPersen,
                'status_anomali' => $status,
                'tingkat_keparahan' => $tingkat,
                'jenis_anomali' => $jenisAnomali ? json_encode($jenisAnomali) : null,
                // Kolom boolean per jenis anomali (dipakai CQL_FILTER WMS di
                // peta — lihat komentar ShpFeature::KOLOM_JENIS_ANOMALI).
                ...$this->kolomBendaJenisAnomali($jenisAnomali),
                'created_at' => now(),
                'updated_at' => now(),
            ];

            if (count($chunk) >= self::UKURAN_CHUNK) {
                $simpanChunk();
            }
        }
        $simpanChunk(); // sisa baris terakhir yang belum genap 500
        $reader = null; // ShapefileReader tidak punya method close(); file ditutup otomatis saat instance di-destroy.

        if ($jumlahFitur === 0) {
            throw new RuntimeException('Tidak ada fitur (baris) yang berhasil dibaca dari file SHP ini.');
        }

        return [$jumlahFitur, $jumlahAnomali];
    }

    /**
     * Membangun ekspresi SQL PostGIS (DB::raw) dari array GeoJSON geometry,
     * dipakai sebagai nilai kolom `geom` saat insert (lihat bacaDanSimpan()).
     * String GeoJSON di-escape manual dengan menggandakan tanda kutip tunggal
     * (standar escaping literal string PostgreSQL) karena nilai ini ditulis
     * langsung sebagai teks SQL, bukan dibind lewat parameter PDO.
     */
    private function geomExpression(array $geojson): \Illuminate\Database\Query\Expression
    {
        $json = str_replace("'", "''", json_encode($geojson));

        return DB::raw("ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON('{$json}'), 4326))");
    }

    /** Ambil nilai atribut DBF dengan beberapa kemungkinan nama kolom (case-insensitive). */
    private function ambilNilai(array $data, array $kandidatNama): ?string
    {
        $dataUpper = array_change_key_case($data, CASE_UPPER);
        foreach ($kandidatNama as $nama) {
            $key = strtoupper($nama);
            if (array_key_exists($key, $dataUpper) && $dataUpper[$key] !== null && $dataUpper[$key] !== '') {
                return (string) $dataUpper[$key];
            }
        }

        return null;
    }

    /**
     * Sama seperti ambilNilai(), tapi khusus untuk kolom decimal (mis. tahun, sumber_geom).
     * Beberapa file SHP/DBF dari lapangan menyimpan nilai overflow sebagai deretan
     * karakter bintang (konvensi standar DBF ketika nilai melebihi lebar field) atau
     * teks lain yang bukan angka. Alih-alih membuat seluruh proses impor gagal karena
     * PostgreSQL menolak nilai non-numerik, nilai semacam itu dianggap kosong (null).
     */
    private function ambilNilaiNumerik(array $data, array $kandidatNama): ?float
    {
        $nilai = $this->ambilNilai($data, $kandidatNama);
        if ($nilai === null) {
            return null;
        }

        $nilai = trim($nilai);
        if ($nilai === '' || ! is_numeric($nilai)) {
            return null;
        }

        return (float) $nilai;
    }

    /**
     * Deteksi anomali berbasis selisih luas tertulis (SU) vs luas peta (geometri) saja.
     * Dipakai sebagai salah satu sinyal (bukan satu-satunya) oleh deteksiJenisAnomali().
     * Ambang batas bisa disesuaikan / dipindah ke tabel pengaturan threshold yang sudah ada.
     */
    private function deteksiAnomaliLuas(float $luasTertulis, float $luasPeta): array
    {
        if ($luasTertulis <= 0 || $luasPeta <= 0) {
            return [null, null, 'sehat', 'tidak_ada'];
        }

        $selisih = round($luasPeta - $luasTertulis, 2);
        $persen = round(abs($selisih) / $luasTertulis * 100, 2);

        $tingkat = match (true) {
            $persen >= self::AMBANG_TINGGI => 'tinggi',
            $persen >= self::AMBANG_SEDANG => 'sedang',
            $persen >= self::AMBANG_RENDAH => 'rendah',
            default => 'tidak_ada',
        };

        $status = $tingkat === 'tidak_ada' ? 'sehat' : 'anomali';

        return [$selisih, $persen, $status, $tingkat];
    }

    /**
     * Menggabungkan ketujuh atribut anomali BPN (lihat PEMETAAN_JENIS_ANOMALI)
     * dengan sinyal selisih luas (deteksiAnomaliLuas) menjadi:
     *  - daftar kode jenis anomali yang terdeteksi pada baris ini (bisa lebih dari satu)
     *  - status_anomali keseluruhan ('sehat' bila tidak ada satu pun yang terdeteksi)
     *  - tingkat_keparahan keseluruhan (level TERTINGGI di antara semua yang terdeteksi)
     *
     * @param array{overlap_ga:?string,batas_adm:?string,luas_su:?string,lu_tdk_wajib:?string,non_bidang:?string,bid_tdk_tepat:?string,potong_tahun:?string} $atribut
     */
    private function deteksiJenisAnomali(array $atribut, string $statusLuas, string $tingkatLuas): array
    {
        $terdeteksi = [];
        $urutanTingkat = ['tidak_ada' => 0, 'rendah' => 1, 'sedang' => 2, 'tinggi' => 3];
        $tingkatTertinggi = 'tidak_ada';

        $naikkanTingkat = function (string $tingkat) use (&$tingkatTertinggi, $urutanTingkat) {
            if (($urutanTingkat[$tingkat] ?? 0) > ($urutanTingkat[$tingkatTertinggi] ?? 0)) {
                $tingkatTertinggi = $tingkat;
            }
        };

        foreach (self::PEMETAAN_JENIS_ANOMALI as $kode => $info) {
            $nilai = $atribut[$info['kolom']] ?? null;
            $aktif = $info['tipe'] === 'teks'
                ? $this->teksMenandakanAnomali($nilai)
                : $this->nilaiBoolMenandakanTrue($nilai);

            if ($aktif) {
                $terdeteksi[] = $kode;
                // Atribut boolean/teks murni tidak membawa info persentase, jadi
                // level default-nya 'sedang' — kecuali dua kategori yang juga
                // dipengaruhi selisih luas otomatis (lihat di bawah).
                $naikkanTingkat('sedang');
            }
        }

        // Dua kategori "Manual + Otomatis": selain nilai atribut SHP-nya sendiri,
        // sistem JUGA menandainya secara otomatis kalau selisih luas tertulis vs
        // peta melewati ambang batas — tanpa menduplikasi kode bila sudah masuk
        // lewat atribut di atas.
        if ($statusLuas === 'anomali') {
            if (! in_array('luas_tdk_sesuai_su', $terdeteksi, true)) {
                $terdeteksi[] = 'luas_tdk_sesuai_su';
            }
            if (! in_array('bidang_tdk_tepat', $terdeteksi, true) && $tingkatLuas === 'tinggi') {
                $terdeteksi[] = 'bidang_tdk_tepat';
            }
            $naikkanTingkat($tingkatLuas);
        }

        $status = empty($terdeteksi) ? 'sehat' : 'anomali';

        return [array_values(array_unique($terdeteksi)), $status, $tingkatTertinggi];
    }

    /**
     * Mengubah daftar kode jenis anomali yang terdeteksi (mis.
     * ['overlap_gap','luar_adm']) menjadi map kolom_boolean => true/false
     * untuk SEMUA kolom di ShpFeature::KOLOM_JENIS_ANOMALI (bukan cuma yang
     * true) — supaya baris hasil impor ulang/replace tetap konsisten
     * (kolom yang sebelumnya true tapi sekarang tidak terdeteksi lagi ikut
     * di-reset ke false, bukan dibiarkan basi).
     */
    private function kolomBendaJenisAnomali(array $terdeteksi): array
    {
        $map = [];
        foreach (ShpFeature::KOLOM_JENIS_ANOMALI as $kode => $kolom) {
            $map[$kolom] = in_array($kode, $terdeteksi, true);
        }

        return $map;
    }

    /** OVERLAP_GA berisi teks kondisi, bukan true/false — dianggap anomali bila ada isian bermakna. */
    private function teksMenandakanAnomali(?string $nilai): bool
    {
        if ($nilai === null) {
            return false;
        }
        $bersih = mb_strtolower(trim($nilai));

        return ! in_array($bersih, self::TEKS_KOSONG_DIANGGAP_SEHAT, true);
    }

    /**
     * Kolom true/false dari SHP/DBF bisa datang dalam berbagai representasi
     * ('T'/'F', 'Y'/'N', '1'/'0', 'true'/'false', 'Ya'/'Tidak') tergantung
     * software yang dipakai mengekspor. Semua kemungkinan itu dinormalisasi
     * di sini alih-alih hanya mencocokkan satu bentuk saja.
     */
    private function nilaiBoolMenandakanTrue(?string $nilai): bool
    {
        if ($nilai === null) {
            return false;
        }
        $bersih = mb_strtolower(trim($nilai));

        return in_array($bersih, ['t', 'true', 'y', 'ya', '1', 'benar'], true);
    }

    /**
     * Menelusuri array 'coordinates' GeoJSON secara rekursif (mendukung Point,
     * LineString, Polygon, maupun MultiPolygon/dengan lubang) dan menerapkan
     * $fn(x, y) ke setiap titik koordinat.
     */
    private function transformKoordinat(array $coords, callable $fn): array
    {
        if ($this->adalahTitikKoordinat($coords)) {
            return $fn((float) $coords[0], (float) $coords[1]);
        }

        return array_map(fn ($c) => $this->transformKoordinat($c, $fn), $coords);
    }

    /** Mengumpulkan semua titik [lng, lat] dari struktur 'coordinates' GeoJSON, seberapa pun dalam nestingnya. */
    private function ratakanKoordinat(array $coords): array
    {
        if ($this->adalahTitikKoordinat($coords)) {
            return [$coords];
        }

        $hasil = [];
        foreach ($coords as $c) {
            if (is_array($c)) {
                $hasil = array_merge($hasil, $this->ratakanKoordinat($c));
            }
        }

        return $hasil;
    }

    private function adalahTitikKoordinat(array $coords): bool
    {
        return isset($coords[0], $coords[1]) && is_numeric($coords[0]) && is_numeric($coords[1]);
    }

    private function hitungCentroid(array $geojson): array
    {
        $titik = $this->ratakanKoordinat($geojson['coordinates'] ?? []);
        if (empty($titik)) {
            return [];
        }

        $lng = array_sum(array_column($titik, 0)) / count($titik);
        $lat = array_sum(array_column($titik, 1)) / count($titik);

        return [$lng, $lat];
    }

    private function hitungVertex(array $geojson): int
    {
        return count($this->ratakanKoordinat($geojson['coordinates'] ?? []));
    }
}