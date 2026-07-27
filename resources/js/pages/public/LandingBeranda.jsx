import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MapContainer, TileLayer, Rectangle } from 'react-leaflet'
import {
  BarChart3, Search, MapPinned, FileBarChart, ShieldCheck, Cpu, AlertTriangle, Filter,
  CheckCircle2, TrendingUp, BookOpen, Landmark, ClipboardCheck, Clock, Newspaper, ArrowRight, Quote,
} from 'lucide-react'
import IndonesiaMap from '../../components/public/IndonesiaMap.jsx'
import StatCard from '../../components/StatCard.jsx'
import AnomaliBarChart from '../../components/AnomaliBarChart.jsx'
import TrendAnomaliChart from '../../components/TrendAnomaliChart.jsx'
import { apiGet } from '../../api/client.js'
import { formatNumber, formatPercent } from '../../utils/format.js'

const HERO_ANOMALI_BOUNDS = [
  [[-6.905, 107.615], [-6.895, 107.628]],
  [[-6.918, 107.632], [-6.910, 107.641]],
  [[-6.928, 107.610], [-6.920, 107.620]],
]

const FEATURES = [
  { icon: Search, color: 'bg-blue-100 text-blue-600', title: 'Deteksi Anomali Otomatis', desc: 'Sistem mendeteksi ketidaksesuaian data secara otomatis dan cepat.' },
  { icon: MapPinned, color: 'bg-emerald-100 text-emerald-600', title: 'Visualisasi Peta Interaktif', desc: 'Peta interaktif menampilkan lokasi anomali secara jelas dan detail.' },
  { icon: FileBarChart, color: 'bg-amber-100 text-amber-600', title: 'Laporan & Monitoring', desc: 'Pantau hasil deteksi dan unduh laporan dengan mudah.' },
  { icon: ShieldCheck, color: 'bg-purple-100 text-purple-600', title: 'Keamanan Data Terjamin', desc: 'Data terenkripsi dan dikelola sesuai standar keamanan BPN.' },
]

const PERIODE_OPTIONS = [
  { value: 'minggu_ini', label: 'Minggu Ini' },
  { value: 'bulan_ini', label: 'Bulan Ini' },
  { value: 'tahun_ini', label: 'Tahun Ini' },
]

const BERITA = [
  {
    title: 'Percepatan Sertifikasi Tanah Melalui Deteksi Anomali Berbasis AI',
    date: '28 Juni 2026',
    desc: 'Kementerian ATR/BPN memperluas cakupan sistem deteksi anomali ke seluruh kantor pertanahan guna mempercepat validasi data bidang tanah.',
  },
  {
    title: 'Kolaborasi Lintas Kementerian untuk Data Pertanahan Terpadu',
    date: '15 Juni 2026',
    desc: 'Integrasi data spasial antar-instansi ditingkatkan untuk mengurangi tumpang tindih pemanfaatan ruang dan bidang tanah.',
  },
  {
    title: 'Capaian Penyelesaian Anomali Bidang Tanah Semester I 2026',
    date: '2 Juni 2026',
    desc: 'Lebih dari 35% temuan anomali telah ditindaklanjuti hingga tahap disetujui pada semester pertama tahun ini.',
  },
]

