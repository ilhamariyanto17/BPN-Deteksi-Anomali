import { useEffect, useState } from 'react'
import { Database, ShieldCheck, AlertTriangle, PieChart as PieIcon, ClipboardCheck, Clock, Trophy, ChevronRight } from 'lucide-react'
import Topbar from '../components/Topbar.jsx'
import StatCard from '../components/StatCard.jsx'
import AnomaliBarChart from '../components/AnomaliBarChart.jsx'
import TrendAnomaliChart from '../components/TrendAnomaliChart.jsx'
import ProgressBar from '../components/ProgressBar.jsx'
import MapView from '../components/MapView.jsx'
import { apiGet } from '../api/client.js'
import { formatNumber, formatPercent } from '../utils/format.js'

const ALUR_ICON_COLOR = {
  Detected: 'bg-red-100 text-red-600',
  Verified: 'bg-amber-100 text-amber-600',
  Assigned: 'bg-blue-100 text-blue-600',
  Corrected: 'bg-emerald-100 text-emerald-600',
  Approved: 'bg-emerald-600 text-white',
}

export default function Beranda() {
  const [data, setData] = useState(null)
  const [geojson, setGeojson] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let mounted = true
    Promise.all([apiGet('/beranda'), apiGet('/peta/bidang', { limit: 80 })]).then(([beranda, peta]) => {
      if (!mounted) return
      setData(beranda)
      setGeojson(peta)
      setLoading(false)
    })
    return () => { mounted = false }
  }, [])

  if (loading || !data) {
    return (
      <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">Memuat data dashboard...</div>
    )
  }

  const { summary, distribusi_anomali, top_kecamatan, trend_anomali, ranking_prioritas, alur_pemeriksaan, insight, indeks_prioritas } = data
  const maxKecamatan = Math.max(...top_kecamatan.map((k) => k.total_anomali))

  return (
    <>
      <Topbar title="GeoDashboard Anomali Bidang Tanah" subtitle="Badan Pertanahan Nasional" />

      <main className="flex-1 p-4 sm:p-6 space-y-4">
        {/* Stat cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
          <StatCard icon={Database} color="blue" label="Total Bidang" value={formatNumber(summary.total_bidang)} sub="100% dari keseluruhan" />
          <StatCard icon={ShieldCheck} color="green" label="Bidang Sehat" value={formatNumber(summary.bidang_sehat)} sub={formatPercent(summary.bidang_sehat_pct)} />
          <StatCard icon={AlertTriangle} color="red" label="Bidang Anomali" value={formatNumber(summary.bidang_anomali)} sub={formatPercent(summary.bidang_anomali_pct)} />
          <StatCard icon={PieIcon} color="amber" label="% Kualitas Data" value={formatPercent(summary.kualitas_data_pct)} sub="Data Berkualitas Baik" />
          <StatCard icon={ClipboardCheck} color="purple" label="Sudah Diperiksa" value={formatNumber(summary.sudah_diperiksa)} sub={`${formatPercent(summary.sudah_diperiksa_pct)} bidang`} />
          <StatCard icon={Clock} color="slate" label="Belum Diperiksa" value={formatNumber(summary.belum_diperiksa)} sub={formatPercent(summary.belum_diperiksa_pct)} />
        </div>

        {/* Map + right column */}
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
          <div className="xl:col-span-2 card p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-semibold text-slate-800 text-sm">Peta Sebaran Anomali</h2>
              <a href="/peta" className="text-xs text-blue-600 font-medium flex items-center gap-0.5 hover:underline">
                Buka WebGIS <ChevronRight size={14} />
              </a>
            </div>
            <MapView geojson={geojson} height="420px" />
          </div>

          <div className="space-y-4">
            <div className="card p-4">
              <h2 className="font-semibold text-slate-800 text-sm mb-3">Distribusi 7 Kategori Anomali</h2>
              <AnomaliBarChart data={distribusi_anomali} total={summary.bidang_anomali} />
            </div>

            <div className="card p-4">
              <h2 className="font-semibold text-slate-800 text-sm mb-3">Top 10 Kecamatan</h2>
              {top_kecamatan.length === 0 && (
                <p className="text-xs text-slate-400">Belum ada anomali tercatat untuk cakupan Anda.</p>
              )}
              <ul className="space-y-2">
                {top_kecamatan.map((k, i) => (
                  <li key={k.nama} className="flex items-center gap-2 text-xs">
                    <span className="w-4 text-slate-400 shrink-0">{i + 1}.</span>
                    <span className="w-16 shrink-0 text-slate-700 truncate">{k.nama}</span>
                    <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div className="h-full bg-red-400 rounded-full" style={{ width: `${(k.total_anomali / maxKecamatan) * 100}%` }} />
                    </div>
                    <span className="w-14 text-right text-slate-500 shrink-0">{formatNumber(k.total_anomali)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>

        {/* Trend + indeks prioritas */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 card p-4">
            <h2 className="font-semibold text-slate-800 text-sm mb-1">Trend Anomali (6 Bulan Terakhir)</h2>
            <TrendAnomaliChart data={trend_anomali} />
          </div>
          <div className="card p-4 flex flex-col items-center justify-center text-center bg-gradient-to-br from-amber-50 to-white">
            <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center text-amber-500 mb-2">
              <Trophy size={24} />
            </div>
            <p className="text-xs text-slate-500 mb-1">Wilayah dengan prioritas perbaikan tertinggi</p>
            <p className="text-lg font-bold text-slate-800">
              {indeks_prioritas.kecamatan ? `Kec. ${indeks_prioritas.kecamatan}` : 'Belum ada data anomali'}
            </p>
            <p className="text-2xl font-bold text-red-500 mt-1">
              {indeks_prioritas.skor ?? 0} <span className="text-sm text-slate-400 font-normal">/ 100</span>
            </p>
          </div>
        </div>

        {/* Ranking, alur, insight */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="card p-4 overflow-x-auto">
            <h2 className="font-semibold text-slate-800 text-sm mb-3">Ranking Prioritas Wilayah</h2>
            {ranking_prioritas.length === 0 && (
              <p className="text-xs text-slate-400">Belum ada anomali tercatat untuk cakupan Anda.</p>
            )}
            <table className="w-full text-xs">
              <thead>
                <tr className="text-slate-400 text-left border-b border-slate-100">
                  <th className="py-1.5 font-medium">#</th>
                  <th className="py-1.5 font-medium">Kecamatan</th>
                  <th className="py-1.5 font-medium text-right">Anomali</th>
                  <th className="py-1.5 font-medium text-right">Skor</th>
                </tr>
              </thead>
              <tbody>
                {ranking_prioritas.map((r, i) => (
                  <tr key={r.nama} className="border-b border-slate-50 last:border-0">
                    <td className="py-2 text-slate-400">{i + 1}</td>
                    <td className="py-2 text-slate-700 font-medium">{r.nama}</td>
                    <td className="py-2 text-right text-slate-500">{formatNumber(r.total_anomali)}</td>
                    <td className="py-2 text-right font-semibold text-red-500">{r.skor_prioritas}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card p-4">
            <h2 className="font-semibold text-slate-800 text-sm mb-3">Alur Pemeriksaan &amp; Perbaikan Data</h2>
            <div className="space-y-3">
              {alur_pemeriksaan.map((a) => (
                <div key={a.status} className="flex items-center gap-3">
                  <span className={`w-8 h-8 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${ALUR_ICON_COLOR[a.status]}`}>
                    {a.persen.toFixed(0)}%
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="flex justify-between text-xs mb-0.5">
                      <span className="text-slate-600 font-medium">{a.label}</span>
                      <span className="text-slate-400">{formatNumber(a.jumlah)}</span>
                    </div>
                    <ProgressBar value={a.persen} colorClass="bg-blue-500" height="h-1.5" />
                  </div>
                </div>
              ))}
              <div className="pt-2 border-t border-slate-100">
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-slate-600 font-medium">Progres Perbaikan Keseluruhan</span>
                  <span className="font-semibold text-blue-600">{formatPercent(data.progres_perbaikan_pct, 1)}</span>
                </div>
                <ProgressBar value={data.progres_perbaikan_pct} colorClass="bg-blue-600" />
                <p className="text-[11px] text-slate-400 mt-1">Target Tahun 2024: {data.target_tahun_pct}%</p>
              </div>
            </div>
          </div>

          <div className="card p-4">
            <h2 className="font-semibold text-slate-800 text-sm mb-3">Insight &amp; Rekomendasi</h2>
            {insight.length === 0 && (
              <p className="text-xs text-slate-400">Belum ada cukup data untuk insight otomatis.</p>
            )}
            <ul className="space-y-3">
              {insight.map((text, i) => (
                <li key={i} className="flex gap-2.5 text-xs text-slate-600 leading-relaxed">
                  <span className="w-5 h-5 rounded-md bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 text-[10px] font-bold mt-0.5">
                    {i + 1}
                  </span>
                  {text}
                </li>
              ))}
            </ul>
            <a href="/analitik" className="mt-3 inline-flex items-center gap-1 text-xs text-blue-600 font-medium hover:underline">
              Lihat analisis detail <ChevronRight size={13} />
            </a>
          </div>
        </div>
      </main>
    </>
  )
}