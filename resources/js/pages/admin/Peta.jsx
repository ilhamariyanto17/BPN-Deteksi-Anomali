import { useEffect, useMemo, useState, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Search, Layers, Plus, Minus, Home, ChevronDown, ChevronUp, ChevronRight,
  ListFilter, Map as MapIcon, MousePointerClick, PlusCircle, X, MapPin, Loader2, AlertTriangle,
} from 'lucide-react'
import MapView from '../../components/MapView.jsx'
import {
  apiGetPetaBidangNasional, apiGetPetaBidangExtent, apiGetPetaBidangSatuan, apiGetPetaLayers,
  apiGetPetaRingkasanProject,
  apiGetProvinsiNasional, apiGetKabupatenKotaNasional, apiGetKecamatanNasional, apiGetDesaNasional,
} from '../../api/client.js'
import { buildWmsLayerProps, fetchWfsFeature } from '../../api/geoserver.js'
import { formatArea, formatNumber, formatPercent } from '../../utils/format.js'
import { TingkatBadge, JenisAnomaliBadge } from '../../components/Badge.jsx'

const BASEMAPS = [
  { key: 'satelit', label: 'Citra Satelit' },
  { key: 'jalan', label: 'Peta Jalan' },
  { key: 'topografi', label: 'Topografi' },
]

const TOOLBAR_ITEMS = [
  { key: 'legend', label: 'Legend', icon: ListFilter },
  { key: 'basemap', label: 'Basemap', icon: MapIcon },
  { key: 'identifikasi', label: 'Identifikasi', icon: MousePointerClick },
]

// Pusat & zoom default: cakupan 1 Indonesia (dipakai selama belum ada
// filter wilayah yang dipilih / sebelum data berhasil di-fit-bounds).
const PUSAT_INDONESIA = [-2.5, 118]
const ZOOM_INDONESIA = 5

// Level zoom minimum sebelum layer WMS (raster bidang tanah) mulai dirender.
// Di bawah level ini (mis. masih menampilkan skala 1 Indonesia/1 provinsi),
// peta cukup menampilkan pin ringkasan per project (lihat projectPins) —
// jauh lebih ringan daripada langsung menggambar WMS seluruh negara. Begitu
// pengguna zoom manual ke satu area, ATAU klik salah satu pin (yang otomatis
// flyTo + memfilter ke project itu), ATAU memilih filter wilayah, WMS baru
// dimuat.
const ZOOM_MIN_TAMPILKAN_WMS = 12

// Level zoom saat flyTo ke sebuah pin ringkasan — sengaja sedikit di atas
// ZOOM_MIN_TAMPILKAN_WMS supaya begitu selesai terbang, WMS-nya langsung
// otomatis tampil (bolehTampilkanWms bereaksi terhadap currentZoom).
const ZOOM_FOKUS_PIN = 15

// Level zoom saat flyTo ke titik tengah (lat/long) hasil pilih PROVINSI /
// KABUPATEN-KOTA di dropdown filter wilayah. Sengaja MASIH DI BAWAH
// ZOOM_MIN_TAMPILKAN_WMS (12) — provinsi/kab-kota HANYA menggerakkan peta,
// TIDAK memfilter WMS (lihat catatan di cqlWilayah), jadi begitu selesai
// terbang, peta tetap menampilkan pin ringkasan project (bukan WMS mentah
// se-provinsi/se-kabupaten yang berat & tidak tersaring). WMS baru
// otomatis aktif kalau pengguna lanjut zoom manual, atau memilih kecamatan/
// kelurahan (yang memang memfilter WMS via nama).
const ZOOM_FOKUS_PROVINSI = 8
const ZOOM_FOKUS_KABUPATEN = 10

// Level zoom saat flyTo ke titik tengah (lat/long) hasil pilih KECAMATAN /
// DESA-KELURAHAN. Beda dari provinsi/kab-kota di atas: keduanya SUDAH DI ATAS
// ZOOM_MIN_TAMPILKAN_WMS (12), karena kecamatan/kelurahan memang memfilter
// WMS via nama (lihat cqlWilayah) — begitu selesai terbang, WMS otomatis
// langsung tampil tersaring ke wilayah itu. ZOOM_FOKUS_DESA sedikit lebih
// dekat dari ZOOM_FOKUS_KECAMATAN karena cakupannya lebih sempit.
const ZOOM_FOKUS_KECAMATAN = 13
const ZOOM_FOKUS_DESA = 15

