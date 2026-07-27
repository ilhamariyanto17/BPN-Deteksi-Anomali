<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Foundation\Auth\User as Authenticatable;
use Illuminate\Notifications\Notifiable;
use Laravel\Sanctum\HasApiTokens;

class User extends Authenticatable
{
    use HasApiTokens, HasFactory, Notifiable;

    protected $fillable = [
        'name', 'username', 'email', 'password', 'role', 'kantah_id', 'type', 'is_active',
    ];

    protected $hidden = [
        'password', 'remember_token',
    ];

    protected function casts(): array
    {
        return [
            'password' => 'hashed',
            'is_active' => 'boolean',
        ];
    }

    public function kantah(): BelongsTo
    {
        return $this->belongsTo(Kantah::class);
    }

    public function isAdmin(): bool
    {
        return $this->role === 'admin';
    }

    /**
     * `type` (admin | checker | validator) mengatur MENU/alur kerja setelah
     * login — dimensi TERPISAH dari `role`/`isAdmin()` di atas yang mengatur
     * isolasi data per kantah. Jangan pakai method ini untuk keputusan
     * scoping data (tetap pakai isAdmin()/kantah_id untuk itu).
     */
    public function isChecker(): bool
    {
        return $this->type === 'checker';
    }

    public function isValidator(): bool
    {
        return $this->type === 'validator';
    }

    /**
     * Data yang ditampilkan setelah login / lewat GET /me — SENGAJA tidak
     * memakai $this->toArray() langsung supaya kolom sensitif (password,
     * remember_token) tidak pernah ikut ter-serialize meski suatu saat
     * $hidden lupa disesuaikan.
     */
    public function toProfilArray(): array
    {
        return [
            'id' => $this->id,
            'name' => $this->name,
            'username' => $this->username,
            'role' => $this->role,
            'type' => $this->type,
            'is_active' => $this->is_active,
            'kantah' => $this->kantah ? [
                'id' => $this->kantah->id,
                'kode' => $this->kantah->kode,
                'nama' => $this->kantah->nama,
                'wilayah' => $this->kantah->wilayah,
            ] : null,
        ];
    }
}