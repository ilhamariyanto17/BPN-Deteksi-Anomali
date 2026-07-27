import { useEffect, useMemo, useState, useCallback } from 'react'
import { MapContainer, TileLayer, WMSTileLayer, CircleMarker, ScaleControl } from 'react-leaflet'
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, Cell,
} from 'recharts'
import {
  Search, Filter, Download, Eye, History, X, FileDown,
  Layers, GitCompareArrows, ChevronLeft, ChevronRight, ChevronUp, ChevronDown, ChevronsUpDown, MapPin, PieChart,
} from 'lucide-react'
import { apiListValidatorDataset, apiBandingkanValidator } from '../../api/client.js'
import { buildWmsLayerProps } from '../../api/geoserver.js'
import { formatNumber, formatArea, formatPercent } from '../../utils/format.js'
import ProgressBar from '../../components/ProgressBar.jsx'
import LaporanCetakValidator from './LaporanCetakValidator.jsx'

const TAB_LIST = [
  { key: 'tumpang_tindih', label: 'Sama-sama Anomali', dot: 'bg-purple-500' },
  { key: 'unik_a', label: 'Hanya Terdeteksi Plugin', dot: 'bg-blue-500' },
  { key: 'unik_b', label: 'Hanya Terdeteksi Manual', dot: 'bg-emerald-500' },
  // { key: 'terlewat_plugin', label: 'Terlewat oleh Plugin', dot: 'bg-red-500' },
  { key: 'terlewat_plugin', label: 'Perbedaan Data', dot: 'bg-red-500' },
  { key: 'sehat_keduanya', label: 'Sehat di Keduanya', dot: 'bg-slate-400' },
]

// 7 jenis anomali (satu sumber kebenaran dipakai dropdown filter & chart di
// drawer detail) — kode SENGAJA sama persis dengan ShpFeature::LABEL_JENIS_ANOMALI
// di backend, supaya array `jenis_anomali_a`/`jenis_anomali_b` pada tiap baris
// hasil /validator/bandingkan bisa langsung dicocokkan ke sini.
const JENIS_ANOMALI_META = [
  { kode: 'overlap_gap', label: 'Overlap-gap', warna: '#DC2626' },
  { kode: 'non_bidang', label: 'Non Bidang', warna: '#EA580C' },
  { kode: 'luar_adm', label: 'Di luar ADM', warna: '#D97706' },
  { kode: 'bidang_tdk_tepat', label: 'Bidang tidak tepat', warna: '#CA8A04' },
  { kode: 'luas_tdk_sesuai_su', label: 'Luas tidak sesuai SU', warna: '#65A30D' },
  { kode: 'bentuk_tdk_seragam', label: 'Bentuk bidang tidak seragam', warna: '#0D9488' },
  { kode: 'luas_tdk_wajar', label: 'Luas bidang tidak wajar', warna: '#7C3AED' },
]

const STATUS_BADGE = {
  tumpang_tindih: 'bg-purple-100 text-purple-700',
  unik_a: 'bg-blue-100 text-blue-700',
  unik_b: 'bg-emerald-100 text-emerald-700',
  terlewat_plugin: 'bg-red-100 text-red-700',
  sehat_keduanya: 'bg-slate-100 text-slate-600',
}

const STATUS_LABEL = {
  tumpang_tindih: 'Sama-sama Anomali',
  unik_a: 'Hanya Plugin',
  unik_b: 'Hanya Visual',
  terlewat_plugin: 'Terlewat Plugin',
  sehat_keduanya: 'Sehat Keduanya',
}

const JAKARTA_CENTER = [-6.9, 107.55] // fallback: sekitar Bandung Raya