export default function LandingBeranda() {
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [periode, setPeriode] = useState('bulan_ini')
  const [ringkasan, setRingkasan] = useState(null)
  const [beranda, setBeranda] = useState(null)

  useEffect(() => {
    apiGet('/publik/ringkasan', { periode }).then(setRingkasan)
  }, [periode])

  useEffect(() => {
    apiGet('/beranda').then(setBeranda)
  }, [])

  return (
    <>
      {/* Hero */}
      <section className="relative bg-navy-900 overflow-hidden">
        <div className="max-w-[1600px] mx-auto px-6 lg:px-10 py-14 lg:py-20 grid grid-cols-1 lg:grid-cols-2 gap-10 items-center">
          <div>
            <h1 className="text-3xl sm:text-4xl lg:text-5xl font-extrabold text-white leading-tight">
              Website Deteksi Anomali <br className="hidden sm:block" /> Bidang Tanah BPN
            </h1>
            <div className="w-14 h-1 bg-amber-500 my-5 rounded-full" />
            <p className="text-slate-300 text-sm sm:text-base leading-relaxed max-w-xl">
              Sistem berbasis teknologi untuk mendeteksi potensi anomali pada bidang tanah guna
              mendukung tata kelola pertanahan yang transparan, akurat, dan terpercaya.
            </p>
            <button
              onClick={() => navigate('/deteksi-anomali')}
              className="mt-7 inline-flex items-center gap-2 bg-amber-500 hover:bg-amber-600 text-navy-900 font-semibold text-sm px-6 py-3 rounded-lg transition-colors"
            >
              <BarChart3 size={18} /> Mulai Deteksi Anomali
            </button>
          </div>

          <div className="relative rounded-2xl overflow-hidden border border-white/10 h-64 sm:h-80 lg:h-[360px]">
            <MapContainer center={[-6.917, 107.622]} zoom={15} className="h-full w-full" zoomControl={false} dragging={false} scrollWheelZoom={false} doubleClickZoom={false} touchZoom={false}>
              <TileLayer attribution='&copy; Esri' url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}" />
              {HERO_ANOMALI_BOUNDS.map((b, i) => (
                <Rectangle key={i} bounds={b} pathOptions={{ color: '#DC2626', weight: 2, fillColor: '#DC2626', fillOpacity: 0.45 }} />
              ))}
            </MapContainer>

            <div className="absolute top-4 right-4 bg-red-600 text-white text-xs font-semibold px-3 py-1.5 rounded-lg shadow-lg flex items-center gap-1.5 pointer-events-none">
              <AlertTriangle size={14} /> Anomali Terdeteksi
            </div>

            <div className="absolute bottom-4 left-4 right-4 sm:right-auto sm:w-72 bg-navy-900/95 border border-white/10 rounded-xl p-4 flex gap-3 pointer-events-none">
              <div className="w-9 h-9 rounded-lg bg-blue-500/20 text-blue-400 flex items-center justify-center shrink-0">
                <Cpu size={18} />
              </div>
              <div>
                <p className="text-white text-sm font-semibold">Analisis Cerdas</p>
                <p className="text-slate-400 text-[11px] leading-relaxed mt-0.5">
                  Menggunakan algoritma AI untuk mendeteksi ketidaksesuaian data bidang tanah.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Feature cards */}
      <section className="max-w-[1600px] mx-auto px-6 lg:px-10 -mt-8 relative z-10">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {FEATURES.map((f) => (
            <div key={f.title} className="card p-5">
              <div className={`w-11 h-11 rounded-xl flex items-center justify-center mb-3 ${f.color}`}>
                <f.icon size={20} />
              </div>
              <h3 className="font-semibold text-slate-800 text-sm">{f.title}</h3>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">{f.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Peta sebaran kantor + info deteksi anomali */}
      <section className="max-w-[1600px] mx-auto px-6 lg:px-10 py-14">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <h2 className="font-bold text-slate-900 text-lg flex items-center gap-2">
            <MapPinned size={20} className="text-blue-600" /> Peta Sebaran Kantor Bidang Tanah BPN
          </h2>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari provinsi, kabupaten/kota, atau kantor BPN"
                className="text-sm border border-slate-300 rounded-lg pl-9 pr-3 py-2 w-72 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </div>
            <button className="flex items-center gap-1.5 text-sm border border-slate-300 rounded-lg px-3 py-2 text-slate-600 hover:bg-slate-50">
              <Filter size={15} /> Filter
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-4 gap-4">
          <div className="xl:col-span-3">
            <IndonesiaMap height="600px" onSelectKantor={(k) => navigate(`/peta-anomali/kantor/${k.id}`)} />
          </div>

          {/* Informasi deteksi anomali tambahan */}
          <aside className="xl:col-span-1 space-y-4">
            <div className="card p-4">
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-semibold text-slate-800 text-sm">Informasi Deteksi Anomali</h2>
                <select
                  value={periode}
                  onChange={(e) => setPeriode(e.target.value)}
                  className="text-xs border border-slate-300 rounded-lg px-2 py-1.5 text-slate-600 focus:outline-none"
                >
                  {PERIODE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>

              {ringkasan && (
                <ul className="space-y-3">
                  <li className="flex items-center justify-between">
                    <span className="flex items-center gap-2 text-sm text-slate-600">
                      <TrendingUp size={16} className="text-blue-600" /> Total Deteksi Anomali
                    </span>
                    <span className="text-sm font-bold text-slate-800">{formatNumber(ringkasan.total_deteksi)}</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="flex items-center gap-2 text-sm text-slate-600">
                      <AlertTriangle size={16} className="text-red-600" /> Risiko Tinggi
                    </span>
                    <span className="text-sm font-bold text-red-600">{formatNumber(ringkasan.risiko_tinggi)}</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="flex items-center gap-2 text-sm text-slate-600">
                      <AlertTriangle size={16} className="text-amber-500" /> Risiko Sedang
                    </span>
                    <span className="text-sm font-bold text-amber-600">{formatNumber(ringkasan.risiko_sedang)}</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="flex items-center gap-2 text-sm text-slate-600">
                      <CheckCircle2 size={16} className="text-emerald-600" /> Risiko Rendah
                    </span>
                    <span className="text-sm font-bold text-emerald-600">{formatNumber(ringkasan.risiko_rendah)}</span>
                  </li>
                  <li className="flex items-center justify-between pt-2 border-t border-slate-100">
                    <span className="flex items-center gap-2 text-sm text-slate-600">
                      <CheckCircle2 size={16} className="text-emerald-600" /> Selesai Ditangani
                    </span>
                    <span className="text-sm font-bold text-emerald-600">{formatNumber(ringkasan.selesai_ditangani)}</span>
                  </li>
                </ul>
              )}
            </div>

            <div className="card p-4">
              <h2 className="font-semibold text-slate-800 text-sm mb-3">5 Lokasi Anomali Tertinggi</h2>
              <ol className="space-y-2.5">
                {ringkasan?.top_lokasi.map((l, i) => (
                  <li key={l.nama} className="flex items-center gap-2.5 text-xs">
                    <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center font-semibold shrink-0">{i + 1}</span>
                    <span className="flex-1 text-slate-600 truncate">{l.nama}</span>
                    <span className={`font-bold shrink-0 ${i === 0 ? 'text-red-600' : 'text-slate-700'}`}>{formatNumber(l.jumlah)}</span>
                  </li>
                ))}
              </ol>
            </div>

            <button
              onClick={() => navigate('/peta-anomali')}
              className="w-full flex items-center justify-center gap-2 border border-blue-600 text-blue-600 font-medium text-sm py-2.5 rounded-lg hover:bg-blue-50"
            >
              <BookOpen size={15} /> Lihat Peta Anomali
            </button>
          </aside>
        </div>
      </section>

      {/* Statistik nasional */}
      {beranda && (
        <section className="max-w-[1600px] mx-auto px-6 lg:px-10 pb-4">
          <h2 className="font-bold text-slate-900 text-lg mb-4">Statistik Pertanahan Nasional</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <StatCard icon={Landmark} color="blue" label="Total Bidang" value={formatNumber(beranda.summary.total_bidang)} sub="Se-Indonesia" />
            <StatCard icon={ShieldCheck} color="green" label="Bidang Sehat" value={formatNumber(beranda.summary.bidang_sehat)} sub={formatPercent(beranda.summary.bidang_sehat_pct)} />
            <StatCard icon={AlertTriangle} color="red" label="Bidang Anomali" value={formatNumber(beranda.summary.bidang_anomali)} sub={formatPercent(beranda.summary.bidang_anomali_pct)} />
            <StatCard icon={ClipboardCheck} color="purple" label="Sudah Diperiksa" value={formatNumber(beranda.summary.sudah_diperiksa)} sub={formatPercent(beranda.summary.sudah_diperiksa_pct)} />
            <StatCard icon={Clock} color="slate" label="Belum Diperiksa" value={formatNumber(beranda.summary.belum_diperiksa)} sub={formatPercent(beranda.summary.belum_diperiksa_pct)} />
            <StatCard icon={TrendingUp} color="amber" label="% Kualitas Data" value={formatPercent(beranda.summary.kualitas_data_pct)} sub="Data Berkualitas Baik" />
          </div>
        </section>
      )}

      {/* Distribusi & tren anomali */}
      {beranda && (
        <section className="max-w-[1600px] mx-auto px-6 lg:px-10 py-8">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="card p-5">
              <h2 className="font-semibold text-slate-800 text-sm mb-3">Distribusi 7 Kategori Anomali</h2>
              <AnomaliBarChart data={beranda.distribusi_anomali} total={beranda.summary.bidang_anomali} />
            </div>
            <div className="card p-5">
              <h2 className="font-semibold text-slate-800 text-sm mb-1">Tren Anomali Nasional (6 Bulan Terakhir)</h2>
              <TrendAnomaliChart data={beranda.trend_anomali} />
              <p className="text-xs text-slate-500 mt-2 flex items-center gap-1.5">
                <TrendingUp size={14} className="text-emerald-600" />
                Progres perbaikan keseluruhan mencapai <b>{formatPercent(beranda.progres_perbaikan_pct, 1)}</b> dari target {beranda.target_tahun_pct}% tahun ini.
              </p>
            </div>
          </div>
        </section>
      )}

      {/* Berita & update */}
      <section className="max-w-[1600px] mx-auto px-6 lg:px-10 pb-8">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-bold text-slate-900 text-lg flex items-center gap-2">
            <Newspaper size={20} className="text-blue-600" /> Berita &amp; Update Terbaru
          </h2>
          <button onClick={() => navigate('/informasi/tentang')} className="text-sm text-blue-600 font-medium hover:underline flex items-center gap-1">
            Lihat semua <ArrowRight size={14} />
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {BERITA.map((b) => (
            <div key={b.title} className="card p-5">
              <p className="text-[11px] text-slate-400 font-medium mb-1.5">{b.date}</p>
              <h3 className="font-semibold text-slate-800 text-sm leading-snug">{b.title}</h3>
              <p className="text-xs text-slate-500 mt-2 leading-relaxed">{b.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Kutipan / komitmen layanan */}
      <section className="max-w-[1600px] mx-auto px-6 lg:px-10 pb-14">
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-8 flex flex-col sm:flex-row items-center gap-5 text-center sm:text-left">
          <Quote size={32} className="text-blue-600 shrink-0" />
          <p className="text-sm text-slate-600 leading-relaxed max-w-3xl">
            &ldquo;Melalui deteksi anomali berbasis teknologi, Kementerian ATR/BPN berkomitmen menghadirkan
            data pertanahan yang lebih transparan, akurat, dan mudah diakses oleh seluruh masyarakat
            Indonesia, sejalan dengan semangat <b>Melayani, Profesional, Terpercaya</b>.&rdquo;
          </p>
        </div>
      </section>
    </>
  )
}
