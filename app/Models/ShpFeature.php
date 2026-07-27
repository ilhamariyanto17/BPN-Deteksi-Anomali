<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Facades\DB;

class ShpFeature extends Model
{
    use HasFactory;

    protected $fillable = [
        'dataset_id', 'upload_id',
        'kode_wilayah', 'kecamatan', 'kelurahan', 'tipe_hak', 'tipe_produk', 'tahun', 'nib',
        'luas_tertulis', 'luas_peta', 'sumber_geom', 'alat_ukur', 'penggunaan', 'metode_ukur',
        'overlap_ga', 'batas_adm', 'luas_su', 'lu_tdk_wajib', 'non_bidang', 'bid_tdk_tepat',
        'potong_tahun', 'keterangan',
        'center_lat', 'center_lng', 'jumlah_vertex',
        'selisih_luas', 'selisih_persen', 'status_anomali', 'tingkat_keparahan', 'jenis_anomali',
        // Kolom boolean per jenis anomali (lihat KOLOM_JENIS_ANOMALI) — dipakai
        // GeoServer/CQL_FILTER untuk memfilter peta, karena kolom `jenis_anomali`
        // (JSON) di atas tidak bisa difilter langsung lewat CQL.
        'anomali_overlap_gap', 'anomali_non_bidang', 'anomali_luar_adm', 'anomali_bidang_tdk_tepat',
        'anomali_luas_tdk_sesuai_su', 'anomali_bentuk_tdk_seragam', 'anomali_luas_tdk_wajar',
    ];

    protected $casts = [
        'jenis_anomali' => 'array',
    ];

    /**
     * Scope: sertakan geometry (kolom PostGIS `geom`) dalam bentuk GeoJSON
     * text pada select, lewat ST_AsGeoJSON(). Geometry TIDAK di-select secara
     * default (query list/tabel besar tidak perlu geometry sama sekali —
     * rendering massal dilakukan GeoServer lewat WMS), jadi scope ini hanya
     * dipakai saat memang perlu mengembalikan satu/beberapa fitur lengkap
     * dengan bentuknya (mis. endpoint fallback tanpa GeoServer, atau ekspor).
     */
    public function scopeDenganGeometri(Builder $query): Builder
    {
        return $query->addSelect([
            'shp_features.*',
            DB::raw('ST_AsGeoJSON(geom) as geom_geojson'),
        ]);
    }

    /** Scope: batasi ke fitur yang memang punya geometry (geom IS NOT NULL). */
    public function scopePunyaGeometri(Builder $query): Builder
    {
        return $query->whereNotNull('geom');
    }

    /**
     * Accessor: decode kolom `geom_geojson` (hasil ST_AsGeoJSON via
     * scopeDenganGeometri) menjadi array GeoJSON, kompatibel dengan pemakaian
     * lama `$feature->geometry`. Bernilai null jika query tidak memakai
     * scopeDenganGeometri() / fitur tidak punya geometry.
     */
    public function getGeometryAttribute(): ?array
    {
        $raw = $this->attributes['geom_geojson'] ?? null;

        return $raw ? json_decode($raw, true) : null;
    }

    /** Label manusiawi untuk tiap kode jenis anomali (dipakai di frontend & ekspor CSV). */
    public const LABEL_JENIS_ANOMALI = [
        'overlap_gap' => 'Overlap-gap',
        'non_bidang' => 'Non Bidang',
        'luar_adm' => 'Di luar ADM',
        'bidang_tdk_tepat' => 'Bidang tidak tepat',
        'luas_tdk_sesuai_su' => 'Luas tidak sesuai SU',
        'bentuk_tdk_seragam' => 'Bentuk bidang tidak seragam',
        'luas_tdk_wajar' => 'Luas bidang tidak wajar',
    ];