function downloadCsv(filename, rows) {
  if (!rows.length) return
  const header = Object.keys(rows[0])
  const body = rows.map((r) => header.map((h) => `"${String(r[h] ?? '').replace(/"/g, '""')}"`).join(','))
  const csv = [header.join(','), ...body].join('\r\n')
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

/**
 * Ambil SEMUA baris (lintas-halaman, tanpa filter search/jenis) untuk 4 tab
 * yang relevan dengan anomali (di luar 'sehat_keduanya', karena baris sehat
 * tidak punya jenis_anomali untuk direkap) — dipakai khusus saat menyusun
 * laporan cetak, supaya "Rekapitulasi Berdasarkan Jenis Anomali" & total
 * luas di laporan benar-benar mencakup seluruh data, bukan cuma satu
 * halaman/tab yang sedang aktif di tabel utama. Backend membatasi per_page
 * maksimal 2000 (lihat ValidatorController::bandingkan()), jadi di sini
 * di-loop per halaman sampai habis.
 */
async function ambilSemuaBarisUntukLaporan(kodeA, kodeB) {
  const statusRelevan = ['tumpang_tindih', 'unik_a', 'unik_b', 'terlewat_plugin']
  const semua = []
  for (const status of statusRelevan) {
    let halaman = 1
    let halamanTerakhir = 1
    do {
      const res = await apiBandingkanValidator(kodeA, kodeB, { status, page: halaman, perPage: 2000 })
      semua.push(...res.data)
      halamanTerakhir = res.meta.last_page
      halaman += 1
    } while (halaman <= halamanTerakhir)
  }
  return semua
}

/** Rekap per 7 jenis anomali (kode sama dengan JENIS_ANOMALI_META) dari kumpulan baris hasil ambilSemuaBarisUntukLaporan(). */
function hitungRekapJenisAnomali(semuaBaris) {
  const rekap = JENIS_ANOMALI_META.map((m) => ({
    kode: m.kode, label: m.label,
    totalPlugin: 0, totalManual: 0, samaSama: 0, hanyaPlugin: 0, hanyaManual: 0, perbedaanData: 0, selisihLuas: 0,
  }))
  const byKode = Object.fromEntries(rekap.map((r) => [r.kode, r]))

  semuaBaris.forEach((row) => {
    const jenisA = row.jenis_anomali_a || []
    const jenisB = row.jenis_anomali_b || []
    const semuaKode = Array.from(new Set([...jenisA, ...jenisB]))
    semuaKode.forEach((kode) => {
      const r = byKode[kode]
      if (!r) return
      if (jenisA.includes(kode)) r.totalPlugin += 1
      if (jenisB.includes(kode)) r.totalManual += 1
      if (row.status === 'tumpang_tindih') r.samaSama += 1
      else if (row.status === 'unik_a') r.hanyaPlugin += 1
      else if (row.status === 'unik_b') r.hanyaManual += 1
      else if (row.status === 'terlewat_plugin') r.perbedaanData += 1
      if (row.selisih_luas != null) r.selisihLuas += row.selisih_luas
    })
  })

  return rekap.filter((r) => r.totalPlugin || r.totalManual)
}

/** Total luas Plugin/Manual/Selisih dari kumpulan baris anomali (dipakai bar chart di laporan cetak). */
function hitungTotalLuas(semuaBaris) {
  const plugin = semuaBaris.reduce((s, r) => s + (r.luas_a || 0), 0)
  const manual = semuaBaris.reduce((s, r) => s + (r.luas_b || 0), 0)
  return { plugin, manual, selisih: plugin - manual }
}

function MiniPetaAnomali({ titik, sisi, judul, total, wmsProps, sumberLabel }) {
  // `titik` HANYA dipakai untuk menentukan titik pusat awal peta (fitView),
  // BUKAN untuk digambar sebagai marker satu-satu — polygon aslinya sudah
  // tampil lewat layer WMS di bawah. Menggambar ulang ribuan dot centroid DI
  // ATAS polygon yang sama menyebabkan tampilan bertumpuk (dot-dot saling
  // menutupi & menutupi polygon) tanpa menambah informasi baru, jadi
  // sengaja TIDAK dirender lagi di sini.
  const center = titik.length
    ? [titik[0].lat, titik[0].lng]
    : JAKARTA_CENTER

  // Peta ditampilkan begitu ada titik pusat UNTUK fitView, ATAU sudah ada
  // layer WMS-nya (dataset bisa saja punya polygon tanpa center_lat/lng
  // terisi) — supaya WMS shp_features (A) / shp_features_validasi (B) tetap
  // terlihat walau titik ringkasnya kosong.
  const tampilkanPeta = titik.length > 0 || Boolean(wmsProps)

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
          <span className={`w-2.5 h-2.5 rounded-full ${sisi === 'a' ? 'bg-blue-500' : 'bg-emerald-500'}`} />
          {judul}
        </div>
        <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${sisi === 'a' ? 'bg-blue-50 text-blue-700' : 'bg-emerald-50 text-emerald-700'}`}>
          {formatNumber(total)} bidang
        </span>
      </div>
      {sumberLabel && (
        <div className="px-4 pt-2 text-[11px] text-slate-400">
        
        </div>
      )}
      <div className="h-[280px]">
        {tampilkanPeta ? (
          <MapContainer center={center} zoom={14} scrollWheelZoom style={{ height: '100%', width: '100%' }}>
            <TileLayer
              attribution='&copy; OpenStreetMap contributors'
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            />
            {/* Layer WMS sungguhan — Project Plugin selalu shp_features, Project Manual
                selalu shp_features_validasi (lihat cql_dataset dari backend),
                supaya bidang tanah asli (poligon) terlihat apa adanya, tanpa
                ditimpa dot/marker tambahan. */}
            {wmsProps && <WMSTileLayer {...wmsProps} />}
            <ScaleControl position="bottomleft" />
          </MapContainer>
        ) : (
          <div className="h-full flex items-center justify-center text-sm text-slate-400">
            Tidak ada titik untuk ditampilkan
          </div>
        )}
      </div>
    </div>
  )
}

/** Chart 7 jenis anomali (bar horizontal, dua seri A vs B) untuk satu baris terpilih di drawer detail. */
function ChartJenisAnomaliBaris({ row }) {
  const data = useMemo(() => JENIS_ANOMALI_META.map((m) => ({
    ...m,
    a: (row.jenis_anomali_a || []).includes(m.kode) ? 1 : 0,
    b: (row.jenis_anomali_b || []).includes(m.kode) ? 1 : 0,
  })), [row])

  const adaData = data.some((d) => d.a || d.b)

  if (!adaData) {
    return (
      <div className="text-xs text-slate-400 border border-dashed border-slate-200 rounded-lg px-3 py-4 text-center">
        Tidak ada jenis anomali spesifik tercatat untuk baris ini.
      </div>
    )
  }

  return (
    <div className="h-64 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 4 }} barCategoryGap="24%">
          <CartesianGrid horizontal={false} stroke="#F1F5F9" />
          <XAxis type="number" allowDecimals={false} domain={[0, 1]} hide />
          <YAxis
            type="category"
            dataKey="label"
            width={128}
            tick={{ fontSize: 10, fill: '#475569' }}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            formatter={(value, name) => [value ? 'Terdeteksi' : 'Tidak ada', name === 'a' ? 'Project Plugin' : 'Project Manual']}
            contentStyle={{ fontSize: 12, borderRadius: 8 }}
          />
          <Legend
            formatter={(value) => (value === 'a' ? 'Project Plugin' : 'Project Manual')}
            wrapperStyle={{ fontSize: 11 }}
          />
          <Bar dataKey="a" name="a" fill="#2563EB" radius={[0, 4, 4, 0]} maxBarSize={10} />
          <Bar dataKey="b" name="b" fill="#10B981" radius={[0, 4, 4, 0]} maxBarSize={10} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

/**
 * Peta lokasi SISI TUNGGAL (Project Plugin saja, atau Project Manual saja) untuk satu
 * baris terpilih — sengaja dipisah jadi dua peta berdampingan (bukan satu
 * peta dengan dua layer WMS ditumpuk), supaya bidang A dan bidang B masing-
 * masing terlihat jelas tanpa saling menutupi ("numpuk"). WMS-nya disaring
 * ke ID bidang baris ini saja (bukan seluruh dataset), pakai `rawId`.
 */
function PetaLokasiSisi({ row, sisi, rawId, geoserver }) {
  const warna = sisi === 'a' ? '#2563EB' : '#10B981'
  const adaBidang = rawId != null && Boolean(geoserver)

  if (row.center_lat == null || row.center_lng == null) {
    return (
      <div className="h-64 flex items-center justify-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-lg">
        Koordinat tidak tersedia di Project {sisi.toUpperCase()}.
      </div>
    )
  }

  if (!adaBidang) {
    return (
      <div className="h-64 flex items-center justify-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-lg">
        Bidang ini tidak ada di Project {sisi.toUpperCase()}.
      </div>
    )
  }

  const center = [row.center_lat, row.center_lng]
  const wms = buildWmsLayerProps(geoserver, { cqlFilter: `id = ${rawId}` })

  return (
    <div className="rounded-lg overflow-hidden border border-slate-200">
      <div className={`flex items-center gap-2 px-3 py-2 text-xs font-semibold ${sisi === 'a' ? 'bg-blue-50 text-blue-700' : 'bg-emerald-50 text-emerald-700'}`}>
        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: warna }} />
        Project {sisi.toUpperCase()} — {sisi === 'a' ? (row.id_anomali_a || '-') : (row.id_anomali_b || '-')}
      </div>
      <div className="h-64">
        <MapContainer center={center} zoom={18} scrollWheelZoom style={{ height: '100%', width: '100%' }}>
          <TileLayer
            attribution='&copy; OpenStreetMap contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <WMSTileLayer {...wms} />
          <CircleMarker center={center} radius={8} weight={2} pathOptions={{ color: warna, fillColor: warna, fillOpacity: 0.3 }} />
          <ScaleControl position="bottomleft" />
        </MapContainer>
      </div>
    </div>
  )
}

/** Kartu ringkas satu sisi (A atau B) untuk perbandingan berdampingan di bawah peta. */
function KartuRingkasSisi({ row, sisi }) {
  const isA = sisi === 'a'

  const nib = row.nib
  const statusDb = isA ? row.status_anomali_a : row.status_anomali_b
  const luas = isA ? row.luas_a : row.luas_b
  const jenis = isA ? (row.jenis_anomali_a || []) : (row.jenis_anomali_b || [])
  const jenisLabel = jenis.map(
    (k) => JENIS_ANOMALI_META.find((m) => m.kode === k)?.label || k
  )

  return (
    <div
      className={`card p-3.5 space-y-2 border-t-2 ${
        isA ? 'border-t-blue-500' : 'border-t-emerald-500'
      }`}
    >
      <div
        className={`flex items-center gap-2 text-xs font-semibold ${
          isA ? 'text-blue-700' : 'text-emerald-700'
        }`}
      >
        <span
          className={`w-2 h-2 rounded-full ${
            isA ? 'bg-blue-500' : 'bg-emerald-500'
          }`}
        />
        Project {sisi.toUpperCase()}
      </div>

      <Row label="NIB" value={nib || '-'} />
      <Row
        label="Status (DB)"
        value={statusDb ? (statusDb === 'anomali' ? 'Anomali' : 'Sehat') : '-'}
      />
      <Row label="Luas" value={luas != null ? formatArea(luas) : '-'} />
      <Row label="Jenis Anomali" value={jenisLabel.join(', ') || '-'} />
    </div>
  )
}

function DetailDrawer({ row, onClose, geoserverA, geoserverB }) {
  if (!row) return null
  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/40 p-3 sm:p-6" onClick={onClose}>
      <div
        className="w-full max-w-6xl max-h-[92vh] bg-white rounded-2xl shadow-2xl overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header ringkas: identitas baris + tombol tutup */}
        <div className="sticky top-0 z-10 bg-white border-b border-slate-100 px-5 py-4 flex items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-bold text-slate-800">Detail Perbandingan Bidang</h3>
              <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_BADGE[row.status]}`}>
                {STATUS_LABEL[row.status]}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              NIB: {row.nib || '-'} &middot; {row.lokasi}
            </p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 shrink-0"><X size={20} /></button>
        </div>

        <div className="p-5 space-y-5">
          {/* 1. Peta lokasi bidang, dipisah per project (A & B) — hanya bidang
              baris ini yang tampil di masing-masing peta, bukan seluruh
              dataset, dan tidak ditumpuk dalam satu peta yang sama. */}
          <div>
            <h4 className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 uppercase tracking-wide mb-2">
              <MapPin size={13} /> Lokasi Bidang di Peta (Project Plugin vs Project Manual)
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <PetaLokasiSisi row={row} sisi="a" rawId={row.raw_id_a} geoserver={geoserverA} />
              <PetaLokasiSisi row={row} sisi="b" rawId={row.raw_id_b} geoserver={geoserverB} />
            </div>
          </div>

          {/* 2. Perbandingan ringkas A vs B: kartu berdampingan supaya mudah
              dibandingkan langsung, tanpa perlu scroll bolak-balik. */}
          <div>
            <h4 className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 uppercase tracking-wide mb-2">
              <GitCompareArrows size={13} /> Perbandingan Project Plugin vs Project Manual
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <KartuRingkasSisi row={row} sisi="a" />
              <KartuRingkasSisi row={row} sisi="b" />
            </div>

            {/* Metrik selisih yang memang perbandingan (bukan milik salah satu sisi) */}
            {/* <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3"> */}
            <div className="mt-3 flex flex-wrap justify-center gap-3">
              <div className="card p-3 text-center w-full sm:w-56">
                <p className="text-[11px] text-slate-400">Selisih Luas</p>
                <p className="font-bold text-slate-800 text-sm">{row.selisih_luas != null ? formatArea(row.selisih_luas) : '-'}</p>
              </div>
              <div className="card p-3 text-center w-full sm:w-56">
                <p className="text-[11px] text-slate-400">Perbedaan (%)</p>
                <p className="font-bold text-amber-600 text-sm">{row.perbedaan_persen != null ? formatPercent(row.perbedaan_persen) : '-'}</p>
              </div>
              {/* <div className="card p-3 text-center">
                <p className="text-[11px] text-slate-400">Tingkat Keparahan</p>
                <p className="font-bold text-slate-800 text-sm capitalize">{row.tingkat_keparahan?.replace(/_/g, ' ') || '-'}</p>
              </div> */}
              <div className="card p-3 text-center w-full sm:w-56">
                <p className="text-[11px] text-slate-400">Cocok Jenis (Plugin vs Manual)</p>
                <p className={`font-bold text-sm ${row.jenis_cocok == null ? 'text-slate-400' : row.jenis_cocok ? 'text-emerald-600' : 'text-amber-600'}`}>
                  {row.jenis_cocok == null ? '-' : row.jenis_cocok ? 'Sama' : 'Berbeda'}
                </p>
              </div>
            </div>
          </div>

          {/* 3. Rincian 7 jenis anomali, A vs B, dalam satu chart supaya
              perbedaannya langsung terlihat. */}
          <div>
            <h4 className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 uppercase tracking-wide mb-2">
              <PieChart size={13} /> Rincian 7 Jenis Anomali (Plugin vs Manual)
            </h4>
            <ChartJenisAnomaliBaris row={row} />
          </div>
        </div>
      </div>
    </div>
  )
}

