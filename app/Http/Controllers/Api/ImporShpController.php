<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\ShpDataset;
use App\Models\ShpFeature;
use App\Models\ShpUpload;
use App\Support\AnomaliSldBuilder;
use App\Support\ShpImportService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Validator;

class ImporShpController extends Controller
{
    public function __construct(private readonly ShpImportService $service)
    {
    }

    /** Daftar kategori/dataset (project) beserta ringkasannya (untuk tabel "Kategori Data Tersimpan").
     *  User role "kantah" hanya melihat project milik kantah-nya sendiri; role "admin" melihat semua.
     *  Sejak perubahan ini: HANYA project yang memang punya data di jalur user yang login (checker ->
     *  shp_features, validator -> shp_features_validasi) yang ditampilkan, dan seluruh angka/wilayah/
     *  kelurahan/upload-terbaru di tiap baris murni dari jalur itu saja — bukan gabungan checker+validator. */
    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        $tipeData = $user?->isValidator() ? 'validator' : 'checker';

        $relasiNama = $tipeData === 'validator' ? 'featuresValidasi' : 'features';

        $query = ShpDataset::with([
            'uploads' => fn ($q) => $q->where('tipe_data', $tipeData)->latest('diunggah_pada')->limit(1),
            'kantah',
        ])
            ->whereHas($relasiNama);
        $this->batasiKeKantahSendiri($query, $request);

        $datasets = $query
            ->orderByDesc('updated_at')
            ->get()
            ->map(function (ShpDataset $d) use ($tipeData) {
                $buatRelasiFitur = fn () => $tipeData === 'validator' ? $d->featuresValidasi() : $d->features();

                return [
                    'id' => $d->id,
                    'kode' => $d->kode,
                    'nama' => $d->nama,
                    'wilayah' => $d->nilaiDistinctUntukRelasi($buatRelasiFitur(), 'kecamatan'),
                    'kelurahan' => $d->nilaiDistinctUntukRelasi($buatRelasiFitur(), 'kelurahan'),
                    'kantah' => $d->kantah ? ['id' => $d->kantah->id, 'kode' => $d->kantah->kode, 'nama' => $d->kantah->nama] : null,
                    'total_upload' => $d->uploads()->where('tipe_data', $tipeData)->count(),
                    'total_fitur' => $buatRelasiFitur()->count(),
                    'total_anomali' => $buatRelasiFitur()->where('status_anomali', 'anomali')->count(),
                    'diperbarui_pada' => $d->updated_at,
                    'upload_terbaru' => $d->uploads->first() ? [
                        'id' => $d->uploads->first()->id,
                        'nama_file_asli' => $d->uploads->first()->nama_file_asli,
                        'diunggah_pada' => $d->uploads->first()->diunggah_pada,
                        'diunggah_oleh' => $d->uploads->first()->diunggah_oleh,
                    ] : null,
                    'tipe_data' => $tipeData,
                ];
            });