    /**
     * Kode jenis anomali -> nama kolom boolean scalar-nya (lihat migrasi
     * add_jenis_anomali_flags_to_shp_features). Satu sumber kebenaran dipakai
     * baik oleh ShpImportService (mengisi kolomnya saat impor) maupun
     * PetaController (merakit CQL_FILTER WMS & filter tabel Eloquent) —
     * supaya kalau kode/kolom berubah, cukup diubah di satu tempat ini.
     */
    /**
     * Daftar kolom eksplisit yang SAMA-SAMA ada (dan dipakai aplikasi) di
     * `shp_features` maupun `shp_features_validasi` — dipakai BerandaController
     * saat menggabungkan kedua tabel lewat UNION ALL (lihat
     * BerandaController::queryGabungan()).
     *
     * PENTING: UNION (ALL) di PostgreSQL mencocokkan kolom berdasarkan URUTAN
     * POSISI, bukan nama — dan urutan kolom FISIK kedua tabel ini TIDAK SAMA,
     * karena `shp_features` terbentuk dari 5 migrasi ALTER TABLE bertahap
     * (kolom jenis_anomali/status_anomali/tingkat_keparahan, kolom geom
     * PostGIS, dan 7 kolom boolean anomali_* semuanya ditambahkan belakangan
     * di ujung tabel), sedangkan `shp_features_validasi` dibuat sekali jadi
     * dalam satu migrasi dengan urutan kolom yang berbeda. Karena itu KEDUA
     * sisi query UNION harus SELALU pakai ->select(self::KOLOM_UNTUK_UNION)
     * eksplisit ini (BUKAN `select('*')`), supaya posisi kolom kedua sisi
     * union selalu cocok. Kolom lama `geometry` (JSON, peninggalan sebelum
     * migrasi ke PostGIS) sengaja TIDAK diikutkan karena sudah tidak dipakai
     * ($fillable) dan tidak ada di shp_features_validasi.
     */
    public const KOLOM_UNTUK_UNION = [
        'id', 'dataset_id', 'upload_id',
        'kode_wilayah', 'kecamatan', 'kelurahan', 'tipe_hak', 'tipe_produk', 'tahun', 'nib',
        'luas_tertulis', 'luas_peta', 'luas_su', 'sumber_geom', 'alat_ukur', 'penggunaan', 'metode_ukur',
        'overlap_ga', 'batas_adm', 'lu_tdk_wajib', 'non_bidang', 'bid_tdk_tepat', 'potong_tahun', 'keterangan',
        'center_lat', 'center_lng', 'jumlah_vertex',
        'selisih_luas', 'selisih_persen', 'status_anomali', 'tingkat_keparahan', 'jenis_anomali',
        'anomali_overlap_gap', 'anomali_non_bidang', 'anomali_luar_adm', 'anomali_bidang_tdk_tepat',
        'anomali_luas_tdk_sesuai_su', 'anomali_bentuk_tdk_seragam', 'anomali_luas_tdk_wajar',
        'created_at', 'updated_at',
    ];

    public const KOLOM_JENIS_ANOMALI = [
        'overlap_gap' => 'anomali_overlap_gap',
        'non_bidang' => 'anomali_non_bidang',
        'luar_adm' => 'anomali_luar_adm',
        'bidang_tdk_tepat' => 'anomali_bidang_tdk_tepat',
        'luas_tdk_sesuai_su' => 'anomali_luas_tdk_sesuai_su',
        'bentuk_tdk_seragam' => 'anomali_bentuk_tdk_seragam',
        'luas_tdk_wajar' => 'anomali_luas_tdk_wajar',
    ];

    public function dataset(): BelongsTo
    {
        return $this->belongsTo(ShpDataset::class, 'dataset_id');
    }

    public function upload(): BelongsTo
    {
        return $this->belongsTo(ShpUpload::class, 'upload_id');
    }

    /**
     * Representasi GeoJSON Feature, siap dipakai Leaflet (L.geoJSON).
     * Hanya berisi geometry kalau query sebelumnya memakai scopeDenganGeometri()
     * — kalau tidak, 'geometry' akan bernilai null (dipakai untuk kasus di
     * mana geometry sengaja tidak diambil, mis. pratinjau ringan).
     */
    public function toGeoJsonFeature(): array
    {
        return [
            'type' => 'Feature',
            'geometry' => $this->geometry,
            'properties' => $this->toAtributArray(),
        ];
    }

    /**
     * Atribut BPN (NIB, kecamatan, kelurahan, tipe hak, luas, status anomali,
     * dst) TANPA geometry — dipakai untuk endpoint tabel/daftar bidang yang
     * bisa berisi ratusan ribu baris. Rendering peta untuk kasus ini
     * dilakukan GeoServer (WMS); geometry per-baris hanya diambil terpisah
     * lewat WFS saat pengguna benar-benar memilih satu baris (lihat
     * PetaController::fiturSatuan / frontend src/api/geoserver.js).
     */
    public function toAtributArray(): array
    {
        return [
            'id' => $this->id,
            'dataset_id' => $this->dataset_id,
            'nib' => $this->nib,
            'kode_wilayah' => $this->kode_wilayah,
            'kecamatan' => $this->kecamatan,
            'kelurahan' => $this->kelurahan,
            'tipe_hak' => $this->tipe_hak,
            'tipe_produk' => $this->tipe_produk,
            'tahun' => $this->tahun,
            'luas_tertulis' => $this->luas_tertulis,
            'luas_peta' => $this->luas_peta,
            'luas_su' => $this->luas_su,
            'selisih_luas' => $this->selisih_luas,
            'selisih_persen' => $this->selisih_persen,
            'status_anomali' => $this->status_anomali,
            'tingkat_keparahan' => $this->tingkat_keparahan,
            'jenis_anomali' => $this->jenis_anomali ?? [],
            'jenis_anomali_label' => array_map(
                fn ($kode) => self::LABEL_JENIS_ANOMALI[$kode] ?? $kode,
                $this->jenis_anomali ?? []
            ),
            'center_lat' => $this->center_lat,
            'center_lng' => $this->center_lng,
            'jumlah_vertex' => $this->jumlah_vertex,
        ];
    }
}