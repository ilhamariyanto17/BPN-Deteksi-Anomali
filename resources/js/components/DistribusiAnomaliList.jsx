import { useMemo } from 'react'
import { Info, ChevronRight } from 'lucide-react'
import { formatNumber, formatPercent } from '../utils/format.js'

/**
 * Panel "Distribusi 7 Kategori Anomali" gaya list (dropdown "Semua Kategori"
 * + baris kategori dengan progress bar persentase) — pengganti tampilan bar
 * chart lama (lihat AnomaliBarChart.jsx) di halaman Beranda admin, sesuai
 * desain referensi.
 *
 * AnomaliBarChart.jsx TIDAK dihapus/diubah — komponen itu tetap dipakai di
 * LandingBeranda publik & tempat lain, komponen ini murni tambahan.
 *
 * Props sengaja disamakan dengan AnomaliBarChart (data/total/selectedKode/
 * onSelectKode) supaya tinggal tukar komponennya saja di Dashboard.jsx tanpa
 * mengubah logic filter peta (CQL_FILTER WMS) yang sudah ada.
 *
 * CATATAN: sebelumnya komponen ini men-slice ke 5 kategori teratas dulu, baru
 * memunculkan sisanya lewat tombol "Lihat Selengkapnya" yang meng-expand list
 * ini sendiri (lihat riwayat JUMLAH_DEFAULT_TAMPIL/tampilkanSemua). Sekarang
 * SEMUA 7 kategori langsung dirender tanpa collapse — "Lihat Selengkapnya" di
 * bawah list tetap ada, tapi fungsinya sudah berubah jadi tautan navigasi ke
 * halaman Project (/admin/import-data), BUKAN expand/collapse lagi.
 */
export default function DistribusiAnomaliList({ data, total, selectedKode, onSelectKode }) {
  const sorted = useMemo(() => [...data].sort((a, b) => b.jumlah - a.jumlah), [data])

  function pilihKode(kode) {
    onSelectKode?.(selectedKode === kode ? null : kode)
  }

  return (
    <div className="space-y-3 h-full flex flex-col">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5">
            <span className="text-2xl font-bold text-slate-800">{formatNumber(total)}</span>
            <span className="text-[11px] text-slate-500">Total Anomali</span>
            <Info size={12} className="text-slate-300" />
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5 max-w-[220px]">
            Menampilkan semua kategori anomali di peta. Pilih salah satu kategori untuk melihat rinciannya.
          </p>
        </div>
        <select
          value={selectedKode ?? ''}
          onChange={(e) => onSelectKode?.(e.target.value || null)}
          className="text-xs border border-slate-300 rounded-lg px-2 py-1.5 bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500/40 max-w-[150px] shrink-0"
        >
          <option value="">Semua Kategori</option>
          {sorted.map((d) => (
            <option key={d.kode} value={d.kode}>{d.nama}</option>
          ))}
        </select>
      </div>

      <div className="flex-1 flex flex-col justify-center">
        <div className="grid grid-cols-[1fr_56px_88px] gap-2 text-[11px] font-medium text-slate-400 pb-1.5 border-b border-slate-100">
          <span>Kategori</span>
          <span className="text-right">Jumlah</span>
          <span className="text-right">Persentase</span>
        </div>

        <ul>
          {sorted.map((d) => {
            const aktif = selectedKode === d.kode
            return (
              <li key={d.kode}>
                <button
                  type="button"
                  onClick={() => pilihKode(d.kode)}
                  className={`w-full grid grid-cols-[1fr_56px_88px] gap-2 items-center py-2 border-b border-slate-50 last:border-0 text-left rounded-md transition ${
                    aktif ? 'bg-slate-50' : 'hover:bg-slate-50'
                  }`}
                >
                  <span className="flex items-center gap-1.5 min-w-0 text-xs">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: d.warna, opacity: selectedKode && !aktif ? 0.35 : 1 }}
                    />
                    <span className={`truncate ${aktif ? 'text-slate-800 font-semibold' : 'text-slate-600'}`}>{d.nama}</span>
                  </span>
                  <span className="text-xs text-slate-500 text-right">{formatNumber(d.jumlah)}</span>
                  <span className="flex items-center gap-1.5 justify-end">
                    <span className="w-10 h-1.5 rounded-full bg-slate-100 overflow-hidden shrink-0">
                      <span
                        className="block h-full rounded-full"
                        style={{
                          width: `${Math.min(100, d.persentase)}%`,
                          backgroundColor: d.warna,
                          opacity: selectedKode && !aktif ? 0.35 : 1,
                        }}
                      />
                    </span>
                    <span className="text-[11px] text-slate-500 w-9 text-right shrink-0">{formatPercent(d.persentase, 2)}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
        </div>

      {/* Bukan expand/collapse lagi — langsung navigasi ke halaman Project
          (ImporData.jsx), tempat rincian per project/dataset bisa dilihat. */}
      <a
        href="/admin/impor-data"
        className="text-xs text-blue-600 font-medium flex items-center gap-0.5 hover:underline mt-auto pt-1"
      >
        Lihat Selengkapnya <ChevronRight size={14} />
      </a>
    </div>
  )
}