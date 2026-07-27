import { Info, ChevronRight } from 'lucide-react'
import { formatNumber } from '../utils/format.js'

const RADIUS = 52
const STROKE = 10
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

function labelKualitas(pct) {
  if (pct == null) return { teks: null, warna: '#94A3B8', trek: '#F1F5F9' }
  if (pct >= 90) return { teks: 'Sangat Baik', warna: '#10B981', trek: '#D1FAE5' }
  if (pct >= 75) return { teks: 'Baik', warna: '#F59E0B', trek: '#FEF3C7' }
  return { teks: 'Perlu Perhatian', warna: '#EF4444', trek: '#FEE2E2' }
}

/**
 * Kartu "Overall Accuracy" di beranda — donut persentase temuan checker
 * (shp_features) yang dikonfirmasi sama oleh validator (shp_features_validasi).
 * Lihat catatan ASUMSI skema di BerandaController::akurasiValidasi() — kalau
 * backend belum bisa menghitungnya (kolom penghubung belum ada), `akurasi`
 * berisi semua null dan kartu ini menampilkan state "Data belum tersedia"
 * alih-alih angka palsu.
 */
export default function OverallAccuracyCard({ akurasi, detailHref = '#' }) {
  const pct = akurasi?.persentase ?? null
  const { teks: labelTeks, warna, trek } = labelKualitas(pct)
  const dashOffset = pct == null ? CIRCUMFERENCE : CIRCUMFERENCE * (1 - pct / 100)

  return (
    <div className="card p-4 h-full flex flex-col">
      <div className="flex items-center gap-1">
        <h2 className="font-semibold text-slate-800 text-sm">Overall Accuracy</h2>
        <Info size={12} className="text-slate-300" />
      </div>
      <p className="text-[11px] text-slate-400 mb-2">Deteksi Anomali Setelah Divalidasi</p>

      <div className="flex-1 flex flex-col items-center justify-center py-1">
        <div className="relative w-[132px] h-[132px]">
          <svg viewBox="0 0 132 132" className="w-full h-full -rotate-90">
            <circle cx="66" cy="66" r={RADIUS} fill="none" stroke={trek} strokeWidth={STROKE} />
            {pct != null && (
              <circle
                cx="66" cy="66" r={RADIUS} fill="none"
                stroke={warna}
                strokeWidth={STROKE}
                strokeLinecap="round"
                strokeDasharray={CIRCUMFERENCE}
                strokeDashoffset={dashOffset}
              />
            )}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-xl font-bold text-slate-800">{pct != null ? `${pct.toFixed(2).replace('.', ',')}%` : '-'}</span>
            <span className="text-[10px] text-slate-400">Akurasi</span>
          </div>
        </div>
        {labelTeks && (
          <span className="mt-2 px-2 py-0.5 rounded-full text-[11px] font-medium" style={{ backgroundColor: trek, color: warna }}>
            {labelTeks}
          </span>
        )}
      </div>

      {akurasi?.total ? (
        <div className="grid grid-cols-3 gap-1 text-center pt-2 border-t border-slate-100">
          <div>
            <p className="text-sm font-bold text-emerald-600">{formatNumber(akurasi.benar)}</p>
            <p className="text-[10px] text-slate-400">Benar</p>
          </div>
          <div>
            <p className="text-sm font-bold text-red-500">{formatNumber(akurasi.salah)}</p>
            <p className="text-[10px] text-slate-400">Salah</p>
          </div>
          <div>
            <p className="text-sm font-bold text-slate-700">{formatNumber(akurasi.total)}</p>
            <p className="text-[10px] text-slate-400">Total</p>
          </div>
        </div>
      ) : (
        <p className="text-[11px] text-slate-400 text-center pt-2 border-t border-slate-100">Data belum tersedia</p>
      )}

      <a href={detailHref} className="text-xs text-blue-600 font-medium flex items-center gap-0.5 hover:underline mt-2 justify-center">
        Lihat Detail Validasi <ChevronRight size={14} />
      </a>
    </div>
  )
}