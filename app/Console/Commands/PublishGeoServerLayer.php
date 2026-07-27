<?php

namespace App\Console\Commands;

use App\Support\GeoServerPublisher;
use Illuminate\Console\Command;

/**
 * Menghubungkan tabel bidang tanah di PostgreSQL/PostGIS ke GeoServer:
 * membuat workspace (jika belum ada), membuat PostGIS Data Store, lalu
 * mem-publish layernya sehingga otomatis tersedia sebagai WMS (render massal
 * bidang tanah) & WFS (ambil satu fitur, mis. saat baris tabel diklik).
 *
 * Mendukung DUA target/tabel (lihat App\Support\GeoServerPublisher):
 *  - shp_features            (data checker, DEFAULT — perilaku lama, tidak berubah)
 *  - shp_features_validasi   (data validator)
 *
 * Jalankan setelah migrasi PostGIS berhasil (kolom `geom` sudah ada & terisi)
 * dan server GeoServer sudah berjalan:
 *
 *   php artisan geoserver:publish-layer                # hanya shp_features (default, sama seperti sebelumnya)
 *   php artisan geoserver:publish-layer validasi        # hanya shp_features_validasi
 *   php artisan geoserver:publish-layer --semua         # keduanya sekaligus
 *
 * Idempotent — aman dijalankan berulang kali (mis. tiap deploy) untuk
 * memastikan konfigurasi GeoServer tetap sinkron dengan config/geoserver.php.
 *
 * CATATAN: mem-publish layer 'validasi' di sini HANYA membuatnya tersedia di
 * GeoServer (WMS/WFS bisa dipanggil langsung). Menampilkannya di peta admin
 * (frontend) adalah langkah terpisah — update PetaController::layers() untuk
 * ikut mengirim konfigurasi layer ini ke frontend, lihat catatan di
 * config/geoserver.php.
 */
class PublishGeoServerLayer extends Command
{
    protected $signature = 'geoserver:publish-layer
        {target=asli : Target yang dipublish: "asli" (shp_features) atau "validasi" (shp_features_validasi)}
        {--semua : Publish KEDUA target sekaligus (asli & validasi), mengabaikan argumen target}';

    protected $description = 'Publish tabel shp_features dan/atau shp_features_validasi (PostGIS) sebagai layer WMS/WFS di GeoServer';

    public function handle(GeoServerPublisher $publisher): int
    {
        $targets = $this->option('semua') ? ['asli', 'validasi'] : [$this->argument('target')];

        foreach ($targets as $target) {
            if (! in_array($target, ['asli', 'validasi'], true)) {
                $this->error("Target tidak dikenal: '{$target}'. Gunakan 'asli' atau 'validasi'.");

                return self::FAILURE;
            }
        }

        $base = rtrim((string) config('geoserver.base_url'), '/');
        $workspace = config('geoserver.workspace');

        foreach ($targets as $target) {
            $layerKey = $target === 'validasi' ? 'layer_validasi' : 'layer';
            $tabel = $target === 'validasi' ? 'shp_features_validasi' : 'shp_features';

            $this->info("Menghubungkan {$tabel} ke GeoServer sebagai PostGIS Data Store (target: {$target})...");

            try {
                foreach ($publisher->publish($target) as $langkah) {
                    $this->line("  - {$langkah}");
                }
            } catch (\Throwable $e) {
                $this->error('Gagal: '.$e->getMessage());
                $this->warn('Pastikan GEOSERVER_URL/GEOSERVER_REST_URL, GEOSERVER_USERNAME, dan GEOSERVER_PASSWORD di .env sudah benar, dan server GeoServer sudah menyala.');

                return self::FAILURE;
            }

            $qualified = $workspace.':'.config("geoserver.{$layerKey}");

            $this->newLine();
            $this->info("Layer '{$target}' berhasil dipublish:");
            $this->line("  WMS  : {$base}/{$workspace}/wms?service=WMS&version=1.1.0&request=GetMap&layers={$qualified}");
            $this->line("  WFS  : {$base}/{$workspace}/wfs?service=WFS&version=2.0.0&request=GetFeature&typeName={$qualified}&outputFormat=application/json");
            $this->newLine();
        }

        return self::SUCCESS;
    }
}