import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Database, ShieldCheck, AlertTriangle, ClipboardCheck, Clock, ChevronRight, MapPin } from 'lucide-react'
import Topbar from '../../components/Topbar.jsx'
import StatCard from '../../components/StatCard.jsx'
import DistribusiAnomaliList from '../../components/DistribusiAnomaliList.jsx'
import TrendAnomaliChart from '../../components/TrendAnomaliChart.jsx'
import MapView from '../../components/MapView.jsx'
import UserCheckerCard from '../../components/UserCheckerCard.jsx'
import OverallAccuracyCard from '../../components/OverallAccuracyCard.jsx'
import { apiGet, apiGetPetaLayers, apiGetPetaRingkasanProject } from '../../api/client.js'
import { buildWmsLayerProps } from '../../api/geoserver.js'
import { formatNumber, formatPercent } from '../../utils/format.js'
import { useAuth } from '../../auth/AuthContext.jsx'

// Zoom pas melihat SATU project (dipilih dari pin/dropdown) — cukup dekat
// supaya bidang tanahnya (raster WMS) terlihat jelas, tanpa perlu mengunduh
// geometry apa pun ke browser (lihat catatan di bawah, effect `focus`).
const ZOOM_FOKUS_PROJECT = 15

/**
 * Merakit CQL_FILTER "dataset_id IN (...)" dari daftar dataset_id yang boleh
 * dilihat user (kantah_scope_dataset_ids, hasil GET /peta/layers) — pola yang
 * SAMA dengan halaman Peta admin (pages/admin/Peta.jsx#cqlScopeKantah).
 * null = admin (tidak dibatasi). Array kosong = kantah ini belum punya
 * project apa pun.
 */
function cqlScopeKantahDari(layers) {
  const ids = layers?.kantah_scope_dataset_ids
  if (!ids) return null
  if (!ids.length) return 'dataset_id IN (-1)'
  return `dataset_id IN (${ids.join(',')})`
}

/** Bounding box gabungan dari titik pusat sekumpulan pin project — dipakai fitBounds peta saat menampilkan "Semua Project" (tanpa geometry detail per bidang). */
function bboxDariPins(pins) {
  const valid = (pins ?? []).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
  if (!valid.length) return null
  const lats = valid.map((p) => p.lat)
  const lngs = valid.map((p) => p.lng)
  return { minx: Math.min(...lngs), maxx: Math.max(...lngs), miny: Math.min(...lats), maxy: Math.max(...lats) }
}

