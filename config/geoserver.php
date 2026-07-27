<?php

return [

    /*
    |--------------------------------------------------------------------------
    | Koneksi GeoServer
    |--------------------------------------------------------------------------
    |
    | Semua nilai ini diekspos ke frontend lewat GET /api/peta/layers, supaya
    | frontend TIDAK perlu meng-hardcode URL/workspace/layer GeoServer sendiri
    | (satu sumber kebenaran di backend). URL publik (base_url) adalah yang
    | dipakai browser; rest_url dipakai server-side saja (artisan command
    | geoserver:publish-layer) untuk membuat datastore & publish layer lewat
    | GeoServer REST API.
    |
    */

    // URL publik GeoServer yang bisa diakses langsung oleh browser (WMS/WFS).
    'base_url' => env('GEOSERVER_URL', 'http://localhost:8080/geoserver'),

    // Endpoint REST admin GeoServer (dipakai server-side untuk otomasi publish).
    'rest_url' => env('GEOSERVER_REST_URL', env('GEOSERVER_URL', 'http://localhost:8080/geoserver').'/rest'),

    'username' => env('GEOSERVER_USERNAME', 'admin'),
    'password' => env('GEOSERVER_PASSWORD', 'geoserver'),

    'workspace' => env('GEOSERVER_WORKSPACE', 'bpn_geodashboard'),

    // Nama PostGIS Data Store di dalam workspace di atas.
    'store' => env('GEOSERVER_STORE', 'shp_features_store'),

    // Nama layer yang dipublish dari tabel shp_features.
    'layer' => env('GEOSERVER_LAYER', 'shp_features'),

    /*
    |--------------------------------------------------------------------------
    | Layer kedua: shp_features_validasi
    |--------------------------------------------------------------------------
    |
    | Data KEMBAR hasil impor user ber-type "validator" (lihat migrasi
    | create_shp_features_validasi_table & model ShpFeatureValidasi) — tabel
    | TERPISAH dari shp_features, tapi TETAP di database yang SAMA. Sebuah
    | Data Store GeoServer adalah koneksi ke satu DATABASE (bukan ke satu
    | tabel), jadi layer ini SENGAJA memakai Data Store yang sama dengan
    | shp_features di atas ('store', bukan store baru) — cukup publish
    | feature type kedua yang nativeName-nya menunjuk ke tabel berbeda.
    | Menambah Data Store baru untuk tabel di database yang sama hanya akan
    | membuka connection pool kedua ke DB yang sama tanpa manfaat.
    |
    | BerandaController/PetaController BELUM membaca dari layer ini (lihat
    | catatan di migrasi shp_features_validasi) — publish layer di sini HANYA
    | membuatnya tersedia lewat WMS/WFS di GeoServer; menampilkannya di peta
    | admin adalah langkah terpisah (update PetaController::layers() supaya
    | ikut mengembalikan konfigurasi 'geoserver_validasi' ke frontend, plus
    | <WMSTileLayer> kedua di halaman Peta).
    */
    'layer_validasi' => env('GEOSERVER_LAYER_VALIDASI', 'shp_features_validasi'),

    // Kredensial database yang dipakai GeoServer untuk terhubung ke
    // PostGIS Data Store (biasanya sama dengan koneksi 'pgsql' Laravel).
    'db' => [
        'host' => env('DB_HOST', '127.0.0.1'),
        'port' => env('DB_PORT', '5432'),
        'database' => env('DB_DATABASE', 'bpn_geodashboard'),
        'schema' => env('DB_SCHEMA', 'public'),
        'username' => env('DB_USERNAME', 'postgres'),
        'password' => env('DB_PASSWORD', ''),
    ],
];