export default function Peta() {
  // Atribut BPN (NIB, kecamatan, dst) TANPA geometry — dipakai untuk daftar
  // hasil pencarian/tabel. Rendering seluruh bidang di peta dilakukan lewat
  // WMS GeoServer (lihat `wmsConfig`), bukan lagi dari state ini.
  const [dataRows, setDataRows] = useState([])
  const [bbox, setBbox] = useState(null) // bounding box hasil filter (PostGIS ST_Extent), untuk fitBounds awal
  const [highlight, setHighlight] = useState(null) // GeoJSON Feature (geometry) satu bidang yang sedang disorot
  const [focus, setFocus] = useState(null) // { lat, lng, zoom } untuk flyTo saat memilih baris/pin/hasil pencarian
  const [loadingPeta, setLoadingPeta] = useState(true)
  const [ringkasan, setRingkasan] = useState({ total: 0, ditampilkan: 0, anomali: 0, sehat: 0 })
  const [layers, setLayers] = useState(null)
  // Pin ringkasan per project untuk tampilan default (sebelum WMS dimuat) —
  // sudah ter-isolasi per kantah oleh backend (lihat ringkasanProject()).
  const [projectPins, setProjectPins] = useState([])
  // Level zoom peta saat ini, dilaporkan MapView (ZoomReporter) — dipakai
  // untuk memutuskan kapan WMS boleh mulai dirender (lihat bolehTampilkanWms)
  // dan kapan filter "buka project dari pin" harus otomatis lepas lagi.
  const [currentZoom, setCurrentZoom] = useState(ZOOM_INDONESIA)
  const [search, setSearch] = useState('')
  const [showHasilPencarian, setShowHasilPencarian] = useState(false)
  const [selected, setSelected] = useState(null)
  const [activeLayers, setActiveLayers] = useState({})
  const [expandedLayer, setExpandedLayer] = useState(null)
  const [showLegend, setShowLegend] = useState(true)
  const [showBasemapMenu, setShowBasemapMenu] = useState(false)
  // Dropdown "Prioritas" di toolbar (gaya sama seperti dropdown Basemap &
  // panel Legenda Prioritas) — menggantikan 3 tombol terpisah sebelumnya.
  const [showPrioritasMenu, setShowPrioritasMenu] = useState(false)
  const [basemap, setBasemap] = useState('satelit')
  const [identifikasiOn, setIdentifikasiOn] = useState(true)
  const basemapBtnRef = useRef(null)
  // Panel Layer (sidebar kiri) bisa dibuka/ditutup — default terbuka. Berisi
  // layer dasar (base map) DAN filter jenis anomali (dipindahkan ke sini
  // dari dropdown toolbar terpisah, lihat bagian "Jenis Anomali" di JSX).
  const [showLayerPanel, setShowLayerPanel] = useState(true)
  // Chevron (^) untuk tiap CARD di panel Layer — beda dari showLayerPanel di
  // atas (yang menyembunyikan/menampilkan seluruh panel sidebar). Dua state
  // ini masing-masing membuka/menutup ISI card "Layer" dan card "Jenis
  // Anomali" secara independen (lihat card terpisah di bawah), supaya
  // pengguna bisa mengecilkan salah satunya tanpa menutup semuanya.
  const [layerCardOpen, setLayerCardOpen] = useState(true)
  const [anomaliCardOpen, setAnomaliCardOpen] = useState(true)
  // Jumlah project (dataset) saat ini — dikirim backend (GET /peta/layers),
  // dipakai sebagai konteks di panel Layer ("dihitung dari X project") untuk
  // angka jumlah_bidang tiap jenis anomali, yang otomatis ikut berubah
  // seiring bertambah/berkurangnya project (lihat PetaController::layers()).
  const [jumlahProject, setJumlahProject] = useState(0)

  // Filter wilayah administratif berjenjang (data ASLI: wilayah_provinsis ->
  // kabupaten_kotas -> wilayah_kecamatans -> wilayah_desas), dipakai untuk
  // menyeleksi bidang tanah hasil impor SHP (tabel shp_features) yang
  // ditampilkan di peta. Dikosongkan semua = tampilkan cakupan 1 Indonesia.
  const [provinsiList, setProvinsiList] = useState([])
  const [kabupatenList, setKabupatenList] = useState([])
  const [kecamatanList, setKecamatanList] = useState([])
  const [desaList, setDesaList] = useState([])
  const [provinsiId, setProvinsiId] = useState('')
  const [kabupatenKotaId, setKabupatenKotaId] = useState('')
  const [kecamatanId, setKecamatanId] = useState('')
  const [desaId, setDesaId] = useState('')

  // Wilayah kerja DEFAULT kantah user yang sedang login (dari GET
  // /peta/layers, field wilayah_default) — kalau terisi (user role
  // "kantah"), Provinsi & Kabupaten/Kota TIDAK PERLU dipilih manual lagi:
  // otomatis dikunci ke wilayah kantah-nya sendiri (mis. kantah "Padasuka"
  // -> otomatis "Kabupaten Sumedang"), dan hanya wilayah itu saja yang bisa
  // dipilih lebih lanjut (lewat Kecamatan/Kelurahan). null untuk admin ->
  // dropdown Provinsi/Kab-Kota tetap tampil seperti biasa (cakupan nasional).
  const [wilayahDefault, setWilayahDefault] = useState(null)

  // Filter jenis anomali (checkbox multi-pilih): daftar kode+label datang dari
  // GET /peta/layers (satu sumber kebenaran, sama dengan ShpFeature::LABEL_JENIS_ANOMALI
  // di backend) supaya tidak dobel-hardcode. Kosong = tampilkan semua (tidak difilter).
  const [jenisAnomaliOptions, setJenisAnomaliOptions] = useState([])
  const [jenisAnomaliTerpilih, setJenisAnomaliTerpilih] = useState([])

  const toggleJenisAnomali = (kode) => {
    setJenisAnomaliTerpilih((s) => (s.includes(kode) ? s.filter((k) => k !== kode) : [...s, kode]))
  }

  // Filter cepat "Prioritas" di toolbar (menggantikan tombol "Anomali" lama
  // yang cuma jalan pintas buka panel Layer): memfilter kolom
  // `tingkat_keparahan` (sudah didukung backend lewat parameter `tingkat`,
  // lihat PetaController::terapkanFilterUmum()). Ditampilkan sebagai satu
  // dropdown "Prioritas" (lihat showPrioritasMenu), gaya sama seperti
  // "Legenda Prioritas" di peta.
  const [tingkatTerpilih, setTingkatTerpilih] = useState([])
  const toggleTingkat = (kode) => {
    setTingkatTerpilih((s) => (s.includes(kode) ? s.filter((k) => k !== kode) : [...s, kode]))
  }

  // Filter "buka project tertentu" — diisi kalau halaman ini dibuka lewat
  // link "Buka di Peta WebGIS" dari Impor Data (mis. /admin/peta?dataset_id=3&dataset_nama=Cimahi+A),
  // ATAU saat pengguna klik salah satu pin ringkasan di peta (lihat
  // pilihProjectDariPin). Beda dari filter wilayah/jenis anomali di atas:
  // ini SATU project spesifik, bukan kategori umum.
  const [searchParams, setSearchParams] = useSearchParams()
  const [datasetIdFilter, setDatasetIdFilter] = useState(() => searchParams.get('dataset_id') || '')
  const [datasetNamaFilter, setDatasetNamaFilter] = useState(() => searchParams.get('dataset_nama') || '')

  // Dari mana asal filter project di atas: 'url' kalau dibuka lewat deep
  // link "Buka di Peta WebGIS" (niat eksplisit pengguna, tetap dipertahankan
  // walau di-zoom out), 'pin' kalau berasal dari klik pin ringkasan di peta
  // (harus otomatis lepas lagi begitu pengguna zoom out — lihat efek terkait
  // di bawah). null = tidak ada filter project aktif.
  const [filterSource, setFilterSource] = useState(() => (searchParams.get('dataset_id') ? 'url' : null))

  // Kontrol kapan peta boleh auto fitBounds/zoom ke cakupan data hasil filter.
  // PENTING: default-nya FALSE (bukan true) — supaya tampilan awal (1
  // Indonesia, belum ada filter apa pun) TIDAK ikut auto-zoom begitu extent
  // nasionalnya selesai diambil. Hanya di-set true saat memang ada filter
  // wilayah yang dipilih SECARA EKSPLISIT oleh pengguna (lihat useEffect di
  // bawah), atau kalau halaman dibuka lewat deep link "Buka di Peta WebGIS"
  // dari Impor Data (sudah bawa dataset_id di URL). SENGAJA tetap false saat
  // klik pin ringkasan (lihat pilihProjectDariPin) — di situ perpindahan
  // peta dikendalikan lewat `focus`/flyTo, bukan fitBounds.
  const [fitOnNextData, setFitOnNextData] = useState(() => Boolean(searchParams.get('dataset_id')))

  // Menandai render pertama, supaya efek "nyalakan lagi auto-fit saat filter
  // wilayah/pencarian berubah" di bawah TIDAK ikut jalan saat mount (efek
  // dengan dependency array tetap jalan sekali di awal render walau tidak
  // ada perubahan apa pun — itu penyebab bug lama "auto-zoom" begitu halaman
  // baru dibuka).
  const isMountRef = useRef(true)

  const resetFilterProject = () => {
    setDatasetIdFilter('')
    setDatasetNamaFilter('')
    setFilterSource(null)
    setFitOnNextData(true)
    setSearchParams((sp) => { sp.delete('dataset_id'); sp.delete('dataset_nama'); return sp }, { replace: true })
  }

  const geoserverConfig = layers?.geoserver
  // Layer KEDUA (data validator, tabel shp_features_validasi) — dikirim
  // backend lewat GET /peta/layers field `geoserver_validasi` (lihat
  // PetaController::layers()). Bentuknya sama persis dengan geoserverConfig
  // di atas (base_url/workspace sama, cuma nama layer beda), jadi bisa
  // dipakai ulang dengan helper buildWmsLayerProps() yang sama.
  const geoserverConfigValidasi = layers?.geoserver_validasi

  // CATATAN (versi lama): kolom `jenis_anomali` di GeoServer adalah JSON
  // array, dan itu TIDAK bisa difilter langsung lewat CQL_FILTER (kolom JSON
  // tidak ter-expose sebagai atribut biasa ke datastore GeoServer). Solusi
  // sebelumnya merakit CQL_FILTER "id IN (...)" dari daftar ID hasil query
  // `/peta/bidang`, dipadatkan supaya URL tidak kepanjangan — tapi itu tetap
  // gagal untuk kategori dengan banyak bidang yang ID-nya tidak berurutan
  // (mis. "Overlap-gap", biasanya kategori terbesar & tersebar di banyak
  // dataset/import): setelah dipadatkan pun string CQL-nya masih kepanjangan,
  // jadi filter dilewati sama sekali dan peta menampilkan SEMUA bidang.
  //
  // Solusi sekarang: backend menyediakan kolom BOOLEAN scalar khusus per
  // jenis anomali (mis. `anomali_overlap_gap`), satu-satu — kolom ini BUKAN
  // JSON jadi bisa langsung dipakai CQL_FILTER ("anomali_overlap_gap = true"),
  // tanpa bergantung sama sekali pada jumlah/urutan ID yang cocok. Nama
  // kolomnya datang dari GET /peta/layers (field `kolom` tiap jenis anomali)
  // — satu sumber kebenaran yang sama dengan ShpFeature::KOLOM_JENIS_ANOMALI
  // di backend, supaya tidak dobel-hardcode di frontend.
  const cqlJenisAnomali = useMemo(() => {
    if (!jenisAnomaliTerpilih.length) return null
    const klausa = jenisAnomaliTerpilih
      .map((kode) => jenisAnomaliOptions.find((j) => j.kode === kode)?.kolom)
      .filter(Boolean)
      .map((kolom) => `${kolom} = true`)
    if (!klausa.length) return null
    return klausa.length === 1 ? klausa[0] : `(${klausa.join(' OR ')})`
  }, [jenisAnomaliTerpilih, jenisAnomaliOptions])

  // Filter cepat "Prioritas Tinggi/Sedang/Sehat" (lihat tingkatTerpilih di
  // atas) — memfilter langsung di WMS, sama pola dengan cqlJenisAnomali di
  // atas (kolom scalar, gampang di-IN-kan). PENTING: opsi 'sehat' BUKAN nilai
  // kolom `tingkat_keparahan` (bidang sehat nilainya 'tidak_ada' di kolom
  // itu) — bidang sehat ditandai lewat kolom `status_anomali = 'sehat'`,
  // jadi klausanya harus pakai kolom yang berbeda untuk opsi ini, digabung
  // OR dengan opsi tingkat_keparahan lain kalau dipilih sekaligus.
  const cqlTingkat = useMemo(() => {
    if (!tingkatTerpilih.length) return null
    const klausa = tingkatTerpilih.map((t) =>
      t === 'sehat' ? `status_anomali = 'sehat'` : `tingkat_keparahan = '${t}'`
    )
    return klausa.length === 1 ? klausa[0] : `(${klausa.join(' OR ')})`
  }, [tingkatTerpilih])

  // Isolasi per kantah UNTUK LAYER WMS (bukan cuma tabel/pencarian): GeoServer
  // membaca langsung ke Postgres, jadi TIDAK otomatis ikut scoping kantah yang
  // sudah diterapkan di query Laravel (`/peta/bidang`). `kantah_scope_dataset_ids`
  // dari GET /peta/layers berisi daftar dataset_id milik kantah user (null utk
  // admin = tidak dibatasi) — dirakit di sini jadi "dataset_id IN (...)" supaya
  // user kantah TIDAK melihat bidang tanah milik kantah lain di peta.
  const cqlScopeKantah = useMemo(() => {
    const ids = layers?.kantah_scope_dataset_ids
    if (!ids) return null // null = admin, tidak dibatasi
    if (!ids.length) return 'dataset_id IN (-1)' // kantah ini belum punya project apapun -> map kosong
    return `dataset_id IN (${ids.join(',')})`
  }, [layers])

  // Filter "buka project tertentu" (dari link Impor Data / klik pin) — ID
  // dataset-nya sudah pasti angka, jadi cukup langsung dipakai, tidak perlu
  // dipadatkan seperti daftar id fitur di atas.
  const cqlProject = useMemo(
    () => (datasetIdFilter ? `dataset_id=${Number(datasetIdFilter)}` : null),
    [datasetIdFilter]
  )

  // *** PERBAIKAN UTAMA (bug filter wilayah tidak tersaring di peta) ***
  // Sebelumnya filter wilayah (provinsi/kab-kota/kecamatan/desa) HANYA
  // dipakai untuk query Laravel (`/peta/bidang`, yang mengisi daftar hasil
  // pencarian & bbox) — TIDAK PERNAH dikirim sebagai CQL_FILTER ke WMS.
  // Akibatnya, walau pengguna sudah memilih kecamatan/kelurahan tertentu,
  // layer WMS (bidang tanah yang benar-benar digambar di peta) tetap
  // menampilkan SEMUA bidang tanpa tersaring wilayah.
  //
  // Di sini kita rakit klausanya sama seperti request ke Laravel: paling
  // spesifik menang (desa > kecamatan > kabupaten/kota > provinsi), lalu
  // masukkan ke cqlGabungan di bawah supaya WMS juga ikut tersaring.
  //
  // ASUMSI: tabel yang dibaca GeoServer (shp_features) punya kolom
  // `desa_id`, `kecamatan_id`, `kabupaten_kota_id`, `provinsi_id` — sama
  // seperti parameter yang sudah dikirim ke apiGetPetaBidangNasional/
  // apiGetPetaBidangExtent. Kalau nama kolom aslinya berbeda (mis. beda
  // penamaan snake_case atau pakai foreign key lain), sesuaikan string
  // nama kolom di bawah ini.
  // const cqlWilayah = useMemo(() => {
  //   if (desaId) return `desa_id = ${Number(desaId)}`
  //   if (kecamatanId) return `kecamatan_id = ${Number(kecamatanId)}`
  //   if (kabupatenKotaId) return `kabupaten_kota_id = ${Number(kabupatenKotaId)}`
  //   if (provinsiId) return `provinsi_id = ${Number(provinsiId)}`
  //   return null
  // }, [desaId, kecamatanId, kabupatenKotaId, provinsiId])

// Escape tanda kutip + rapikan spasi berlebih, dipakai sebelum nama wilayah
// masuk ke klausa CQL ILIKE di bawah.
function siapkanNamaCql(nama) {
  return String(nama).trim().replace(/\s+/g, ' ').replace(/'/g, "''")
}

// PENTING: hanya KECAMATAN & DESA/KELURAHAN yang memfilter WMS. Provinsi &
// Kabupaten/Kota TIDAK dipakai di sini sama sekali — di level itu peta
// hanya di-flyTo ke titik tengah wilayahnya (lihat efek fokusWilayahAtas di
// bawah), bukan menyaring WMS, karena kolom di shp_features (hasil import
// SHP per-kecamatan/kelurahan) tidak reliabel dicocokkan ke level provinsi/
// kabupaten.
//
// *** Kenapa sebelumnya WMS tidak muncul walau request 200 ***
// Filter lama pakai exact match ("kecamatan='...'"/"kelurahan='...'") dengan
// nama dari tabel master wilayah_kecamatans/wilayah_desas. Nama itu HAMPIR
// PASTI tidak identik 1:1 dengan teks kolom kecamatan/kelurahan hasil import
// SHP (beda kapitalisasi, spasi ganda, atau prefiks "KEC."/"KEL."). CQL '='
// itu case-sensitive & strict, jadi kalau meleset sedikit saja, GeoServer
// tetap balas 200 OK tapi dengan 0 fitur yang cocok -> tile kosong. Solusi:
// pakai ILIKE (case-insensitive) + wildcard di kedua sisi, jauh lebih
// toleran terhadap perbedaan penulisan seperti itu.
const cqlWilayah = useMemo(() => {

  if (desaId) {
    const desa = desaList.find(d => String(d.id) === String(desaId))
    if (desa) {
      return `kelurahan ILIKE '%${siapkanNamaCql(desa.nama)}%'`
    }
  }

  if (kecamatanId) {
    const kecamatan = kecamatanList.find(k => String(k.id) === String(kecamatanId))
    if (kecamatan) {
      return `kecamatan ILIKE '%${siapkanNamaCql(kecamatan.nama)}%'`
    }
  }

  return null

}, [
  desaId,
  kecamatanId,
  desaList,
  kecamatanList
])

  // Gabungan semua filter di atas (AND) — semuanya independen, jadi aman
  // digabung selama tidak kosong semua.
  const cqlSearch = useMemo(() => {
  if (!search.trim()) return null;

  // Escape tanda kutip agar CQL tidak rusak
  const keyword = search.trim().replace(/'/g, "''");

  return `(
    kelurahan ILIKE '%${keyword}%'
    OR kecamatan ILIKE '%${keyword}%'
  )`;
}, [search]);
const cqlGabungan = useMemo(() => {
  const bagian = [
    cqlScopeKantah,
    cqlProject,
    cqlJenisAnomali,
    cqlTingkat,
    cqlWilayah,
    cqlSearch, // <-- tambahkan ini
  ].filter(Boolean);

  return bagian.length
    ? bagian.map((b) => `(${b})`).join(" AND ")
    : null;
}, [
  cqlScopeKantah,
  cqlProject,
  cqlJenisAnomali,
  cqlTingkat,
  cqlWilayah,
  cqlSearch,
]);
  // geoserverConfig bisa `null` (backend GET /peta/layers sengaja mengirim
  // null kalau tipe kantah user login tidak boleh melihat layer checker,
  // lihat PetaController::layers()) — kalau null, JANGAN buat props WMS
  // sama sekali (kembalikan null), supaya <MapView> tidak merender layer
  // checker untuk kantah bertipe "validator".
  const wmsConfig = useMemo(
    () => (geoserverConfig ? buildWmsLayerProps(geoserverConfig, { cqlFilter: cqlGabungan }) : null),
    [geoserverConfig, cqlGabungan]
  )
  // Props WMSTileLayer untuk layer KEDUA (data validator) — SENGAJA pakai
  // cqlGabungan yang SAMA dengan layer checker di atas (filter wilayah/jenis
  // anomali/project/pencarian berlaku identik ke kedua tabel, karena skema
  // kolomnya sama persis, lihat ShpFeatureValidasi extends ShpFeature).
  // Sama seperti wmsConfig di atas: null kalau tipe kantah user login tidak
  // boleh melihat layer validator (geoserverConfigValidasi === null).
  const wmsConfigValidasi = useMemo(
    () => (geoserverConfigValidasi ? buildWmsLayerProps(geoserverConfigValidasi, { cqlFilter: cqlGabungan }) : null),
    [geoserverConfigValidasi, cqlGabungan]
  )

  
  // Kapan WMS (raster bidang tanah) boleh mulai dirender: begitu pengguna
  // sudah "mempersempit" cakupan, entah lewat zoom manual sampai level yang
  // cukup dekat, ATAU lewat filter WILAYAH administratif spesifik (provinsi/
  // kab-kota/kecamatan/desa — pilihan eksplisit lewat dropdown, cakupannya
  // pasti sudah sempit meski peta belum di-zoom penuh).
  //
  // `datasetIdFilter` SENGAJA tidak ikut kondisi ini: baik untuk klik pin
  // maupun deep link URL, WMS akan tampil dengan sendirinya begitu peta
  // selesai terbang (flyTo/fitBounds) ke lokasinya dan currentZoom naik
  // melewati ambang batas — bukan dipaksa tampil dari filter itu sendiri.
  // Provinsi/Kabupaten-Kota SENGAJA tidak ikut kondisi ini lagi: keduanya
  // cuma menggerakkan peta (flyTo), tidak memfilter WMS, jadi memaksa WMS
  // tampil di level itu berarti menggambar WMS TANPA filter wilayah sama
  // sekali (seluruh negara) — berat & tidak sesuai maksud pengguna. WMS baru
  // otomatis aktif kalau pengguna zoom manual sampai level cukup dekat, ATAU
  // memilih kecamatan/kelurahan (yang memang memfilter WMS via nama, lihat
  // cqlWilayah).
  const bolehTampilkanWms =
    currentZoom >= ZOOM_MIN_TAMPILKAN_WMS ||
    Boolean(desaId || kecamatanId)

  // Dipanggil saat pengguna membuka satu project tertentu — baik lewat klik
  // pin ringkasan di peta (source='pin') MAUPUN lewat dropdown "Pilih
  // Project" langsung di toolbar (source='manual', lihat pilihProjectDariDropdown
  // di bawah). Sama-sama: terbang (flyTo) ke lokasi project itu dengan zoom
  // yang cukup dekat (ZOOM_FOKUS_PIN, di atas ZOOM_MIN_TAMPILKAN_WMS) supaya
  // WMS otomatis dimuat begitu sampai, + otomatis mengaktifkan filter "buka
  // project tertentu" (chip banner biru) supaya WMS yang muncul juga
  // langsung tersaring hanya ke project itu, bukan seluruh data.
  //
  // Beda source='pin' vs 'manual': keduanya SAMA-SAMA tidak otomatis lepas
  // hanya karena zoom out — lihat efek "Zoom out -> balik ke pointer" di
  // bawah, yang HANYA melepas otomatis untuk source 'pin'. Kalau nanti mau
  // pilihan dropdown juga ikut auto-lepas saat zoom out, ganti source di
  // pilihProjectDariDropdown jadi 'pin' juga. Untuk sekarang dibedakan
  // ('manual') karena pilih lewat dropdown adalah niat eksplisit yang lebih
  // kuat (mirip deep link 'url'), jadi wajar dipertahankan sampai pengguna
  // sendiri yang klik "Tampilkan semua project".
  function bukaProject(pin, source) {
    const lat = pin.center_lat ?? pin.lat ?? pin.latitude
    const lng = pin.center_lng ?? pin.lng ?? pin.longitude

    setFitOnNextData(false)
    setDatasetIdFilter(String(pin.dataset_id))
    setDatasetNamaFilter(pin.nama)
    setFilterSource(source)

    if (lat != null && lng != null) {
      setFocus({ lat, lng, zoom: ZOOM_FOKUS_PIN })
    }

    setSearchParams(
      (sp) => { sp.set('dataset_id', String(pin.dataset_id)); sp.set('dataset_nama', pin.nama); return sp },
      { replace: true }
    )
  }

  function pilihProjectDariPin(pin) {
    bukaProject(pin, 'pin')
  }

  // Dipanggil dari dropdown "Pilih Project" di toolbar. `projectPins` sudah
  // berisi semua project (termasuk center_lat/center_lng-nya, lihat
  // apiGetPetaRingkasanProject) — dropdown ini tinggal mencari pin yang
  // dataset_id-nya cocok, jadi tidak perlu request tambahan.
  function pilihProjectDariDropdown(datasetId) {
    if (!datasetId) { resetFilterProject(); return }
    const pin = projectPins.find((p) => String(p.dataset_id) === String(datasetId))
    if (pin) bukaProject(pin, 'manual')
  }

  const layersInitRef = useRef(false)
  useEffect(() => {
    apiGetPetaLayers(datasetIdFilter || undefined).then((data) => {
      setLayers(data)
      if (!layersInitRef.current) {
        const init = {}
        data.layer_dasar.forEach((l) => { init[l.key] = l.default })
        setActiveLayers(init)
        layersInitRef.current = true
      }
      setJenisAnomaliOptions(data.jenis_anomali ?? [])
      setJumlahProject(data.jumlah_project ?? 0)
      setWilayahDefault(data.wilayah_default ?? null)
    }).catch(() => {})
  }, [datasetIdFilter])

  // User kantah (wilayahDefault terisi) -> otomatis kunci Provinsi ke
  // provinsi wilayah kerjanya sendiri, begitu wilayahDefault datang dari
  // backend. Ini memicu efek "Provinsi berubah" yang sudah ada di bawah
  // (memuat daftar Kabupaten/Kota-nya), lalu efek berikutnya yang mengunci
  // Kabupaten/Kota begitu daftarnya siap (lihat efek di bawah).
  useEffect(() => {
    if (wilayahDefault?.provinsi_id && !provinsiId) {
      setProvinsiId(String(wilayahDefault.provinsi_id))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wilayahDefault])

  // Begitu daftar Kabupaten/Kota untuk provinsi yang otomatis terkunci di
  // atas selesai dimuat, kunci juga Kabupaten/Kota-nya ke wilayah kerja
  // kantah (mis. "Kabupaten Sumedang") — pengguna kantah TIDAK perlu memilih
  // keduanya secara manual sama sekali (lihat kondisi render Provinsi/
  // Kabupaten-Kota di JSX, disembunyikan & diganti badge read-only kalau
  // wilayahDefault terisi).
  useEffect(() => {
    if (wilayahDefault?.kabupaten_kota_id && !kabupatenKotaId && kabupatenList.length) {
      const cocok = kabupatenList.some((k) => String(k.id) === String(wilayahDefault.kabupaten_kota_id))
      if (cocok) setKabupatenKotaId(String(wilayahDefault.kabupaten_kota_id))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wilayahDefault, kabupatenList])

  useEffect(() => {
    apiGetPetaRingkasanProject().then(setProjectPins).catch(() => setProjectPins([]))
  }, [])

  useEffect(() => {
    apiGetProvinsiNasional().then(setProvinsiList).catch(() => {})
  }, [])

  // Provinsi berubah -> muat daftar kabupaten/kota, reset level di bawahnya.
  useEffect(() => {
    setKabupatenKotaId(''); setKecamatanId(''); setDesaId('')
    setKabupatenList([]); setKecamatanList([]); setDesaList([])
    if (!provinsiId) return
    apiGetKabupatenKotaNasional(provinsiId).then(setKabupatenList).catch(() => {})
  }, [provinsiId])

  // Kabupaten/Kota berubah -> muat daftar kecamatan, reset level di bawahnya.
  useEffect(() => {
    setKecamatanId(''); setDesaId('')
    setKecamatanList([]); setDesaList([])
    if (!kabupatenKotaId) return
    apiGetKecamatanNasional(kabupatenKotaId).then(setKecamatanList).catch(() => {})
  }, [kabupatenKotaId])

  // Kecamatan berubah -> muat daftar kelurahan/desa, reset level di bawahnya.
  useEffect(() => {
    setDesaId('')
    setDesaList([])
    if (!kecamatanId) return
    apiGetDesaNasional(kecamatanId).then(setDesaList).catch(() => {})
  }, [kecamatanId])

  // Filter wilayah/pencarian berubah lewat aksi MANUAL pengguna (bukan klik
  // pin) -> nyalakan lagi auto fitBounds untuk pemuatan data berikutnya.
  // Dilewati saat MOUNT PERTAMA (lihat isMountRef).
  useEffect(() => {
    if (isMountRef.current) { isMountRef.current = false; return }
    setFitOnNextData(true)
  }, [search, provinsiId, kabupatenKotaId, kecamatanId, desaId])

  // Pilih PROVINSI / KABUPATEN-KOTA / KECAMATAN / DESA-KELURAHAN -> flyTo ke
  // titik tengah (lat/long) wilayah itu SENDIRI (masing-masing dari
  // provinsiList/kabupatenList/kecamatanList/desaList — keempatnya sudah
  // membawa field lat/lng dari tabel referensi wilayah_*, lihat
  // WilayahAdministratifController). Makin spesifik levelnya, makin
  // diprioritaskan (desa > kecamatan > kabupaten/kota > provinsi).
  //
  // *** PERBAIKAN (bug "pilih kecamatan/desa tidak zoom ke lokasi") ***
  // Sebelumnya efek ini SENGAJA di-skip untuk kecamatan/desa (`if
  // (kecamatanId || desaId) return`) dan zoom-nya digantungkan SEPENUHNYA ke
  // bbox hasil query bidang tanah (fitOnNextData, lihat efek fetch bidang di
  // bawah) — kalau bbox itu null/gagal (mis. belum ada data SHP yang match
  // nama wilayahnya, atau request-nya gagal), peta TIDAK PERNAH berpindah
  // sama sekali. Sekarang kecamatan/desa flyTo ke koordinatnya sendiri
  // (independen dari ada/tidaknya data bidang tanah) — SAMA PERSIS seperti
  // provinsi/kabupaten di bawah. Begitu bbox hasil filter data (kalau ada)
  // datang, FitToBbox di MapView akan mempersempit lagi ke cakupan data yang
  // sebenarnya (lihat efek fetch bidang) — dua-duanya aman dipakai bersamaan,
  // yang belakangan datang menang.
  //
  // CATATAN: kode di bawah mencoba beberapa kemungkinan nama field lat/long
  // (latitude/lat/center_lat, longitude/lng/long/center_lng) supaya tetap
  // jalan walau penamaan field di response API sedikit berbeda. Kalau
  // ternyata field aslinya beda lagi, sesuaikan daftar di sini.
  useEffect(() => {
    let wilayah = null
    let zoom = null

    if (desaId) {
      wilayah = desaList.find((d) => String(d.id) === String(desaId))
      zoom = ZOOM_FOKUS_DESA
    } else if (kecamatanId) {
      wilayah = kecamatanList.find((k) => String(k.id) === String(kecamatanId))
      zoom = ZOOM_FOKUS_KECAMATAN
    } else if (kabupatenKotaId) {
      wilayah = kabupatenList.find((k) => String(k.id) === String(kabupatenKotaId))
      zoom = ZOOM_FOKUS_KABUPATEN
    } else if (provinsiId) {
      wilayah = provinsiList.find((p) => String(p.id) === String(provinsiId))
      zoom = ZOOM_FOKUS_PROVINSI
    }

    if (!wilayah) return

    const lat = wilayah.latitude ?? wilayah.lat ?? wilayah.center_lat
    const lng = wilayah.longitude ?? wilayah.lng ?? wilayah.long ?? wilayah.center_lng

    if (lat == null || lng == null) {
      // eslint-disable-next-line no-console
      console.warn(
        '[Peta] Wilayah tidak punya lat/long (cek nama field di response API):',
        wilayah
      )
      return
    }

    setFocus({ lat: Number(lat), lng: Number(lng), zoom })
  }, [provinsiId, kabupatenKotaId, kecamatanId, desaId, provinsiList, kabupatenList, kecamatanList, desaList])

  // "Zoom out -> balik ke pointer": kalau filter project yang sedang aktif
  // berasal dari klik PIN (bukan deep link URL — itu tetap dipertahankan
  // meski zoom out) dan pengguna zoom out melewati ambang batas WMS, lepas
  // otomatis filter itu supaya peta kembali menampilkan SEMUA pin ringkasan
  // dan siap diklik lagi.
  useEffect(() => {
    if (filterSource === 'pin' && datasetIdFilter && currentZoom < ZOOM_MIN_TAMPILKAN_WMS) {
      setDatasetIdFilter('')
      setDatasetNamaFilter('')
      setFilterSource(null)
      setSearchParams((sp) => { sp.delete('dataset_id'); sp.delete('dataset_nama'); return sp }, { replace: true })
    }
  }, [currentZoom, filterSource, datasetIdFilter, setSearchParams])

  // Memuat ulang DAFTAR ATRIBUT bidang tanah (bukan geometry — itu tugas WMS)
  // setiap kali pencarian atau filter wilayah berubah, plus bounding box
  // (dihitung PostGIS ST_Extent) untuk fitBounds awal ke cakupan hasil filter.
  // Prioritas filter: desa > kecamatan > kabupaten/kota > provinsi (kalau
  // lebih dari satu level dikirim, backend memakai yang paling spesifik saja)
  // — SAMA seperti prioritas cqlWilayah di atas, supaya daftar hasil
  // pencarian, bbox, dan layer WMS yang tampil di peta selalu konsisten
  // menunjuk ke wilayah yang sama.
useEffect(() => {
  setLoadingPeta(true)

  const params = { 
    search: search || undefined 
  }

  // Filter bidang hanya mulai dari Kecamatan dan Kelurahan. PENTING: nama
  // parameter di sini HARUS `desa_id`/`kecamatan_id` — itu yang dibaca
  // PetaController::terapkanFilterWilayah() (lihat backend). Sebelumnya
  // parameter ini salah nama (`kelurahan`/`kecamatan`, sementara isinya ID)
  // sehingga backend TIDAK PERNAH menerapkan filter wilayah ke endpoint
  // /peta/bidang & /peta/bidang-extent — akibatnya bounding box yang dipakai
  // untuk zoom (FitToBbox di MapView) tetap cakupan nasional, jadi peta tidak
  // pernah zoom ke lokasi kecamatan/kelurahan yang baru dipilih.
  if (desaId) {
    params.desa_id = desaId
  }
  else if (kecamatanId) {
    params.kecamatan_id = kecamatanId
  }

  if (datasetIdFilter) {
    params.dataset_id = datasetIdFilter
  }

  if (jenisAnomaliTerpilih.length) {
    params.jenis = jenisAnomaliTerpilih
    params.limit = 0
  }

  if (tingkatTerpilih.length) {
    // 'sehat' bukan nilai kolom tingkat_keparahan (lihat catatan di
    // cqlTingkat/toggleTingkat) — dikirim lewat parameter `status` terpisah,
    // digabung OR dengan `tingkat` di backend (lihat
    // PetaController::terapkanFilterUmum()).
    const tingkatKode = tingkatTerpilih.filter((t) => t !== 'sehat')
    if (tingkatKode.length) params.tingkat = tingkatKode
    if (tingkatTerpilih.includes('sehat')) params.status = 'sehat'
    params.limit = 0
  }

  Promise.all([
    apiGetPetaBidangNasional(params),
    apiGetPetaBidangExtent(params).catch(() => null),
  ])
    .then(([data, extent]) => {
      setDataRows(data.data ?? [])
      setRingkasan({
        total: data.total_fitur ?? 0,
        ditampilkan: data.jumlah_ditampilkan ?? 0,
        anomali: data.total_anomali ?? 0,
        sehat: data.total_sehat ?? 0,
      })
      setBbox(extent)
    })
    .catch(() => {
      setDataRows([])
      setBbox(null)
    })
    .finally(() => setLoadingPeta(false))

}, [
  search,
  provinsiId,
  kabupatenKotaId,
  kecamatanId,
  desaId,
  jenisAnomaliTerpilih,
  tingkatTerpilih,
  datasetIdFilter
])
  // Hasil pencarian yang dipilih pengguna dari daftar hasil (mengetik NIB/
  // kecamatan/kelurahan) — dibatasi 20 baris teratas agar dropdown ringkas.
  const hasilPencarian = useMemo(() => (search ? dataRows.slice(0, 20) : []), [search, dataRows])

  /**
   * Dipanggil saat pengguna memilih satu bidang, baik dari daftar hasil
   * pencarian maupun (nanti) dari tabel data lain yang memakai `id`/`nib`
   * yang sama pada tabel shp_features. Peta otomatis flyTo ke lokasi bidang
   * tsb (pakai center_lat/center_lng yang sudah tersedia di baris atribut,
   * jadi tidak perlu menunggu geometry), lalu geometry lengkapnya diambil
   * lewat WFS (atau fallback endpoint Laravel) untuk menyorot (highlight)
   * bentuk bidangnya secara presisi.
   */
  async function pilihBidang(row) {
    setSelected(row)
    setShowHasilPencarian(false)
    if (row.center_lat != null && row.center_lng != null) {
      setFocus({ lat: row.center_lat, lng: row.center_lng, zoom: 17 })
    }
    try {
      const feature = geoserverConfig
        ? await fetchWfsFeature(geoserverConfig, { id: row.id })
        : await apiGetPetaBidangSatuan({ id: row.id })
      if (feature) setHighlight(feature)
    } catch {
      // WFS/GeoServer tidak terjangkau — peta tetap flyTo ke lokasi bidang
      // (dari center_lat/center_lng), hanya outline highlight yang tidak tampil.
    }
  }

  // Dipanggil saat pencarian dikosongkan (baik lewat tombol X maupun
  // backspace sampai habis — lihat onChange input di bawah).
  //
  // *** Kenapa sebelumnya peta terlihat "kosong" setelah pencarian dihapus ***
  // `search` dikosongkan memang sudah memicu refetch dataRows/bbox (lihat
  // efek fetch bidang di atas, `search` ada di dependency-nya) DAN
  // menghapus cqlSearch dari WMS. Tapi `focus` — yang di-set ke titik
  // super rapat (zoom 17) saat pengguna sebelumnya memilih satu bidang lewat
  // pilihBidang() — TIDAK pernah ikut direset. Karena MapView cuma bereaksi
  // saat *nilai* focus berubah, peta tetap "nyangkut" di zoom 17 di lokasi
  // bidang lama; kalau di titik itu memang tidak ada bidang lain yang cocok
  // dengan filter yang tersisa, hasilnya terlihat kosong. Solusi: reset
  // focus (dan highlight/selected) eksplisit di sini.
  const resetPencarian = () => {
    setSearch('')
    setShowHasilPencarian(false)
    setSelected(null)
    setHighlight(null)
    setFitOnNextData(true)
    // Kalau tidak ada filter wilayah/project lain yang masih aktif, berarti
    // ini benar-benar "kembali ke awal" -> flyTo eksplisit ke tampilan
    // nasional. Kalau masih ada filter wilayah aktif, biarkan peta tetap
    // di situ; fitOnNextData + bbox hasil filter yang tersisa yang akan
    // menyesuaikan cakupannya (bukan dipaksa ke Indonesia).
    if (!provinsiId && !kabupatenKotaId && !kecamatanId && !desaId && !datasetIdFilter) {
      setFocus({ lat: PUSAT_INDONESIA[0], lng: PUSAT_INDONESIA[1], zoom: ZOOM_INDONESIA })
    }
  }

  // Sama seperti resetPencarian di atas: sebelumnya hanya mengosongkan
  // ID filter wilayah tanpa pernah mereset `focus`/`highlight`/`selected`,
  // jadi peta tidak benar-benar "kembali ke awal" walau dropdown-nya sudah
  // balik ke "Semua Provinsi" dst.
  const resetFilterWilayah = () => {
    // User kantah: Provinsi/Kabupaten-Kota TERKUNCI ke wilayah kerjanya
    // sendiri (lihat wilayahDefault) — "reset" di sini hanya melepas
    // Kecamatan/Kelurahan, BUKAN keluar dari wilayah kerjanya.
    if (!wilayahDefault) {
      setProvinsiId(''); setKabupatenKotaId('')
    }
    setKecamatanId(''); setDesaId('')
    setSelected(null)
    setHighlight(null)
    setFitOnNextData(true)
    // Kalau tidak ada pencarian/project lain yang masih aktif, balik peta
    // ke tampilan nasional (admin) atau ke wilayah kerja kantah (kantah)
    // secara eksplisit (lihat alasan di resetPencarian).
    if (!search.trim() && !datasetIdFilter) {
      if (wilayahDefault) {
        // Peta tetap di wilayah kerja kantah — efek fokusWilayahAtas (flyTo
        // ke titik tengah kabupaten/kota) sudah menangani ini begitu
        // provinsiId/kabupatenKotaId terkunci, tidak perlu di-set ulang di
        // sini supaya tidak balik ke tampilan 1 Indonesia.
      } else {
        setFocus({ lat: PUSAT_INDONESIA[0], lng: PUSAT_INDONESIA[1], zoom: ZOOM_INDONESIA })
      }
    }
  }

  const namaProvinsi = useMemo(() => provinsiList.find((p) => String(p.id) === String(provinsiId))?.nama, [provinsiList, provinsiId])
  const namaKabupaten = useMemo(() => kabupatenList.find((k) => String(k.id) === String(kabupatenKotaId))?.nama, [kabupatenList, kabupatenKotaId])
  const namaKecamatan = useMemo(() => kecamatanList.find((k) => String(k.id) === String(kecamatanId))?.nama, [kecamatanList, kecamatanId])

  return (
    <main className="flex-1 flex flex-col h-screen overflow-hidden">
      {/* Toolbar atas */}
      <div className="px-4 sm:px-6 py-3 border-b border-slate-200 bg-white space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h1 className="font-bold text-slate-800 text-2xl">Peta (WebGIS)</h1>
          {loadingPeta && (
            <p className="text-xs text-slate-500 flex items-center gap-1.5">
              <Loader2 size={12} className="animate-spin" /> Memuat data&hellip;
            </p>
          )}
        </div>

        {/* Baris pencarian (kiri) & ringkasan total (kanan) — dibagi 2 grid,
            BUKAN lagi StatCard bergaya kartu seperti Beranda: di sini cukup
            teks sederhana "Total Bidang / Total Anomali / Total Sehat",
            angkanya mengikuti FILTER yang sedang aktif di halaman Peta ini
            (wilayah/jenis anomali/prioritas/project/pencarian — lihat
            `ringkasan`, diisi dari respons GET /peta/bidang yang sudah
            menerapkan seluruh filter tsb, lihat PetaController::bidang()). */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
          <div className="relative min-w-[220px] max-w-sm">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => {
                const value = e.target.value
                if (value === '') {
                  // Dikosongkan (backspace sampai habis) -> reset penuh,
                  // termasuk balikin peta (lihat resetPencarian di atas).
                  resetPencarian()
                } else {
                  setSearch(value)
                  setShowHasilPencarian(true)
                }
              }}
              onFocus={() => setShowHasilPencarian(true)}
              placeholder="Cari NIB / Kecamatan / Kelurahan"
              className="w-full text-sm border border-slate-300 rounded-lg pl-9 pr-8 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
            />
            {search && (
              <button
                type="button"
                onClick={resetPencarian}
                title="Hapus pencarian"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X size={14} />
              </button>
            )}
            {showHasilPencarian && search && (
              <div className="absolute top-full left-0 right-0 mt-1 bg-white rounded-lg shadow-lg border border-slate-200 py-1 z-30 max-h-72 overflow-y-auto">
                {hasilPencarian.length === 0 && (
                  <p className="px-3 py-2 text-xs text-slate-400">Tidak ada bidang yang cocok.</p>
                )}
                {hasilPencarian.map((row) => (
                  <button
                    key={row.id}
                    onClick={() => pilihBidang(row)}
                    className="w-full text-left px-3 py-1.5 text-xs hover:bg-blue-50 border-b border-slate-50 last:border-0"
                  >
                    <span className="font-medium text-slate-700">{row.nib || `#${row.id}`}</span>
                    <span className="text-slate-400"> &middot; {row.kelurahan}, {row.kecamatan}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 lg:justify-end text-sm">
            <p className="text-slate-600">
              Total Bidang: <span className="font-semibold text-slate-800">{formatNumber(ringkasan.total)}</span>
            </p>
            <p className="text-slate-600">
              Total Anomali: <span className="font-semibold text-red-600">{formatNumber(ringkasan.anomali)}</span>
            </p>
            <p className="text-slate-600">
              Total Sehat: <span className="font-semibold text-emerald-600">{formatNumber(ringkasan.sehat)}</span>
            </p>
          </div>
        </div>

        {!bolehTampilkanWms && (
          <div className="flex items-center gap-2 bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium rounded-lg px-3 py-2">
            <MapPin size={14} className="shrink-0" />
            Menampilkan pin ringkasan per project ({projectPins.length} project). Perbesar (zoom) ke satu area atau klik salah satu pin untuk memuat data bidang tanahnya (WMS).
          </div>
        )}

        {/* Aktif kalau halaman ini dibuka lewat link "Buka di Peta WebGIS" dari
            Impor Data, atau setelah pengguna klik salah satu pin ringkasan —
            peta otomatis fokus & difilter ke project itu saja (lihat
            datasetIdFilter), bisa dilepas lagi lewat tombol Reset (atau
            otomatis lepas sendiri saat zoom out, khusus untuk yang berasal
            dari klik pin). */}
        {datasetIdFilter && (
          <div className="flex items-center gap-2 bg-blue-50 border border-blue-200 text-blue-800 text-xs font-medium rounded-lg px-3 py-2">
            <MapPin size={14} className="shrink-0" />
            Menampilkan project: <span className="font-semibold">{datasetNamaFilter || `#${datasetIdFilter}`}</span>
            <button onClick={resetFilterProject} className="ml-auto flex items-center gap-1 text-blue-700 hover:underline">
              <X size={12} /> Tampilkan semua project
            </button>
          </div>
        )}

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 relative">
            {TOOLBAR_ITEMS.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                ref={key === 'basemap' ? basemapBtnRef : undefined}
                onClick={() => {
                  if (key === 'identifikasi') setIdentifikasiOn((s) => !s)
                  else if (key === 'legend') setShowLegend((s) => !s)
                  else if (key === 'basemap') setShowBasemapMenu((s) => !s)
                }}
                className={`flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-lg border transition-colors ${
                  (key === 'identifikasi' ? identifikasiOn : key === 'legend' ? showLegend : showBasemapMenu)
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'border-slate-300 text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Icon size={14} /> {label}
              </button>
            ))}

            {showBasemapMenu && (
              <div className="absolute top-full right-0 mt-2 w-48 bg-white rounded-lg shadow-lg border border-slate-200 py-1.5 z-30">
                {BASEMAPS.map((b) => (
                  <button
                    key={b.key}
                    onClick={() => { setBasemap(b.key); setShowBasemapMenu(false) }}
                    className={`w-full text-left text-sm px-3 py-1.5 ${basemap === b.key ? 'text-blue-700 font-medium bg-blue-50' : 'text-slate-600 hover:bg-slate-50'}`}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Filter cepat "Prioritas" — menggantikan tombol "Anomali" lama
              (yang cuma jalan pintas buka panel Layer) DAN 3 tombol terpisah
              sebelumnya (Prioritas Tinggi/Sedang/Overlap, fitur "Overlap"
              sudah dihapus sesuai permintaan). Sekarang jadi satu dropdown,
              gaya sama seperti dropdown Basemap di sebelahnya & panel
              "Legenda Prioritas" di peta (dot warna + label). Memfilter
              kolom tingkat_keparahan (lihat tingkatTerpilih/cqlTingkat). */}
          {/* <div className="relative">
            <button
              onClick={() => setShowPrioritasMenu((s) => !s)}
              className={`flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-lg border transition-colors ${
                tingkatTerpilih.length ? 'bg-red-600 text-white border-red-600' : 'border-slate-300 text-slate-600 hover:bg-slate-50'
              }`}
              title="Filter berdasarkan tingkat keparahan (prioritas)"
            >
              <AlertTriangle size={14} /> Prioritas
              {tingkatTerpilih.length > 0 && (
                <span className="bg-white/25 rounded-full px-1.5 leading-4 text-[10px]">{tingkatTerpilih.length}</span>
              )}
              <ChevronDown size={13} />
            </button>

            {showPrioritasMenu && (
              <div className="absolute top-full left-0 mt-2 w-48 bg-white rounded-lg shadow-lg border border-slate-200 py-1.5 z-30">
                {[
                  { kode: 'tinggi', label: 'Prioritas Tinggi', warna: '#E53935' },
                  { kode: 'sedang', label: 'Prioritas Sedang', warna: '#FB8C00' },
                  { kode: 'sehat', label: 'Sehat', warna: '#43A047' },
                ].map((p) => (
                  <label
                    key={p.kode}
                    className="flex items-center gap-2 text-sm px-3 py-1.5 cursor-pointer hover:bg-slate-50"
                  >
                    <input
                      type="checkbox"
                      checked={tingkatTerpilih.includes(p.kode)}
                      onChange={() => toggleTingkat(p.kode)}
                      className="rounded border-slate-300 text-red-600 focus:ring-red-500"
                    />
                    <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: p.warna }} />
                    <span className="text-slate-600">{p.label}</span>
                  </label>
                ))}
                {tingkatTerpilih.length > 0 && (
                  <button
                    onClick={() => setTingkatTerpilih([])}
                    className="w-full text-left text-[11px] font-medium text-red-600 hover:underline px-3 py-1.5 border-t border-slate-100 mt-1"
                  >
                    Reset prioritas
                  </button>
                )}
              </div>
            )}
          </div> */}
        </div>

        {/* Filter wilayah administratif berjenjang: Provinsi -> Kab/Kota -> Kecamatan -> Kelurahan/Desa.
            Untuk user kantah (wilayahDefault terisi), Provinsi & Kabupaten/Kota
            TIDAK PERLU dipilih manual lagi — sudah otomatis terkunci ke
            wilayah kerja kantah-nya sendiri (lihat efek penguncian di atas),
            cukup ditampilkan sebagai badge read-only. Hanya admin yang masih
            melihat kedua dropdown ini (cakupan nasional). */}
        {/* <div className="flex items-center gap-2 flex-wrap">
          <span className="flex items-center gap-1 text-xs font-medium text-slate-500 shrink-0">
            <MapPin size={13} /> Wilayah:
          </span>
          {wilayahDefault ? (
            <span className="flex items-center gap-1.5 text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200 rounded-lg px-2.5 py-1.5">
              {wilayahDefault.nama_kabupaten_kota}
              {wilayahDefault.nama_provinsi && (
                <span className="text-slate-400 font-normal">&middot; {wilayahDefault.nama_provinsi}</span>
              )}
            </span>
          ) : (
            <>
              <select
                value={provinsiId}
                onChange={(e) => setProvinsiId(e.target.value)}
                className="text-xs border border-slate-300 rounded-lg px-2 py-1.5 min-w-[140px]"
              >
                <option value="">Semua Provinsi</option>
                {provinsiList.map((p) => <option key={p.id} value={p.id}>{p.nama}</option>)}
              </select>
              <select
                value={kabupatenKotaId}
                onChange={(e) => setKabupatenKotaId(e.target.value)}
                disabled={!provinsiId}
                className="text-xs border border-slate-300 rounded-lg px-2 py-1.5 min-w-[140px] disabled:bg-slate-50 disabled:text-slate-400"
              >
                <option value="">Semua Kab/Kota</option>
                {kabupatenList.map((k) => <option key={k.id} value={k.id}>{k.nama}</option>)}
              </select>
            </>
          )}
            <select
              value={kecamatanId}
              onChange={(e) => setKecamatanId(e.target.value)}
              disabled={!kabupatenKotaId}
              className="text-xs border border-slate-300 rounded-lg px-2 py-1.5 min-w-[140px] disabled:bg-slate-50 disabled:text-slate-400"
            >
              <option value="">Semua Kecamatan</option>
{kecamatanList.map((k) => (
  <option 
    key={k.id} 
    value={k.id}
  >
    {k.nama}
  </option>
))}
            </select>
            <select
              value={desaId}
              onChange={(e) => setDesaId(e.target.value)}
              disabled={!kecamatanId}
              className="text-xs border border-slate-300 rounded-lg px-2 py-1.5 min-w-[160px] disabled:bg-slate-50 disabled:text-slate-400"
            >
              <option value="">Semua Kelurahan/Desa</option>
{desaList.map((d) => (
  <option 
    key={d.id} 
    value={d.id}
  >
    {d.nama}
  </option>
))}
            </select>
          {(wilayahDefault ? (kecamatanId || desaId) : (provinsiId || kabupatenKotaId || kecamatanId || desaId)) && (
            <button onClick={resetFilterWilayah} className="flex items-center gap-1 text-xs font-medium text-red-600 hover:underline">
              <X size={12} /> Reset wilayah
            </button>
          )}
        </div> */}

        {/* Pilih project langsung dari dropdown — alternatif selain klik pin
            ringkasan di peta atau deep link "Buka di Peta WebGIS" dari Impor
            Data. Daftarnya dari projectPins (sama dipakai untuk pin di peta,
            sudah ada center_lat/center_lng), jadi begitu dipilih peta
            langsung flyTo + WMS tersaring ke project itu saja (lihat
            pilihProjectDariDropdown / bukaProject). Ditaruh sebagai baris
            sendiri persis di bawah baris Wilayah, dengan gaya yang sama. */}
        <div className="flex items-center gap-2 flex-wrap">
          <span className="flex items-center gap-1 text-xs font-medium text-slate-500 shrink-0">
            <MapPin size={13} /> Project:
          </span>
          <select
            value={datasetIdFilter}
            onChange={(e) => pilihProjectDariDropdown(e.target.value)}
            className="text-xs border border-slate-300 rounded-lg px-2 py-1.5 min-w-[200px]"
          >
            <option value="">Semua Project</option>
            {projectPins.map((p) => (
              <option key={p.dataset_id} value={p.dataset_id}>{p.nama}</option>
            ))}
          </select>
          {datasetIdFilter && (
            <button onClick={resetFilterProject} className="flex items-center gap-1 text-xs font-medium text-red-600 hover:underline">
              <X size={12} /> Reset project
            </button>
          )}
        </div>

        {/* Chip jenis anomali yang sedang aktif — supaya kelihatan filter mana
            saja yang lagi menyaring data tanpa harus buka dropdown lagi. */}
        {jenisAnomaliTerpilih.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <AlertTriangle size={12} className="text-red-500 shrink-0" />
            {jenisAnomaliTerpilih.map((kode) => {
              const label = jenisAnomaliOptions.find((j) => j.kode === kode)?.label || kode
              return (
                <span key={kode} className="flex items-center gap-1 text-[11px] font-medium bg-red-50 text-red-700 border border-red-200 rounded-full pl-2.5 pr-1.5 py-0.5">
                  {label}
                  <button onClick={() => toggleJenisAnomali(kode)} className="hover:text-red-900">
                    <X size={10} />
                  </button>
                </span>
              )
            })}
          </div>
        )}
      </div>

      <div className="flex-1 flex flex-col lg:flex-row gap-4 p-4 sm:p-6 overflow-hidden">
        {/* Panel Layer — bisa dibuka/ditutup (lihat showLayerPanel). Berisi
            layer dasar (base map, seperti sebelumnya) DITAMBAH filter Jenis
            Anomali (dipindahkan ke sini dari dropdown toolbar terpisah)
            supaya semua kontrol tampilan peta ada di satu tempat. */}
        {showLayerPanel ? (
          <aside className="w-full lg:w-64 shrink-0 overflow-y-auto space-y-4">
            {layers && (
              <>
                {/* Card "Layer" — layer dasar (base map). Terpisah dari card
                    "Jenis Anomali" di bawah (sebelumnya digabung satu card),
                    masing-masing punya chevron sendiri untuk membuka/menutup
                    isinya (lihat layerCardOpen/anomaliCardOpen). */}
                <div className="card p-4">
                  <div className="flex items-center gap-2 mb-1">
                    <Layers size={15} className="text-slate-500" />
                    <h2 className="font-semibold text-slate-800 text-sm flex-1">Layer</h2>
                    <button
                      onClick={() => setLayerCardOpen((s) => !s)}
                      title={layerCardOpen ? 'Tutup card Layer' : 'Buka card Layer'}
                      className="text-slate-400 hover:text-slate-600"
                    >
                      {layerCardOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                    </button>
                  </div>
                  {layerCardOpen && (
                    <div className="mt-2">
                      <ul className="space-y-1">
                        {layers.layer_dasar.map((l) => (
                          <li key={l.key}>
                            <div className="flex items-center gap-2 text-sm text-slate-600 py-1">
                              <input
                                type="checkbox"
                                checked={!!activeLayers[l.key]}
                                onChange={() => setActiveLayers((s) => ({ ...s, [l.key]: !s[l.key] }))}
                                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                              />
                              <span className="flex-1">{l.label}</span>
                              <button onClick={() => setExpandedLayer((cur) => (cur === l.key ? null : l.key))} className="text-slate-400 hover:text-slate-600">
                                {expandedLayer === l.key ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              </button>
                            </div>
                            {expandedLayer === l.key && (
                              <div className="pl-6 pb-2">
                                <label className="text-[11px] text-slate-400 block mb-1">Opasitas</label>
                                <input type="range" min="0" max="100" defaultValue="80" className="w-full accent-blue-600" />
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                      <button className="w-full flex items-center justify-center gap-1.5 text-xs font-medium text-blue-600 border border-dashed border-blue-300 rounded-lg py-2 mt-3 hover:bg-blue-50">
                        <PlusCircle size={14} /> Tambah Layer
                      </button>
                    </div>
                  )}
                </div>

                {/* Card "Jenis Anomali" — terpisah dari card "Layer" di atas.
                    `jumlah_bidang` tiap jenis dihitung LANGSUNG oleh backend
                    dari data shp_features saat ini (lihat
                    PetaController::layers()), jadi otomatis naik/turun
                    mengikuti berapa pun jumlah project yang sudah diimpor —
                    tidak pernah perlu diisi manual. */}
                <div className="card p-4">
                  <div className="flex items-center gap-2 mb-1">
                    <AlertTriangle size={14} className="text-red-500" />
                    <h3 className="font-semibold text-slate-800 text-sm flex-1">Jenis Anomali</h3>
                    {jenisAnomaliTerpilih.length > 0 && (
                      <button onClick={() => setJenisAnomaliTerpilih([])} className="text-[11px] font-medium text-red-600 hover:underline">
                        Reset
                      </button>
                    )}
                    <button
                      onClick={() => setAnomaliCardOpen((s) => !s)}
                      title={anomaliCardOpen ? 'Tutup card Jenis Anomali' : 'Buka card Jenis Anomali'}
                      className="text-slate-400 hover:text-slate-600"
                    >
                      {anomaliCardOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                    </button>
                  </div>
                  {anomaliCardOpen && (
                    <>
                      <p className="text-[11px] text-slate-400 mb-2">
                        Jumlah bidang dihitung otomatis dari {formatNumber(jumlahProject)} project berjalan.
                      </p>
                      {jenisAnomaliOptions.length === 0 && (
                        <p className="text-xs text-slate-400">Memuat daftar jenis anomali&hellip;</p>
                      )}
                      <ul className="space-y-1">
                        {jenisAnomaliOptions.map((j) => (
                          <li key={j.kode}>
                            <label className="flex items-center gap-2 text-sm text-slate-600 py-1 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={jenisAnomaliTerpilih.includes(j.kode)}
                                onChange={() => toggleJenisAnomali(j.kode)}
                                className="rounded border-slate-300 text-red-600 focus:ring-red-500"
                              />
                              <span className="flex-1 text-xs">{j.label}</span>
                              <span className="text-[10px] font-medium text-slate-400 bg-slate-100 rounded-full px-1.5 leading-4">
                                {formatNumber(j.jumlah_bidang ?? 0)}
                              </span>
                            </label>
                          </li>
                        ))}
                      </ul>
                      <p className="pt-2 mt-1 border-t border-slate-100 text-[10px] text-slate-400 leading-snug">
                        Kosongkan semua centang untuk menampilkan seluruh data (tanpa filter anomali).
                      </p>
                    </>
                  )}
                </div>
              </>
            )}
          </aside>
        ) : (
          <button
            onClick={() => setShowLayerPanel(true)}
            title="Buka panel Layer"
            className="shrink-0 h-10 lg:h-auto lg:w-8 flex items-center justify-center gap-1.5 bg-white border border-slate-200 rounded-lg shadow-card text-slate-500 hover:text-blue-600 hover:border-blue-300"
          >
            <Layers size={16} />
            <ChevronRight size={14} className="hidden lg:block" />
          </button>
        )}

        {/* Map */}
        <div className="flex-1 relative min-h-[420px]">
          <MapView
            wmsConfig={bolehTampilkanWms ? wmsConfig : null}
            wmsConfigValidasi={bolehTampilkanWms ? wmsConfigValidasi : null}
            geoserverConfigForIdentify={bolehTampilkanWms ? geoserverConfig : null}
            geoserverConfigForIdentifyValidasi={bolehTampilkanWms ? geoserverConfigValidasi : null}
            projectPins={!bolehTampilkanWms ? projectPins : null}
            onPinClick={pilihProjectDariPin}
            onZoomChange={setCurrentZoom}
            highlight={highlight}
            bbox={bbox}
            focus={focus}
            fitToData={fitOnNextData}
            center={PUSAT_INDONESIA}
            zoom={ZOOM_INDONESIA}
            height="100%"
            identifikasiOn={identifikasiOn}
            onIdentify={(feature) => setHighlight(feature)}
            onFeatureClick={identifikasiOn ? setSelected : undefined}
            showCoordinates
            showMinimap
          />

          <div className="absolute top-2 left-2 flex flex-col gap-1 bg-white rounded-lg shadow-card border border-slate-200 p-1 z-[400]">
            <button title="Perbesar" className="w-8 h-8 flex items-center justify-center hover:bg-slate-50 rounded"><Plus size={16} /></button>
            <button title="Perkecil" className="w-8 h-8 flex items-center justify-center hover:bg-slate-50 rounded"><Minus size={16} /></button>
            <button title="Reset tampilan" className="w-8 h-8 flex items-center justify-center hover:bg-slate-50 rounded"><Home size={15} /></button>
          </div>

          {showLegend && layers && (
            <div className="absolute top-2 right-14 sm:right-16 z-[400] bg-white rounded-xl shadow-card border border-slate-200 p-3.5 w-52">
              <div className="flex items-center justify-between mb-2">
                <p className="text-xs font-semibold text-slate-700">Legenda Prioritas</p>
                <button onClick={() => setShowLegend(false)} className="text-slate-400 hover:text-slate-600"><X size={13} /></button>
              </div>
              <ul className="space-y-1.5">
                {layers.legend.map((l) => (
                  <li key={l.key} className="flex items-center gap-2 text-[11px] text-slate-600">
                    <span className="w-3 h-3 rounded-sm shrink-0" style={{ backgroundColor: l.warna }} />
                    {l.label}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Informasi segmen — memakai properti ASLI dari shp_features (bukan lagi data dummy) */}
        {selected && (
          <aside className="w-full lg:w-80 shrink-0 card p-4 overflow-y-auto">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-semibold text-slate-800 text-sm tracking-wide">INFORMASI SEGMEN</h2>
              <button onClick={() => { setSelected(null); setHighlight(null) }} className="text-slate-400 hover:text-slate-600 text-xs">Tutup</button>
            </div>
            {selected.status_anomali === 'anomali' && (
              <span className="inline-block mb-3 px-2 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-600">STATUS ANOMALI</span>
            )}
            <dl className="space-y-2 text-xs">
              {[
                ['Provinsi', namaProvinsi],
                ['Kabupaten/Kota', namaKabupaten],
                ['Kecamatan', selected.kecamatan || namaKecamatan],
                ['Kelurahan/Desa', selected.kelurahan],
                ['NIB', selected.nib],
                ['Tipe Hak', selected.tipe_hak || '-'],
                ['Luas Tertulis', formatArea(selected.luas_tertulis)],
                ['Luas Peta', formatArea(selected.luas_peta)],
                ['Selisih Luas', formatPercent(selected.selisih_persen)],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-2">
                  <dt className="text-slate-400">{k}</dt>
                  <dd className="text-slate-700 font-medium text-right">{v ?? '-'}</dd>
                </div>
              ))}
              <div className="flex justify-between gap-2 items-center">
                <dt className="text-slate-400">Tingkat Keparahan</dt>
                <dd><TingkatBadge tingkat={selected.tingkat_keparahan} /></dd>
              </div>
              <div className="flex justify-between gap-2 items-start">
                <dt className="text-slate-400 shrink-0">Jenis Anomali</dt>
                <dd className="text-right"><JenisAnomaliBadge labels={selected.jenis_anomali_label} /></dd>
              </div>
            </dl>
          </aside>
        )}
      </div>
    </main>
  )
}