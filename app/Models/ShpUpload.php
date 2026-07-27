<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class ShpUpload extends Model
{
    use HasFactory;

    protected $fillable = [
        'dataset_id', 'nama_file_asli', 'path_zip', 'ukuran_bytes', 'crs_asal',
        'status', 'pesan_error', 'jumlah_fitur', 'jumlah_anomali',
        'diunggah_oleh', 'diunggah_pada', 'tipe_data',
    ];

    protected $casts = [
        'diunggah_pada' => 'datetime',
    ];

    public function dataset(): BelongsTo
    {
        return $this->belongsTo(ShpDataset::class, 'dataset_id');
    }

    /** Fitur hasil upload ini kalau tipe_data = 'checker' (tabel shp_features). */
    public function features(): HasMany
    {
        return $this->hasMany(ShpFeature::class, 'upload_id');
    }

    /** Fitur hasil upload ini kalau tipe_data = 'validator' (tabel shp_features_validasi). */
    public function featuresValidasi(): HasMany
    {
        return $this->hasMany(ShpFeatureValidasi::class, 'upload_id');
    }
}