function Row({ label, value }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5 border-b border-slate-50">
      <dt className="text-slate-500">{label}</dt>
      <dd className="font-medium text-slate-800 text-right">{value}</dd>
    </div>
  )
}

/** Judul kolom tabel yang bisa diklik untuk mengurutkan — panah menandakan kolom mana yang sedang aktif diurutkan & arahnya (naik/turun). */
function ThSort({ label, kolom, sortBy, sortDir, onSort, alignRight = false }) {
  const aktif = sortBy === kolom
  return (
    <th className={`px-3 py-2 font-medium ${alignRight ? 'text-right' : ''}`}>
      <button
        onClick={() => onSort(kolom)}
        className={`inline-flex items-center gap-1 hover:text-slate-800 ${aktif ? 'text-slate-800' : ''} ${alignRight ? 'flex-row-reverse' : ''}`}
      >
        {label}
        {aktif ? (
          sortDir === 'asc' ? <ChevronUp size={12} /> : <ChevronDown size={12} />
        ) : (
          <ChevronsUpDown size={12} className="text-slate-300" />
        )}
      </button>
    </th>
  )
}

export default function Validator() {
  const [datasets, setDatasets] = useState([])
  const [kodeA, setKodeA] = useState('')
  const [kodeB, setKodeB] = useState('')
  const [loadingDatasets, setLoadingDatasets] = useState(true)

  const [hasil, setHasil] = useState(null)
  const [loadingBanding, setLoadingBanding] = useState(false)
  const [errorBanding, setErrorBanding] = useState('')

  const [tab, setTab] = useState('tumpang_tindih')
  const [search, setSearch] = useState('')
  const [searchDebounced, setSearchDebounced] = useState('')
  const [page, setPage] = useState(1)
  const [perPage] = useState(10)
  const [showFilter, setShowFilter] = useState(false)
  const [jenisFilter, setJenisFilter] = useState('')
  const [sortBy, setSortBy] = useState('')
  const [sortDir, setSortDir] = useState('asc')
  const [selectedRow, setSelectedRow] = useState(null)

  // Data khusus laporan cetak (PDF) — rekap per jenis anomali & total luas,
  // dihitung dari SELURUH baris (bukan cuma tab/halaman yang sedang aktif).
  // Disimpan terpisah dari `hasil` supaya tidak memicu render ulang tabel
  // detail tiap kali berubah.
  const [rekapJenisLaporan, setRekapJenisLaporan] = useState([])
  const [totalLuasLaporan, setTotalLuasLaporan] = useState({ plugin: 0, manual: 0, selisih: 0 })
  const [cetakLoading, setCetakLoading] = useState(false)
  const [nomorLaporan] = useState(
    () => `VAL-${new Date().toISOString().slice(0, 10)}-${String(Math.floor(Math.random() * 9000) + 1000)}`
  )

  useEffect(() => {
    apiListValidatorDataset()
      .then((data) => {
        setDatasets(data)
        const untukA = data.filter((d) => d.bisa_a)
        const untukB = data.filter((d) => d.bisa_b)
        if (untukA.length) setKodeA(untukA[0].kode)
        if (untukB.length) setKodeB(untukB.find((d) => d.kode !== untukA[0]?.kode)?.kode || untukB[0].kode)
      })
      .catch(() => setDatasets([]))
      .finally(() => setLoadingDatasets(false))
  }, [])

  useEffect(() => {
    const t = setTimeout(() => setSearchDebounced(search), 350)
    return () => clearTimeout(t)
  }, [search])

  const jalankanPerbandingan = useCallback((kA, kB) => {
    if (!kA || !kB) return
    setLoadingBanding(true)
    setErrorBanding('')
    apiBandingkanValidator(kA, kB, { status: 'tumpang_tindih', page: 1, perPage })
      .then((res) => {
        setHasil(res)
        setTab('tumpang_tindih')
        setPage(1)
      })
      .catch((err) => setErrorBanding(err?.response?.data?.message || 'Gagal membandingkan project.'))
      .finally(() => setLoadingBanding(false))
  }, [perPage])

  // Muat ulang tabel detail saat tab/pencarian/filter/urutan/halaman berubah (tanpa mengulang seluruh perbandingan/peta).
  useEffect(() => {
    if (!hasil) return
    apiBandingkanValidator(hasil.project_a.kode, hasil.project_b.kode, {
      status: tab, search: searchDebounced, jenisAnomali: jenisFilter, sort: sortBy, dir: sortDir, page, perPage,
    }).then((res) => {
      setHasil((prev) => ({ ...prev, data: res.data, meta: res.meta }))
    }).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, searchDebounced, jenisFilter, sortBy, sortDir, page])

  // Klik judul kolom yang bisa diurutkan: klik pertama urutkan naik (asc),
  // klik lagi di kolom yang sama membalik ke turun (desc), klik kolom lain
  // mulai lagi dari asc — pola umum tabel yang bisa diurutkan.
  const toggleSort = (kolom) => {
    setSortDir(sortBy === kolom && sortDir === 'asc' ? 'desc' : 'asc')
    setSortBy(kolom)
    setPage(1)
  }

  // Project Plugin HANYA dari dataset yang benar-benar punya baris di shp_features
  // (checker), Project Manual HANYA dari dataset yang punya baris di
  // shp_features_validasi (validator) — lihat backend index()/bandingkan().
  // Dua pool ini SENGAJA terpisah (bukan cuma dua dropdown yang sama),
  // supaya tidak mungkin salah pilih dataset yang tabelnya kosong.
  const datasetsA = useMemo(() => datasets.filter((d) => d.bisa_a), [datasets])
  const datasetsB = useMemo(() => datasets.filter((d) => d.bisa_b), [datasets])

  const jenisAnomaliOptions = useMemo(
    () => JENIS_ANOMALI_META.map((m) => [m.kode, m.label]),
    [],
  )

  // Props <WMSTileLayer> untuk peta Project Plugin (selalu layer shp_features) &
  // Project Manual (selalu layer shp_features_validasi) — disaring ke dataset yang
  // sedang dipilih lewat `cql_dataset` yang sudah dirakit backend
  // (ValidatorController::bandingkan()), supaya WMS yang tampil di tiap sisi
  // TIDAK PERNAH tertukar/tumpang tindih dengan project lain.
  const wmsPropsA = useMemo(
    () => (hasil ? buildWmsLayerProps(hasil.geoserver, { cqlFilter: hasil.geoserver?.cql_dataset }) : null),
    [hasil],
  )
  const wmsPropsB = useMemo(
    () => (hasil ? buildWmsLayerProps(hasil.geoserver_validasi, { cqlFilter: hasil.geoserver_validasi?.cql_dataset }) : null),
    [hasil],
  )

  const eksporCsv = async () => {
    if (!hasil) return
    const res = await apiBandingkanValidator(hasil.project_a.kode, hasil.project_b.kode, {
      status: tab, search: searchDebounced, jenisAnomali: jenisFilter, sort: sortBy, dir: sortDir, page: 1, perPage: 2000,
    })
    const rows = res.data.map((r) => ({
      Status: STATUS_LABEL[r.status],
      'ID Anomali Plugin': r.id_anomali_a || '',
      'ID Anomali Manual': r.id_anomali_b || '',
      NIB: r.nib || '',
      Lokasi: r.lokasi,
      'Luas A (m2)': r.luas_a ?? '',
      'Luas B (m2)': r.luas_b ?? '',
      'Selisih Luas (m2)': r.selisih_luas ?? '',
      'Perbedaan (%)': r.perbedaan_persen ?? '',
      'Jenis Anomali': (r.jenis_anomali_label || []).join('; '),
    }))
    downloadCsv(`validator_${hasil.project_a.kode}_vs_${hasil.project_b.kode}_${tab}.csv`, rows)
  }

  /**
   * Ekspor PDF: ambil seluruh baris anomali (semua tab, tanpa filter/paginasi)
   * untuk menyusun rekap per jenis anomali & total luas di laporan cetak,
   * lalu panggil window.print(). Laporan (LaporanCetakValidator) sudah
   * dirender terus-menerus di luar layar begitu `hasil` ada, jadi peta di
   * dalamnya sudah siap tanpa perlu delay tambahan.
   */
  const eksporPdf = async () => {
    if (!hasil) return
    setCetakLoading(true)
    try {
      const semuaBaris = await ambilSemuaBarisUntukLaporan(hasil.project_a.kode, hasil.project_b.kode)
      setRekapJenisLaporan(hitungRekapJenisAnomali(semuaBaris))
      setTotalLuasLaporan(hitungTotalLuas(semuaBaris))
      // Beri jeda satu tick render supaya LaporanCetakValidator sempat
      // menerima props terbaru sebelum dialog print browser dibuka.
      setTimeout(() => window.print(), 150)
    } catch (err) {
      setErrorBanding('Gagal menyiapkan laporan PDF. Coba lagi.')
    } finally {
      setCetakLoading(false)
    }
  }

  const meta = hasil?.meta || { current_page: 1, last_page: 1, total: 0 }

  return (
    <main className="flex-1 p-4 sm:p-6 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-bold text-slate-800 text-2xl">Validator Anomali Bidang</h1>
          <p className="text-sm text-slate-500 mt-0.5">Cocokkan dan validasi anomali bidang tanah antara dua project untuk memastikan kesesuaian data.</p>
        </div>
        <button className="flex items-center gap-2 text-sm font-medium border border-slate-300 rounded-lg px-3.5 py-2 text-slate-600 hover:bg-slate-50">
          <History size={15} /> Riwayat Validasi
        </button>
      </div>

      {/* 1. Pilih project */}
      <div className="card p-4 sm:p-5 space-y-4">
        <h2 className="font-semibold text-slate-800 text-sm">1. Pilih Project untuk Dibandingkan</h2>


        <div className="grid grid-cols-1 lg:grid-cols-[1fr_1fr_auto] gap-4">
          {/* Project Plugin */}
          <div className="flex flex-col">
            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600 mb-1">
              <span className="w-2 h-2 rounded-full bg-blue-500" />
              Project Plugin
            </label>

            <select
              value={kodeA}
              onChange={(e) => setKodeA(e.target.value)}
              className="w-full h-11 text-sm border border-slate-300 rounded-lg px-3 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
            >
              <option value="">
                {loadingDatasets ? "Memuat project..." : "Pilih project"}
              </option>

              {datasetsA.map((d) => (
                <option key={d.kode} value={d.kode}>
                  {d.nama} ({d.kode})
                </option>
              ))}
            </select>

            <div className="h-5 mt-1">
              {kodeA ? (
                <p className="text-[11px] text-slate-400">
                  Wilayah: {datasets.find((d) => d.kode === kodeA)?.wilayah || "-"} ·{" "}
                  {formatNumber(
                    datasets.find((d) => d.kode === kodeA)?.total_checker || 0
                  )} bidang (checker)
                </p>
              ) : (
                !loadingDatasets &&
                datasetsA.length === 0 && (
                  <p className="text-[11px] text-amber-600">
                    Belum ada project dengan data di shp_features.
                  </p>
                )
              )}
            </div>
          </div>

          {/* Project Manual */}
          <div className="flex flex-col">
            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600 mb-1">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              Project Manual
            </label>

            <select
              value={kodeB}
              onChange={(e) => setKodeB(e.target.value)}
              className="w-full h-11 text-sm border border-slate-300 rounded-lg px-3 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
            >
              <option value="">
                {loadingDatasets ? "Memuat project..." : "Pilih project"}
              </option>

              {datasetsB.map((d) => (
                <option key={d.kode} value={d.kode}>
                  {d.nama} ({d.kode})
                </option>
              ))}
            </select>

            <div className="h-5 mt-1">
              {kodeB ? (
                <p className="text-[11px] text-slate-400">
                  Wilayah: {datasets.find((d) => d.kode === kodeB)?.wilayah || "-"} ·{" "}
                  {formatNumber(
                    datasets.find((d) => d.kode === kodeB)?.total_validator || 0
                  )} bidang (validator)
                </p>
              ) : (
                !loadingDatasets &&
                datasetsB.length === 0 && (
                  <p className="text-[11px] text-amber-600">
                    Belum ada project dengan data di shp_features_validasi.
                  </p>
                )
              )}
            </div>
          </div>

          {/* Tombol */}
          <div className="flex items-start pt-[20px]">
            <button
              onClick={() => jalankanPerbandingan(kodeA, kodeB)}
              disabled={!kodeA || !kodeB || kodeA === kodeB || loadingBanding}
              className="h-11 px-6 flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Search size={15} />
              {loadingBanding ? "Membandingkan..." : "Bandingkan Sekarang"}
            </button>
          </div>
        </div>

        {kodeA && kodeB && kodeA === kodeB && (
          <div className="flex items-center gap-2 bg-amber-50 border border-amber-200 text-amber-700 text-sm rounded-lg px-4 py-2.5">
            Pilih dua project yang berbeda untuk dibandingkan.
          </div>
        )}

        {hasil && (
          <div className={`flex items-center gap-2 text-sm rounded-lg px-4 py-2.5 border ${
            hasil.wilayah_sama ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-amber-50 border-amber-200 text-amber-700'
          }`}>
            {hasil.wilayah_sama ? (
              <>Wilayah sama: {hasil.project_a.wilayah} &ndash; Data akan dibandingkan berdasarkan lokasi yang sama.</>
            ) : (
              <>Wilayah berbeda ({hasil.project_a.wilayah || '-'} vs {hasil.project_b.wilayah || '-'}) &ndash; hasil pencocokan tetap ditampilkan berdasarkan NIB.</>
            )}
          </div>
        )}

        {errorBanding && (
          <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5">{errorBanding}</div>
        )}
      </div>

      {!hasil && !errorBanding && (
        <div className="card p-10 flex flex-col items-center justify-center text-center text-slate-400 gap-2">
          <GitCompareArrows size={32} />
          <p className="text-sm">Pilih Project Plugin & Project Manual, lalu klik <b>Bandingkan Sekarang</b> untuk memulai validasi.</p>
        </div>
      )}

      {hasil && (
        <>
          {/* 2. Perbandingan visual peta */}
          <div className="card p-4 sm:p-5 space-y-3">
            <h2 className="font-semibold text-slate-800 text-sm">
              2. Perbandingan Visual Peta 
            </h2>

            <div className="grid grid-cols-1 lg:grid-cols-[1fr_1fr_320px] gap-4">
             <MiniPetaAnomali
                key={hasil.project_a.kode}
                titik={hasil.peta.titik_a}
                sisi="a"
                judul={`Project Plugin - ${hasil.project_a.nama}`}
                total={hasil.project_a.total_bidang}
                wmsProps={wmsPropsA}
                sumberLabel="shp_features"
              />
              <MiniPetaAnomali
                key={hasil.project_b.kode}
                titik={hasil.peta.titik_b}
                sisi="b"
                judul={`Project Manual - ${hasil.project_b.nama}`}
                total={hasil.project_b.total_bidang}
                wmsProps={wmsPropsB}
                sumberLabel="shp_features_validasi"
              />

              <div className="card p-4 space-y-3">
                <h3 className="font-semibold text-slate-800 text-sm">
                  Ringkasan Perbandingan 
                </h3>
                <SummaryRow icon={<Layers size={14} />} color="text-blue-600" label="Total Anomali Plugin" value={hasil.ringkasan.total_anomali_a} />
                <SummaryRow icon={<Layers size={14} />} color="text-emerald-600" label="Total Anomali Visual" value={hasil.ringkasan.total_anomali_b} />
                <SummaryRow icon={<Layers size={14} />} color="text-purple-600" label="Sama-sama Anomali" value={hasil.ringkasan.tumpang_tindih} />
                <SummaryRow icon={<Layers size={14} />} color="text-blue-500" label="Hanya Terdeteksi Plugin" value={hasil.ringkasan.unik_a} />
                <SummaryRow icon={<Layers size={14} />} color="text-emerald-500" label="Hanya Terdeteksi Visual" value={hasil.ringkasan.unik_b} />
                <SummaryRow icon={<Layers size={14} />} color="text-red-500" label="Perbedaan Data" value={hasil.ringkasan.terlewat_plugin} />
                <SummaryRow icon={<Layers size={14} />} color="text-slate-500" label="Sehat di Keduanya" value={hasil.ringkasan.sehat_keduanya} />

                <div className="pt-1">
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="text-slate-500">Persentase Kesesuaian</span>
                    <span className="font-bold text-amber-600">{formatPercent(hasil.ringkasan.persentase_kesesuaian)}</span>
                  </div>
                  <ProgressBar value={hasil.ringkasan.persentase_kesesuaian} colorClass="bg-amber-500" />
                </div>
              </div>
            </div>
          </div>

          {/* 3. Tabel detail */}
          <div className="card p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-semibold text-slate-800 text-sm">
                3. Perbandingan Detail Anomali 
              </h2>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    value={search}
                    onChange={(e) => { setSearch(e.target.value); setPage(1) }}
                    placeholder="Cari ID / NIB / Lokasi..."
                    className="text-sm border border-slate-300 rounded-lg pl-8 pr-3 py-2 w-56 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                  />
                </div>
                <div className="relative">
                  <button
                    onClick={() => setShowFilter((s) => !s)}
                    className={`flex items-center gap-1.5 text-sm border rounded-lg px-3 py-2 ${jenisFilter ? 'bg-blue-600 text-white border-blue-600' : 'border-slate-300 text-slate-600 hover:bg-slate-50'}`}
                  >
                    <Filter size={14} /> Filter
                  </button>
                  {showFilter && (
                    <div className="absolute right-0 mt-1 w-64 card p-3 z-[500] shadow-lg">
                      <p className="text-xs font-semibold text-slate-500 mb-2">Jenis Anomali</p>
                      <div className="space-y-1 max-h-56 overflow-y-auto">
                        <label className="flex items-center gap-2 text-sm text-slate-600">
                          <input type="radio" name="jenis" checked={jenisFilter === ''} onChange={() => { setJenisFilter(''); setPage(1) }} />
                          Semua Jenis
                        </label>
                        {jenisAnomaliOptions.map(([kode, label]) => (
                          <label key={kode} className="flex items-center gap-2 text-sm text-slate-600">
                            <input type="radio" name="jenis" checked={jenisFilter === kode} onChange={() => { setJenisFilter(kode); setPage(1) }} />
                            {label}
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                <button onClick={eksporCsv} className="flex items-center gap-1.5 text-sm border border-slate-300 rounded-lg px-3 py-2 text-slate-600 hover:bg-slate-50">
                  <Download size={14} /> Ekspor CSV
                </button>
                <button
                  onClick={eksporPdf}
                  disabled={cetakLoading}
                  className="flex items-center gap-1.5 text-sm border border-slate-300 rounded-lg px-3 py-2 text-slate-600 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed"
                  title="Buat laporan PDF (mengikuti dialog cetak browser — pilih 'Simpan sebagai PDF')"
                >
                  <FileDown size={14} /> {cetakLoading ? 'Menyiapkan...' : 'Ekspor PDF'}
                </button>
              </div>
            </div>

            {/* Tabs */}
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 -mb-px">
              {TAB_LIST.map((t) => (
                <button
                  key={t.key}
                  onClick={() => { setTab(t.key); setPage(1) }}
                  className={`flex items-center gap-1.5 text-sm font-medium px-3 py-2.5 border-b-2 -mb-px ${
                    tab === t.key ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-700'
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${t.dot}`} />
                  {t.label} ({formatNumber(hasil.jumlah_per_tab[t.key] || 0)})
                </button>
              ))}
            </div>

            {/* Table */}
            <div className="overflow-x-auto -mx-1">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-100">
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">ID Anomali Plugin</th>
                    <th className="px-3 py-2 font-medium">ID Anomali Manual</th>
                    <ThSort label="NIB" kolom="nib" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} />
                    <ThSort label="Lokasi" kolom="lokasi" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} />
                    <ThSort label="Luas Plugin (m²)" kolom="luas_a" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} alignRight />
                    <ThSort label="Luas Manual (m²)" kolom="luas_b" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} alignRight />
                    <ThSort label="Selisih Luas" kolom="selisih_luas" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} alignRight />
                    <ThSort label="Perbedaan (%)" kolom="perbedaan_persen" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} alignRight />
                    <th className="px-3 py-2 font-medium">Jenis Anomali</th>
                    <th className="px-3 py-2 font-medium">Cocok Jenis</th>
                    <th className="px-3 py-2 font-medium text-center">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {hasil.data.length === 0 && (
                    <tr><td colSpan={12} className="text-center text-slate-400 py-8">Tidak ada data untuk tab/filter ini.</td></tr>
                  )}
                  {hasil.data.map((row, i) => (
                    <tr key={i} className="border-b border-slate-50 hover:bg-slate-50/60">
                      <td className="px-3 py-2.5">
                        <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_BADGE[row.status]}`}>
                          {STATUS_LABEL[row.status]}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-slate-700">{row.id_anomali_a || '-'}</td>
                      <td className="px-3 py-2.5 text-slate-700">{row.id_anomali_b || '-'}</td>
                      <td className="px-3 py-2.5 text-slate-500">{row.nib || '-'}</td>
                      <td className="px-3 py-2.5 text-slate-600">{row.lokasi}</td>
                      <td className="px-3 py-2.5 text-right text-slate-700">{row.luas_a != null ? formatNumber(row.luas_a) : '-'}</td>
                      <td className="px-3 py-2.5 text-right text-slate-700">{row.luas_b != null ? formatNumber(row.luas_b) : '-'}</td>
                      <td className="px-3 py-2.5 text-right text-slate-700">{row.selisih_luas != null ? formatNumber(row.selisih_luas) : '-'}</td>
                      <td className="px-3 py-2.5 text-right text-slate-700">{row.perbedaan_persen != null ? formatPercent(row.perbedaan_persen) : '-'}</td>
                      <td className="px-3 py-2.5 text-slate-600">{(row.jenis_anomali_label || []).join(', ') || '-'}</td>
                      <td className="px-3 py-2.5">
                        {row.jenis_cocok == null ? (
                          <span className="text-slate-400">-</span>
                        ) : row.jenis_cocok ? (
                          <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700">Sama</span>
                        ) : (
                          <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-amber-50 text-amber-700">Berbeda</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <button
                          onClick={() => setSelectedRow(row)}
                          title="Lihat detail: rincian 7 jenis anomali (chart) & lokasi di peta"
                          className="text-slate-400 hover:text-blue-600"
                        >
                          <Eye size={16} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <p className="text-xs text-slate-500">
                Menampilkan {hasil.data.length === 0 ? 0 : (meta.current_page - 1) * meta.per_page + 1}
                {' - '}
                {Math.min(meta.current_page * meta.per_page, meta.total)} dari {formatNumber(meta.total)} data
              </p>
              <div className="flex items-center gap-1">
                <button
                  disabled={meta.current_page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="w-8 h-8 flex items-center justify-center rounded-lg border border-slate-300 text-slate-500 disabled:opacity-40"
                >
                  <ChevronLeft size={14} />
                </button>
                <span className="text-xs text-slate-500 px-2">Hal. {meta.current_page} / {meta.last_page}</span>
                <button
                  disabled={meta.current_page >= meta.last_page}
                  onClick={() => setPage((p) => Math.min(meta.last_page, p + 1))}
                  className="w-8 h-8 flex items-center justify-center rounded-lg border border-slate-300 text-slate-500 disabled:opacity-40"
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      <DetailDrawer
        key={selectedRow?.id_anomali_a || selectedRow?.id_anomali_b || 'none'}
        row={selectedRow}
        onClose={() => setSelectedRow(null)}
        geoserverA={hasil?.geoserver}
        geoserverB={hasil?.geoserver_validasi}
      />

      {/* Laporan cetak (PDF via window.print) — dirender terus di luar layar
          begitu `hasil` ada, supaya peta di dalamnya siap kapan saja tombol
          "Ekspor PDF" ditekan. Lihat LaporanCetakValidator.jsx. */}
      <LaporanCetakValidator
        hasil={hasil}
        wmsPropsA={wmsPropsA}
        wmsPropsB={wmsPropsB}
        rekapJenis={rekapJenisLaporan}
        totalLuas={totalLuasLaporan}
        nomorLaporan={nomorLaporan}
      />
    </main>
  )
}

function SummaryRow({ icon, color, label, value }) {
  return (
    <div className="flex items-center justify-between text-sm">
      <span className={`flex items-center gap-2 text-slate-500 ${color}`}>{icon} <span className="text-slate-500">{label}</span></span>
      <span className="font-bold text-slate-800">{formatNumber(value)}</span>
    </div>
  )
}