        return response()->json(['data' => $datasets]);
    }

    /**
     * Upload zip SHP baru. Body: multipart/form-data
     *  - file: zip berisi .shp/.dbf/.shx/.prj
     *  - kategori: kode kategori, mis. "cimahi_a" (dibuat otomatis bila belum ada)
     *  - nama, wilayah: opsional, hanya dipakai saat kategori baru dibuat
     */
    public function store(Request $request): JsonResponse
    {
        $validator = Validator::make($request->all(), [
            'file' => ['required', 'file', 'mimes:zip', 'max:1048576'], // maks 1GB (1024 * 1024 KB)
            'kategori' => ['required', 'string', 'max:60'],
            'nama' => ['nullable', 'string', 'max:150'],
            'wilayah' => ['nullable', 'string', 'max:150'],
        ]);

        if ($validator->fails()) {
            return response()->json(['message' => 'Data tidak valid', 'errors' => $validator->errors()], 422);
        }

        $user = $request->user();

        $dataset = $this->service->temukanAtauBuatDataset(
            $request->string('kategori'),
            $request->input('nama'),
            $request->input('wilayah'),
            $user?->kantah_id,
        );

        if (! $user->isAdmin() && $dataset->kantah_id && $dataset->kantah_id !== $user->kantah_id) {
            return response()->json([
                'message' => 'Kategori ini milik kantah lain — Anda tidak punya akses untuk mengunggah ke sana.',
            ], 403);
        }

        try {
            $tipeData = $user?->isValidator() ? 'validator' : 'checker';
            $upload = $this->service->proses($dataset, $request->file('file'), $user?->name, $tipeData);
        } catch (\Throwable $e) {
            if ($dataset->wasRecentlyCreated) {
                $dataset->delete();
            }

            return response()->json([
                'message' => 'Gagal memproses file SHP: '.$e->getMessage(),
            ], 422);
        }

        return response()->json([
            'message' => 'File SHP berhasil diimpor.',
            'dataset' => $dataset->fresh(),
            'upload' => $upload,
        ], 201);
    }

    /**
     * Detail satu dataset: metadata, riwayat upload, ATRIBUT fiturnya (tabel),
     * dan konfigurasi GeoServer untuk merender bidangnya di peta.
     */
    public function show(Request $request, string $kode): JsonResponse
    {
        $dataset = ShpDataset::where('kode', $kode)->firstOrFail();
        $this->tolakJikaBukanKantahSendiri($request, $dataset);

        $user = $request->user();
        $tipeData = $user?->isValidator() ? 'validator' : 'checker';
        $relasiFitur = $tipeData === 'validator' ? $dataset->featuresValidasi() : $dataset->features();
        $query = $relasiFitur->punyaGeometri();

        // Filter "jenis anomali" (dropdown di panel "Daftar Bidang" halaman
        // Impor Data). Memakai kolom boolean scalar yang sama dengan
        // ShpFeature::KOLOM_JENIS_ANOMALI, satu sumber kebenaran yang sama
        // dipakai CQL_FILTER WMS di halaman Peta.
        //
        // $kategoriTerpilih disimpan terpisah (bukan cuma dipakai untuk
        // ->where() di query di bawah) supaya bisa diteruskan juga ke
        // AnomaliSldBuilder::build() di response JSON — lihat catatan di
        // 'geoserver'/'geoserver_validasi' di bawah kenapa ini PENTING.
        $kategoriTerpilih = $request->filled('jenis_anomali') ? $request->input('jenis_anomali') : null;
        if ($kategoriTerpilih !== null) {
            $kolom = ShpFeature::KOLOM_JENIS_ANOMALI[$kategoriTerpilih] ?? null;
            if ($kolom) {
                $query->where($kolom, true);
            }
        }

        // Filter "status anomali" (dropdown Sehat/Anomali di panel "Daftar
        // Bidang") — SEBELUMNYA parameter ini (dikirim frontend sebagai
        // `statusAnomali`, otomatis jadi `status_anomali` lewat konversi
        // snake_case di resources/js/api/client.js) sama sekali tidak dibaca
        // di sini, jadi dropdown tidak berpengaruh apa pun ke tabel & selalu
        // menampilkan seluruh data tanpa terfilter.
        // Dipakai kolom `status_anomali` yang sama dengan yang sudah dipakai
        // index() di atas (`where('status_anomali', 'anomali')`) supaya
        // definisi "anomali" konsisten di seluruh aplikasi.
        if ($request->filled('status_anomali')) {
            $nilai = $request->input('status_anomali');
            if ($nilai === 'anomali') {
                $query->where('status_anomali', 'anomali');
            } elseif ($nilai === 'sehat') {
                $query->where(function ($q) {
                    $q->whereNull('status_anomali')->orWhere('status_anomali', '!=', 'anomali');
                });
            }
        }

        $totalFitur = $query->count();

        $limit = (int) $request->input('limit', 2000);
        $halaman = max(1, (int) $request->input('page', 1));
        if ($limit > 0) {
            $query->forPage($halaman, $limit);
        }

        $fitur = $query->get()->map->toAtributArray();

        $bboxRow = ($tipeData === 'validator' ? $dataset->featuresValidasi() : $dataset->features())
            ->punyaGeometri()
            ->select(DB::raw('ST_Extent(geom) as bbox'))->first();
        $bbox = null;
        if ($bboxRow?->bbox && preg_match('/BOX\(([-\d.]+) ([-\d.]+),([-\d.]+) ([-\d.]+)\)/', $bboxRow->bbox, $m)) {
            $bbox = ['minx' => (float) $m[1], 'miny' => (float) $m[2], 'maxx' => (float) $m[3], 'maxy' => (float) $m[4]];
        }

        $anomaliPerJenis = collect(ShpFeature::LABEL_JENIS_ANOMALI)
            ->map(function ($label, $kode) use ($dataset, $tipeData) {
                $kolom = ShpFeature::KOLOM_JENIS_ANOMALI[$kode] ?? null;
                $relasi = $tipeData === 'validator' ? $dataset->featuresValidasi() : $dataset->features();
                $jumlah = $kolom ? $relasi->where($kolom, true)->count() : 0;

                return ['kode' => $kode, 'label' => $label, 'jumlah' => $jumlah];
            })
            ->values();

        return response()->json([
            'dataset' => $dataset,
            'riwayat_upload' => $dataset->uploads()->get(),
            'data' => $fitur,
            'bbox' => $bbox,
            'total_fitur' => $totalFitur,
            'jumlah_ditampilkan' => $fitur->count(),
            'halaman' => $halaman,
            'anomali_per_jenis' => $anomaliPerJenis,
            'tipe_data' => $tipeData,
            'cql_filter' => "dataset_id={$dataset->id}",
            // Echo balik kategori (`jenis_anomali`) yang direquest — dipakai
            // frontend (ImporData.jsx) sebagai penanda sinkronisasi, sama
            // seperti 'kategori_terpilih' di PetaController::layers().
            'kategori_terpilih' => $kategoriTerpilih,
            'geoserver' => [
                'base_url' => rtrim(config('geoserver.base_url'), '/'),
                'workspace' => config('geoserver.workspace'),
                'layer_qualified' => config('geoserver.workspace').':'.config('geoserver.layer'),
                // PENTING: kirim $kategoriTerpilih ke sini (SEBELUMNYA
                // dipanggil tanpa argumen kedua sama sekali, jadi sld_body
                // SELALU mode gabungan/2-warna default, tidak peduli dropdown
                // "jenis anomali" di panel Daftar Bidang lagi difilter ke
                // kategori apa). Query di atas ($query->where($kolom, true))
                // sudah menyaring baris atribut TABEL sesuai kategori yang
                // dipilih, tapi tanpa baris ini warna di PETA (WMS) tidak
                // pernah ikut berubah jadi warna spesifik kategori itu
                // (mis. salmon utk Overlap-gap) — selalu warna merah generik
                // gabungan, walau bidang yang tampil sudah tersaring benar.
                'sld_body' => AnomaliSldBuilder::build(config('geoserver.layer'), $kategoriTerpilih),
            ],
            'geoserver_validasi' => [
                'base_url' => rtrim(config('geoserver.base_url'), '/'),
                'workspace' => config('geoserver.workspace'),
                'layer_qualified' => config('geoserver.workspace').':'.config('geoserver.layer_validasi'),
                'sld_body' => AnomaliSldBuilder::build(config('geoserver.layer_validasi'), $kategoriTerpilih),
            ],
        ]);
    }

    /** Unduh ulang file zip SHP asli yang pernah diunggah. */
    public function download(ShpUpload $upload)
    {
        if (! Storage::disk('local')->exists($upload->path_zip)) {
            return response()->json(['message' => 'Berkas tidak ditemukan di penyimpanan.'], 404);
        }

        return Storage::disk('local')->download($upload->path_zip, $upload->nama_file_asli);
    }

    /** Hapus satu dataset (kategori) beserta seluruh upload & fiturnya. */
    public function destroy(Request $request, string $kode): JsonResponse
    {
        $dataset = ShpDataset::where('kode', $kode)->firstOrFail();
        $this->tolakJikaBukanKantahSendiri($request, $dataset);

        foreach ($dataset->uploads as $upload) {
            Storage::disk('local')->delete($upload->path_zip);
        }
        $dataset->delete();

        return response()->json(['message' => 'Dataset berhasil dihapus.']);
    }

    public function bersihkanTemp(): JsonResponse
    {
        Artisan::call('shp:bersihkan-temp', ['--semua' => true]);

        return response()->json(['message' => Artisan::output()]);
    }

    /** Membatasi query dataset ke kantah_id milik user, kecuali user adalah admin (lihat semua). */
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
            abort(403, 'Anda tidak punya akses ke project/kategori ini.');
        }
    }
}