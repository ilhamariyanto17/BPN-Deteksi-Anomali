<?php

use Illuminate\Support\Facades\Route;

/*
|--------------------------------------------------------------------------
| Web Routes
|--------------------------------------------------------------------------
| UI (React) dan API sekarang disatukan dalam satu aplikasi Laravel.
| Semua request selain /api/* dan /sanctum/* dilayani oleh SPA React
| (resources/js/main.jsx) lewat view app.blade.php, sehingga routing
| di sisi client (react-router-dom) tetap berfungsi saat reload/deep-link.
*/
Route::view('/{any}', 'app')
    ->where('any', '^(?!api|sanctum|storage).*$')
    ->name('spa');
