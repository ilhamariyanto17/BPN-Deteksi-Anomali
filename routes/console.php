<?php

use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Schedule;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

// Bersihkan otomatis sisa folder ekstraksi sementara SHP yang tertinggal dari
// proses import yang mati paksa (lihat App\Console\Commands\BersihkanShpTemp).
// Butuh `php artisan schedule:work` (lokal) atau cron `* * * * * php artisan schedule:run`
// (produksi) supaya benar-benar jalan otomatis.
Schedule::command('shp:bersihkan-temp')->hourly();