export default function Dashboard() {
  const { user } = useAuth()
  // Baca ?project=<kode> dari URL — dipakai tombol "Buka di Beranda" di
  // halaman Project (lihat resources/js/pages/admin/ImporData.jsx, kolom
  // Aksi) supaya klik dari situ langsung fokus ke project itu di sini,
  // tanpa perlu pilih manual lagi lewat dropdown Topbar.
  const [searchParams, setSearchParams] = useSearchParams()
  const projectKodeDariUrl = searchParams.get('project')

  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)

  const [layers, setLayers] = useState(null)
  const [projectPins, setProjectPins] = useState([])
  const [pinsLoading, setPinsLoading] = useState(true)

  const [selectedProjectId, setSelectedProjectId] = useState('') // '' = Semua Project (seluruh kantah)
  // Kode yang lagi menyaring peta: BISA berisi salah satu dari 7 kode kategori
  // di kartu "Distribusi 7 Kategori Anomali" (lihat AnomaliBarChart), ATAU
  // 'sehat'/'anomali' (dipicu klik StatCard "Bidang Sehat"/"Bidang Anomali" di
  // atas, lihat pilihStatusKartu di bawah) — null = tampilkan semua (gabungan
  // anomali+sehat, tanpa filter). Dipilihnya salah satu di sini ikut menyaring
  // peta lewat CQL_FILTER WMS, BUKAN cuma tampilan kartu/chart-nya saja.
  const [selectedKategoriKode, setSelectedKategoriKode] = useState(null)

  /** Toggle filter dari klik StatCard "Bidang Sehat"/"Bidang Anomali": klik
   *  lagi kartu yang sudah aktif -> kembali ke "tampilkan semua" (null). Klik
   *  kartu yang berbeda (atau salah satu dari 7 kategori sedang aktif) ->
   *  langsung ganti ke status yang baru diklik. */
  function pilihStatusKartu(kode) {
    setSelectedKategoriKode((k) => (k === kode ? null : kode))
  }
  // flyTo ke lokasi satu project begitu dipilih (dari pin ATAU dropdown
  // Topbar) — menggantikan fitBounds berbasis geometry WFS lama, karena
  // sekarang bidang tanahnya digambar GeoServer (WMS), bukan diunduh
  // sebagai GeoJSON ke browser.
  const [focus, setFocus] = useState(null)

  // Ringkasan pin per project — dimuat SEKALI di awal (tidak perlu diulang
  // saat kategori anomali dipilih, karena pin cuma titik lokasi project,
  // tidak dipengaruhi kategori). `pinsLoading` dipakai untuk placeholder
  // "Memuat peta..." awal (lihat render di bawah).
  useEffect(() => {
    let mounted = true
    apiGetPetaRingkasanProject()
      .then((pins) => { if (mounted) setProjectPins(pins ?? []) })
      .catch(() => {})
      .finally(() => { if (mounted) setPinsLoading(false) })
    return () => { mounted = false }
  }, [])

  // Konfigurasi GeoServer (termasuk sld_body) — dimuat ulang tiap kali
  // `selectedKategoriKode` berubah (klik/pilih salah satu dari 7 kategori di
  // AnomaliBarChart), BUKAN cuma sekali di awal. PENTING: ini yang membuat
  // WARNA bidang di peta ikut berubah sesuai kategori yang dipilih —
  // SEBELUMNYA `layers` (sumber sld_body lewat wmsConfig di bawah) hanya
  // pernah diambil SEKALI saat mount tanpa parameter kategori, jadi klik
  // kategori di chart HANYA menyaring bidang mana yang tampil (lewat
  // cqlKategoriAnomali/cqlGabungan), TAPI warnanya tetap warna gabungan
  // default (AnomaliSldBuilder::build() tanpa kodeTerpilih) — tidak pernah
  // berubah jadi warna kategori spesifik (mis. salmon utk overlap_gap).
  //
  // Sengaja TIDAK digabung dengan effect pins di atas (yang mengatur
  // `pinsLoading`) supaya klik kategori tidak memicu placeholder "Memuat
  // peta..." menimpa peta yang sedang tampil — cukup tile WMS-nya saja yang
  // diperbarui warnanya secara halus (lihat MapView.jsx, WMSTileLayer sudah
  // anti-flicker lewat setParams(), bukan remount).
  // 'sehat' & 'anomali' (dipicu klik StatCard "Bidang Sehat"/"Bidang Anomali"
  // di atas — lihat KODE_STATUS_KARTU & pilihStatusKartu di bawah) BUKAN kode
  // kategori anomali sungguhan — tidak ada di AnomaliSldBuilder::PRIORITAS_WARNA
  // (backend), jadi kalau dikirim apa adanya sebagai `kategori` ke GET
  // /peta/layers, backend tidak akan menemukan warnanya (rule kosong, tidak
  // ada yang digambar sama sekali). Untuk kedua mode ini kita TETAP minta SLD
  // GABUNGAN default (kategoriUntukSld = null) — bidang sehat/anomali memang
  // sudah otomatis digambar hijau/merah lewat mode gabungan itu; tinggal
  // diisolasi lewat CQL_FILTER saja (lihat cqlKategoriAnomali di bawah), tidak
  // perlu SLD khusus. Kode kategori dari 7 kategori di AnomaliBarChart TETAP
  // diteruskan apa adanya (itu kode ASLI yang dikenal AnomaliSldBuilder).
  const KODE_STATUS_KARTU = ['sehat', 'anomali']
  const kategoriUntukSld = selectedKategoriKode && !KODE_STATUS_KARTU.includes(selectedKategoriKode)
    ? selectedKategoriKode
    : null

  useEffect(() => {
    let mounted = true
    apiGetPetaLayers(undefined, kategoriUntukSld || undefined)
      .then((layersData) => { if (mounted) setLayers(layersData) })
      .catch(() => {})
    return () => { mounted = false }
  }, [kategoriUntukSld])

  // Begitu daftar pin project sudah dimuat DAN ada ?project=<kode> di URL
  // (datang dari tombol "Buka di Beranda" di halaman Project), langsung
  // pilihkan project itu secara otomatis di dropdown Topbar — lalu bersihkan
  // query param-nya dari URL supaya tidak "nyangkut" kalau user nanti pilih
  // project lain manual atau klik Reset.
  useEffect(() => {
    if (pinsLoading || !projectKodeDariUrl) return
    const pin = projectPins.find((p) => p.kode === projectKodeDariUrl)
    if (pin) {
      setSelectedProjectId(String(pin.dataset_id))
    }
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('project')
      return next
    }, { replace: true })
  }, [pinsLoading, projectKodeDariUrl, projectPins, setSearchParams])

  // Ringkasan statistik beranda — dipanggil ulang tiap kali project yang
  // dipilih berubah (dashboard jadi interaktif per project), sesuai
  // isolasi kantah yang sama seperti sebelumnya (lihat BerandaController).
  useEffect(() => {
    let mounted = true
    setLoading(true)
    apiGet('/beranda', selectedProjectId ? { dataset_id: selectedProjectId } : {}).then((beranda) => {
      if (!mounted) return
      setData(beranda)
      setLoading(false)
    })
    return () => { mounted = false }
  }, [selectedProjectId])

  // Peta sebaran: SELALU dirender lewat WMS GeoServer (raster, digambar
  // server) — TIDAK lagi mengunduh geometry lewat WFS untuk diwarnai manual
  // di browser berdasar tingkat_keparahan (tinggi/sedang/rendah). Warna
  // bidang tanah di peta murni mengikuti style/SLD yang sama dipakai
  // halaman Peta (WebGIS) admin, jadi satu sumber kebenaran visual.
  //
  // Mode "Semua Project": WMS menampilkan seluruh bidang yang boleh dilihat
  // user (discope kantah), PLUS pin ringkasan per project supaya tetap bisa
  // diklik untuk fokus ke satu project (MapView mendukung WMS + pin
  // sekaligus, lihat components/MapView.jsx). Mode "satu project dipilih":
  // WMS difilter ke dataset_id itu saja, pin disembunyikan.
  const geoserverConfig = layers?.geoserver
  // Layer KEDUA (data validator, tabel shp_features_validasi) — SEBELUMNYA
  // tidak pernah dirender di peta Beranda (hanya layers?.geoserver / checker
  // yang dipakai), padahal BerandaController sudah menghitung statistik dari
  // GABUNGAN kedua tabel. Akibatnya bidang tanah hasil impor user ber-type
  // "validator" tidak pernah tampak di peta pratinjau Beranda, walau sudah
  // ikut terhitung di kartu ringkasan. Pola ini SAMA persis dengan
  // pages/admin/Peta.jsx (lihat wmsConfigValidasi di sana).
  //
  // Sejak statistik Beranda ikut disaring per `type` user (lihat
  // BerandaController::modelClasses — checker hanya shp_features, validator
  // hanya shp_features_validasi, admin tetap gabungan keduanya), peta di
  // sini WAJIB ikut aturan yang sama. Kalau tidak, checker akan melihat
  // bidang tanah validator tergambar di peta padahal sama sekali tidak ikut
  // dihitung di kartu statistik/chart di sebelahnya — membingungkan &
  // kelihatan seperti data tidak sinkron.
  const tampilkanLayerChecker = !user?.type || user.type === 'checker' || user.type === 'admin'
  const tampilkanLayerValidator = !user?.type || user.type === 'validator' || user.type === 'admin'
  const geoserverConfigValidasi = tampilkanLayerValidator ? layers?.geoserver_validasi : null

  const cqlProject = useMemo(
    () => (selectedProjectId ? `dataset_id=${Number(selectedProjectId)}` : null),
    [selectedProjectId]
  )

  // PENTING (anti "warna loncat"): `layers` (sumber sld_body via geoserverConfig
  // di atas) dimuat ULANG secara ASYNC tiap kali selectedKategoriKode berubah
  // (lihat effect apiGetPetaLayers di atas) — butuh round-trip ke backend, TIDAK
  // instan. Kalau cqlKategoriAnomali (penyaring bidang mana yang tampil) dihitung
  // LANGSUNG dari selectedKategoriKode begitu user klik, dia akan berubah SATU
  // RENDER lebih cepat daripada sld_body (pewarnanya) yang masih menunggu fetch
  // selesai. Akibatnya sempat ada momen: bidang sudah difilter ke kategori BARU,
  // tapi diwarnai pakai SLD kategori LAMA -> karena bidang itu tidak match rule
  // SLD lama manapun, GeoServer menggambarnya pakai fallback ElseFilter/ruleSehat
  // (hijau) dulu, sebelum sld_body baru datang & warnanya "loncat" ke warna yang
  // benar. `layers.kategori_terpilih` (echo dari backend, lihat
  // PetaController::layers()) dipakai sebagai penanda: field ini HANYA true kalau
  // `layers` yang sedang tersimpan itu memang hasil fetch untuk kategori yang
  // SEDANG dipilih sekarang — filter kategori baru diterapkan begitu penanda ini
  // cocok, jadi filter & warna selalu berubah BERSAMAAN, tidak ada fase transisi
  // yang salah warna. Dibandingkan dengan `kategoriUntukSld` (BUKAN
  // `selectedKategoriKode` mentah) karena utk kasus 'sehat'/'anomali', sld_body
  // yang diminta memang tetap null (lihat komentar `kategoriUntukSld` di atas).
  const layersSudahSesuaiKategori = (layers?.kategori_terpilih ?? null) === (kategoriUntukSld ?? null)

  // Kolom boolean scalar (mis. anomali_overlap_gap) dari kode kategori yang
  // dipilih di kartu "Distribusi 7 Kategori Anomali" — sumbernya SAMA dengan
  // GET /peta/layers (field jenis_anomali[].kolom), dipakai juga di
  // pages/admin/Peta.jsx#cqlJenisAnomali, supaya tidak dobel logika.
  // Kasus 'sehat'/'anomali' (dipicu StatCard di atas, lihat pilihStatusKartu)
  // ditangani terpisah: filter berdasarkan `status_anomali` (pola sama dengan
  // filterStatusAnomali di pages/admin/ImporData.jsx), BUKAN kolom jenis
  // anomali — keduanya adalah status GABUNGAN, bukan salah satu dari 7
  // kategori spesifik di chart.
  const cqlKategoriAnomali = useMemo(() => {
    if (!selectedKategoriKode || !layersSudahSesuaiKategori) return null
    if (selectedKategoriKode === 'sehat') return `status_anomali <> 'anomali'`
    if (selectedKategoriKode === 'anomali') return `status_anomali = 'anomali'`
    const kolom = layers?.jenis_anomali?.find((j) => j.kode === selectedKategoriKode)?.kolom
    return kolom ? `${kolom} = true` : null
  }, [selectedKategoriKode, layers, layersSudahSesuaiKategori])

  const cqlGabungan = useMemo(() => {
    const bagian = [cqlScopeKantahDari(layers), cqlProject, cqlKategoriAnomali].filter(Boolean)
    return bagian.length ? bagian.map((b) => `(${b})`).join(' AND ') : null
  }, [layers, cqlProject, cqlKategoriAnomali])

  const wmsConfig = useMemo(
    () => (tampilkanLayerChecker ? buildWmsLayerProps(geoserverConfig, { cqlFilter: cqlGabungan }) : null),
    [tampilkanLayerChecker, geoserverConfig, cqlGabungan]
  )

  const wmsConfigValidasi = useMemo(
    () => (geoserverConfigValidasi ? buildWmsLayerProps(geoserverConfigValidasi, { cqlFilter: cqlGabungan }) : null),
    [geoserverConfigValidasi, cqlGabungan]
  )

  // Begitu satu project dipilih (klik pin ATAU dropdown project di Topbar),
  // terbangkan (flyTo) peta ke titik tengah project itu — pengganti
  // fitBounds berbasis geometry WFS lama, karena sekarang tidak ada geometry
  // yang diunduh ke browser sama sekali (murni raster WMS).
  useEffect(() => {
    if (!selectedProjectId) { setFocus(null); return }
    const pin = projectPins.find((p) => String(p.dataset_id) === String(selectedProjectId))
    if (pin?.lat != null && pin?.lng != null) {
      setFocus({ lat: pin.lat, lng: pin.lng, zoom: ZOOM_FOKUS_PROJECT })
    }
  }, [selectedProjectId, projectPins])

  const projectOptions = useMemo(
    () => projectPins.map((p) => ({ value: String(p.dataset_id), label: p.nama })),
    [projectPins]
  )
  const projectTerpilih = projectPins.find((p) => String(p.dataset_id) === String(selectedProjectId))
  const mapBbox = useMemo(
    () => (selectedProjectId ? null : bboxDariPins(projectPins)),
    [selectedProjectId, projectPins]
  )

  if (loading || !data) {
    return (
      <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">Memuat data dashboard...</div>
    )
  }

  const { summary, distribusi_anomali, trend_anomali, checker_info, akurasi } = data

  return (
    <>
      <Topbar
        title="GeoDashboard Anomali Bidang Tanah"
        subtitle="Badan Pertanahan Nasional"
        projectFilter={{
          options: projectOptions,
          value: selectedProjectId,
          onChange: setSelectedProjectId,
          loading: pinsLoading,
        }}
      />

      <main className="flex-1 p-4 sm:p-6 space-y-4">
        {/* Stat cards */}
  <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3">
    <StatCard
      icon={Database}
      color="blue"
      label="Total Bidang"
      value={formatNumber(summary.total_bidang)}
      sub="100% dari keseluruhan"
    />

    <button
      type="button"
      onClick={() => pilihStatusKartu('sehat')}
      title="Klik untuk hanya menampilkan bidang sehat di peta"
      className={`text-left rounded-2xl transition ${
        selectedKategoriKode === 'sehat' ? 'ring-2 ring-emerald-400 ring-offset-1' : ''
      }`}
    >
      <StatCard
        icon={ShieldCheck}
        color="green"
        label="Bidang Sehat"
        value={formatNumber(summary.bidang_sehat)}
        sub={formatPercent(summary.bidang_sehat_pct)}
      />
    </button>

    <button
      type="button"
      onClick={() => pilihStatusKartu('anomali')}
      title="Klik untuk hanya menampilkan bidang anomali (semua jenis) di peta"
      className={`text-left rounded-2xl transition ${
        selectedKategoriKode === 'anomali' ? 'ring-2 ring-red-400 ring-offset-1' : ''
      }`}
    >
      <StatCard
        icon={AlertTriangle}
        color="red"
        label="Bidang Anomali"
        value={formatNumber(summary.bidang_anomali)}
        sub={formatPercent(summary.bidang_anomali_pct)}
      />
    </button>

    <StatCard
      icon={ClipboardCheck}
      color="purple"
      label="Anomali Bidang Sistematis"
      value="-"
      sub="Data belum tersedia"
    />

    <StatCard
      icon={Clock}
      color="slate"
      label="Anomali Bidang Non Sistematis"
      value="-"
      sub="Data belum tersedia"
    />
  </div>

        {/* Map + right column */}
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
          <div className="xl:col-span-2 card p-4">
            <div className="flex items-center justify-between mb-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="font-semibold text-slate-800 text-sm">Peta Sebaran Anomali</h2>
                  {/* Menandai sumber data yang sedang ditampilkan — mengikuti
                      type user yang login (lihat tampilkanLayerChecker/
                      tampilkanLayerValidator di atas), supaya jelas kalau
                      seorang checker/validator memang HANYA melihat data
                      miliknya sendiri, bukan berarti data sisi lain kosong. */}
                  {user?.type === 'checker' && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-50 text-blue-700">Data Checker</span>
                  )}
                  {user?.type === 'validator' && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-50 text-emerald-700">Data Validator</span>
                  )}
                </div>
                <p className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5">
                  <MapPin size={11} />
                  {projectTerpilih
                    ? `Project: ${projectTerpilih.nama}`
                    : `Seluruh project (${projectPins.length})`}
                  {selectedKategoriKode && (
                    <>
                      {' '}&middot; Kategori: <span className="font-medium text-slate-500">
                        {selectedKategoriKode === 'sehat'
                          ? 'Bidang Sehat'
                          : selectedKategoriKode === 'anomali'
                          ? 'Bidang Anomali'
                          : (distribusi_anomali.find((d) => d.kode === selectedKategoriKode)?.nama ?? selectedKategoriKode)}
                      </span>
                    </>
                  )}
                </p>
              </div>
              <a href="/admin/peta" className="text-xs text-blue-600 font-medium flex items-center gap-0.5 hover:underline shrink-0">
                Buka WebGIS <ChevronRight size={14} />
              </a>
            </div>
            {pinsLoading ? (
              <div style={{ height: 420 }} className="flex items-center justify-center text-slate-400 text-xs rounded-xl border border-slate-200">
                Memuat peta…
              </div>
            ) : (
              <MapView
                wmsConfig={wmsConfig}
                wmsConfigValidasi={wmsConfigValidasi}
                geoserverConfigForIdentify={geoserverConfig}
                geoserverConfigForIdentifyValidasi={geoserverConfigValidasi}
                bbox={mapBbox}
                focus={focus}
                fitToData
                height="420px"
              />
            )}
          </div>

          <div className="h-full">
            <div className="card p-4 h-full flex flex-col">
              <h2 className="font-semibold text-slate-800 text-sm mb-3">Distribusi 7 Kategori Anomali</h2>
              <DistribusiAnomaliList
                data={distribusi_anomali}
                total={summary.bidang_anomali}
                selectedKode={selectedKategoriKode}
                onSelectKode={setSelectedKategoriKode}
              />
            </div>
          </div>
        </div>

        {/* Trend + User Checker + Overall Accuracy */}
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-4 items-stretch">
          <div className="lg:col-span-3 card p-4">
            <h2 className="font-semibold text-slate-800 text-sm mb-1">Trend Anomali (6 Bulan Terakhir)</h2>
            <TrendAnomaliChart data={trend_anomali} />
          </div>
          <div className="lg:col-span-1">
            <UserCheckerCard checker={checker_info} subtitle={user?.kantah_nama ?? user?.instansi} />
          </div>
          <div className="lg:col-span-1">
            <OverallAccuracyCard akurasi={akurasi} />
          </div>
        </div>

      </main>
    </>
  )
}