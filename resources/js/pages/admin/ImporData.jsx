import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  UploadCloud, FileArchive, X, Loader2, CheckCircle2, Download,
  Database, AlertTriangle, ShieldCheck, FileJson, FileSpreadsheet, Info, History,
  Tag, Eye, EyeOff, Trash2, Search, AlertCircle, Map as MapIcon, LayoutDashboard,
} from 'lucide-react'
import { formatNumber, formatArea, formatPercent, formatDate } from '../../utils/format.js'
import { JenisAnomaliBadge, StatusAnomaliBadge } from '../../components/Badge.jsx'
import MapView from '../../components/MapView.jsx'
import {
  apiListDataset, apiShowDataset, apiUploadShp, apiDeleteDataset, apiDownloadUploadZip,
} from '../../api/client.js'
import { buildWmsLayerProps, fetchWfsFeature } from '../../api/geoserver.js'

function downloadBlob(filename, content, type) {
  const blob = content instanceof Blob ? content : new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

function slugify(text) {
  return (text || '')
    .toString()
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'data'
}



/** Menyarankan kode kategori berikutnya dari nama file, mis. cimahi_a, cimahi_b, cimahi_c ... */
function suggestGroupCode(fileName, datasets) {
  if (!fileName) return ''
  const base = slugify(fileName.replace(/\.[^/.]+$/, ''))
  const existing = new Set(datasets.map((d) => d.kode))
  if (!existing.has(base)) return base
  const letters = 'abcdefghijklmnopqrstuvwxyz'
  for (const l of letters) {
    const candidate = `${base}_${l}`
    if (!existing.has(candidate)) return candidate
  }
  return `${base}_${datasets.length + 1}`
}

export default function ImporData() {
  const [file, setFile] = useState(null)
  const [groupCode, setGroupCode] = useState('')
  const [groupCodeTouched, setGroupCodeTouched] = useState(false)
  const [dragOver, setDragOver] = useState(false)

  const [uploadState, setUploadState] = useState('idle') // idle | uploading | error
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadError, setUploadError] = useState('')

  const [hasil, setHasil] = useState(null) // { dataset, riwayat_upload, bbox, cql_filter, geoserver, uploadTerbaru? } — TANPA geometry
  const [barisAtribut, setBarisAtribut] = useState([]) // atribut BPN halaman aktif (tabel), diambil terpisah per halaman
  const [loadingBaris, setLoadingBaris] = useState(false)
  const [selected, setSelected] = useState(null)
  const [mapFocus, setMapFocus] = useState(null) // { lat, lng } — dikirim ke MapView saat baris tabel diklik
  const [mapHighlight, setMapHighlight] = useState(null) // GeoJSON Feature (geometry, dari WFS) bidang yang sedang disorot
  const [halaman, setHalaman] = useState(1)
  const [tampilkanRincianAnomali, setTampilkanRincianAnomali] = useState(false) // toggle mata di kartu "Anomali Terdeteksi"
  const [filterJenisAnomali, setFilterJenisAnomali] = useState('') // dropdown pencarian anomali di tabel "Daftar Bidang"
  const [filterStatusAnomali, setFilterStatusAnomali] = useState('') // dropdown status anomali ('' | 'sehat' | 'anomali') di tabel "Daftar Bidang"
  const BARIS_PER_HALAMAN = 20

  // Opsi dropdown jenis anomali — kode, labelnya, & nama kolom boolean scalar
  // (dipakai CQL_FILTER WMS di peta) harus sinkron dengan
  // ShpFeature::KOLOM_JENIS_ANOMALI & LABEL_JENIS_ANOMALI di backend.
  const JENIS_ANOMALI_OPTIONS = [
    { kode: 'overlap_gap', label: 'Overlap-gap', kolom: 'anomali_overlap_gap' },
    { kode: 'non_bidang', label: 'Non Bidang', kolom: 'anomali_non_bidang' },
    { kode: 'luar_adm', label: 'Di luar ADM', kolom: 'anomali_luar_adm' },
    { kode: 'bidang_tdk_tepat', label: 'Bidang tidak tepat', kolom: 'anomali_bidang_tdk_tepat' },
    { kode: 'luas_tdk_sesuai_su', label: 'Luas tidak sesuai SU', kolom: 'anomali_luas_tdk_sesuai_su' },
    { kode: 'bentuk_tdk_seragam', label: 'Bentuk bidang tidak seragam', kolom: 'anomali_bentuk_tdk_seragam' },
    { kode: 'luas_tdk_wajar', label: 'Luas bidang tidak wajar', kolom: 'anomali_luas_tdk_wajar' },
  ]

  const [datasets, setDatasets] = useState([])
  const [loadingDatasets, setLoadingDatasets] = useState(true)
  const [riwayatFilter, setRiwayatFilter] = useState('semua')
  const [riwayatSearch, setRiwayatSearch] = useState('')
  const [halamanKategori, setHalamanKategori] = useState(1) // pagination client-side utk tabel "Kategori Data Tersimpan"
  const KATEGORI_PER_HALAMAN = 10
  const fileInputRef = useRef(null)

  const fetchDatasets = async () => {
    setLoadingDatasets(true)
    try {
      const data = await apiListDataset()
      setDatasets(data || [])
    } catch {
      // Backend belum berjalan / gagal dihubungi — biarkan daftar kosong,
      // pesan kegagalan hanya relevan saat proses upload dilakukan.
    } finally {
      setLoadingDatasets(false)
    }
  }

  useEffect(() => { fetchDatasets() }, [])

  // Saran otomatis kode kategori dari nama file, selama pengguna belum
  // mengetik manual pada kolom kode kategori.
  useEffect(() => {
    if (groupCodeTouched || !file) return
    setGroupCode(suggestGroupCode(file.name, datasets))
  }, [file, datasets, groupCodeTouched])

  const pickFile = (f) => {
    if (!f) return
    setFile(f)
    setUploadState('idle')
    setUploadError('')
    setHasil(null)
  }

  const reset = () => {
    setFile(null)
    setUploadState('idle')
    setUploadProgress(0)
    setUploadError('')
    setHasil(null)
    setSelected(null)
    setMapFocus(null)
    setHalaman(1)
    setFilterJenisAnomali('')
    setFilterStatusAnomali('')
    setTampilkanRincianAnomali(false)
    setGroupCode('')
    setGroupCodeTouched(false)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  /** Mengunggah zip SHP ke backend: backend menyimpan zip asli, mengekstrak
   *  geometri+atribut, menjalankan deteksi anomali, lalu menyimpannya di
   *  bawah kategori (dataset) yang dipilih/dibuat. */
  const mulaiUnggah = async () => {
    if (!file) return
    const kode = (groupCode || slugify(file.name)).trim()
    if (!kode) {
      setUploadError('Kode kategori wajib diisi.')
      return
    }
    setUploadState('uploading')
    setUploadProgress(0)
    setUploadError('')

    try {
      const res = await apiUploadShp({ file, kategori: kode }, (evt) => {
        if (evt.total) setUploadProgress(Math.round((evt.loaded / evt.total) * 100))
      })
      // Halaman pertama saja (atribut, TANPA geometry) — cukup untuk tabel;
      // rendering seluruh bidang di peta pratinjau dilakukan GeoServer (WMS,
      // difilter cql_filter dataset ini), bukan lagi dari respons ini.
      const detail = await apiShowDataset(res.dataset.kode, { page: 1, limit: BARIS_PER_HALAMAN })
      setHasil({ ...detail, uploadTerbaru: res.upload })
      setBarisAtribut(detail.data ?? [])
      setGroupCode(res.dataset.kode)
      setUploadState('idle')
      setHalaman(1)
      setFilterJenisAnomali('')
      setFilterStatusAnomali('')
      fetchDatasets()
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (e) {
      const pesan = e?.response?.data?.message
        || e?.response?.data?.errors?.file?.[0]
        || 'Gagal mengunggah/memproses file. Pastikan backend Laravel & database berjalan.'
      setUploadError(pesan)
      setUploadState('error')
    }
  }

  /** Menampilkan kembali kategori yang sudah tersimpan ke peta (tanpa upload ulang). */
  const lihatDataset = async (d) => {
    try {
      const detail = await apiShowDataset(d.kode, { page: 1, limit: BARIS_PER_HALAMAN })
      setHasil(detail)
      setBarisAtribut(detail.data ?? [])
      setGroupCode(d.kode)
      setFile(null)
      setUploadState('idle')
      setUploadError('')
      setSelected(null)
      setMapFocus(null)
      setMapHighlight(null)
      setHalaman(1)
      setFilterJenisAnomali('')
      setFilterStatusAnomali('')
      setTampilkanRincianAnomali(false)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch {
      alert('Gagal memuat data kategori ini.')
    }
  }

  // Berpindah halaman tabel, atau mengganti dropdown pencarian anomali/prioritas
  // -> minta atribut halaman tsb dari backend (server-side pagination + filter).
  // Geometry tidak pernah diminta di sini; peta tetap dirender WMS dan tidak
  // terpengaruh perpindahan halaman/filter tabel ini.
  useEffect(() => {
    if (!hasil?.dataset?.kode) return
    setLoadingBaris(true)
    apiShowDataset(hasil.dataset.kode, {
      page: halaman,
      limit: BARIS_PER_HALAMAN,
      jenisAnomali: filterJenisAnomali || undefined,
      statusAnomali: filterStatusAnomali || undefined,
    })
      .then((detail) => {
        setBarisAtribut(detail.data ?? [])
        // total_fitur ikut menyesuaikan hasil filter yang aktif (dihitung backend).
        // SEBELUMNYA hanya total_fitur yang di-merge ke sini — geoserver &
        // geoserver_validasi (yang berisi sld_body, ikut berubah tiap kali
        // filter status_anomali berganti supaya bidang "Sehat" digambar
        // hijau — lihat AnomaliSldBuilder::build $tampilkanSehat) dibuang
        // begitu saja, jadi peta selalu memakai sld_body LAMA dari saat
        // dataset pertama kali dibuka (belum ada filter aktif). Sekarang
        // ikut di-merge supaya peta (WMS) selalu memakai style TERBARU
        // sesuai dropdown yang sedang aktif.
        setHasil((h) => (h ? {
          ...h,
          total_fitur: detail.total_fitur,
          geoserver: detail.geoserver ?? h.geoserver,
          geoserver_validasi: detail.geoserver_validasi ?? h.geoserver_validasi,
          // Echo kategori (lihat ImporShpController::show()) — dipakai
          // `filtersSudahSesuaiKategori` di bawah sebagai penanda sinkronisasi
          // antara sld_body (warna, dari response INI, baru sampai setelah
          // fetch selesai) dengan filterJenisAnomali (state lokal, berubah
          // INSTAN saat dropdown diganti).
          kategori_terpilih: 'kategori_terpilih' in detail ? detail.kategori_terpilih : h.kategori_terpilih,
        } : h))
      })
      .catch(() => setBarisAtribut([]))
      .finally(() => setLoadingBaris(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [halaman, hasil?.dataset?.kode, filterJenisAnomali, filterStatusAnomali])

  // Setiap kali dropdown filter berubah, kembali ke halaman 1.
  useEffect(() => { setHalaman(1) }, [filterJenisAnomali, filterStatusAnomali])

  // Bidang sehat tidak punya jenis anomali sama sekali — kalau status
  // diganti ke "Sehat", kosongkan dropdown jenis anomali (juga di-disable di
  // JSX) supaya tidak ada kombinasi filter yang kontradiktif & selalu kosong.
  useEffect(() => {
    if (filterStatusAnomali === 'sehat') setFilterJenisAnomali('')
  }, [filterStatusAnomali])

  /** Diklik dari baris tabel: tampilkan panel detail, gerakkan peta ke lokasi
   *  bidang tsb (flyTo), dan sorot (highlight) bentuknya lewat geometry yang
   *  diambil terpisah via WFS — sesuai arsitektur baru, geometry TIDAK lagi
   *  ikut termuat sekaligus bersama seluruh tabel. */
  const pilihBaris = async (p) => {
    setSelected(p)
    if (p.center_lat != null && p.center_lng != null) {
      setMapFocus({ lat: p.center_lat, lng: p.center_lng, zoom: 18 })
    }
    setMapHighlight(null)
    if (!hasil?.geoserver || p.id == null) return
    try {
      const feature = await fetchWfsFeature(hasil.geoserver, { id: p.id })
      if (feature) setMapHighlight(feature)
    } catch {
      // GeoServer/WFS tidak terjangkau — peta tetap flyTo ke lokasinya,
      // hanya outline highlight yang tidak tampil.
    }
  }

  const hapusDataset = async (d) => {
    if (!confirm(`Hapus kategori "${d.kode}" beserta seluruh riwayat upload & fiturnya?`)) return
    try {
      await apiDeleteDataset(d.kode)
      if (hasil?.dataset?.kode === d.kode) { setHasil(null); setBarisAtribut([]) }
      fetchDatasets()
    } catch {
      alert('Gagal menghapus kategori.')
    }
  }

  const unduhZip = async (uploadId, namaFile) => {
    try {
      const blob = await apiDownloadUploadZip(uploadId)
      downloadBlob(namaFile, blob, 'application/zip')
    } catch {
      alert('Gagal mengunduh file SHP asli.')
    }
  }

  /**
   * Unduh GeoJSON penuh dataset ini. Diambil LANGSUNG dari WFS GeoServer
   * (bukan lagi dari state React) — sesuai arsitektur baru, Laravel tidak
   * lagi menyerialisasi geometry untuk seluruh fitur sekaligus; GeoServer
   * yang melakukannya (lebih cepat & tidak membebani backend/browser).
   */
  const unduhGeojson = async () => {
    if (!hasil?.geoserver?.base_url) return
    try {
      const params = new URLSearchParams({
        service: 'WFS',
        version: '2.0.0',
        request: 'GetFeature',
        typeName: hasil.geoserver.layer_qualified,
        outputFormat: 'application/json',
        srsName: 'EPSG:4326',
        CQL_FILTER: hasil.cql_filter,
      })
      const url = `${hasil.geoserver.base_url}/${hasil.geoserver.workspace}/wfs?${params.toString()}`
      const res = await fetch(url)
      if (!res.ok) throw new Error('WFS gagal')
      const blob = await res.blob()
      downloadBlob(`${hasil.dataset.kode}.geojson`, blob, 'application/geo+json')
    } catch {
      alert('Gagal mengunduh GeoJSON dari GeoServer. Pastikan GeoServer berjalan & layer sudah dipublish (lihat docs/geoserver-setup.md).')
    }
  }

  /**
   * Unduh CSV atribut (NIB, kecamatan, dst — TANPA geometry) untuk SELURUH
   * fitur dataset ini. Karena tidak menyertakan geometry, satu request ini
   * tetap ringan walau datanya besar (limit=0 di sini hanya membatasi
   * atribut, bukan geometry seperti versi lama).
   */
  const unduhCsv = async () => {
    if (!hasil) return
    try {
      const detail = await apiShowDataset(hasil.dataset.kode, { limit: 0 })
      const header = 'NIB,Kecamatan,Kelurahan,Status,Jenis Anomali,Tingkat Keparahan,Luas Tertulis (m2),Luas Peta (m2),Selisih (%)\n'
      const rows = (detail.data ?? []).map((p) =>
        [
          p.nib, p.kecamatan, p.kelurahan, p.status_anomali,
          `"${(p.jenis_anomali_label || []).join('; ')}"`,
          p.tingkat_keparahan, p.luas_tertulis, p.luas_peta, p.selisih_persen,
        ].join(',')
      ).join('\n')
      downloadBlob(`${hasil.dataset.kode}.csv`, header + rows, 'text/csv')
    } catch {
      alert('Gagal mengambil data atribut untuk diunduh.')
    }
  }

  const groupOptions = useMemo(() => datasets.map((d) => d.kode).sort(), [datasets])

  const filteredDatasets = useMemo(() => {
    return datasets.filter((d) => {
      if (riwayatFilter !== 'semua' && d.kode !== riwayatFilter) return false
      if (riwayatSearch) {
        const q = riwayatSearch.toLowerCase()
        const cocok = [d.kode, d.nama, d.wilayah, d.kelurahan]
          .some((teks) => (teks || '').toLowerCase().includes(q))
        if (!cocok) return false
      }
      return true
    })
  }, [datasets, riwayatFilter, riwayatSearch])

  // Setiap kali filter/pencarian kategori berubah, kembali ke halaman 1 —
  // supaya tidak "nyangkut" di halaman kosong kalau hasil filter jadi lebih sedikit.
  useEffect(() => { setHalamanKategori(1) }, [riwayatFilter, riwayatSearch])

  const totalHalamanKategori = Math.max(1, Math.ceil(filteredDatasets.length / KATEGORI_PER_HALAMAN))
  const datasetsDitampilkan = useMemo(
    () => filteredDatasets.slice((halamanKategori - 1) * KATEGORI_PER_HALAMAN, halamanKategori * KATEGORI_PER_HALAMAN),
    [filteredDatasets, halamanKategori],
  )

  // Total & jumlah anomali untuk KARTU RINGKASAN ATAS (Total Bidang / Anomali
  // Terdeteksi / Bidang Sehat) SELALU dari SELURUH kategori ini, TIDAK
  // terpengaruh dropdown pencarian anomali/prioritas di tabel "Daftar Bidang"
  // di bawahnya — supaya angkanya tetap konsisten sebagai ringkasan kategori.
  const totalFiturDataset = hasil?.dataset?.total_fitur ?? hasil?.total_fitur ?? 0
  const totalAnomali = hasil?.dataset?.total_anomali ?? 0
  // Bidang sehat = total - anomali. Di-clamp ke 0 (tidak boleh minus) untuk
  // jaga-jaga bila kedua angka sumbernya berbeda basis (mis. delay refresh
  // setelah hapus/edit data).
  const bidangSehat = Math.max(0, totalFiturDataset - totalAnomali)

  // Rincian jumlah anomali PER JENIS (mis. Overlap-gap: 12, Non Bidang: 5, ...)
  // dihitung backend dari SELURUH kategori ini (lihat ImporShpController::show).
  const anomaliPerJenis = hasil?.anomali_per_jenis ?? []

  // Total untuk tabel "Daftar Bidang" — ikut menyesuaikan dropdown pencarian
  // anomali/prioritas yang aktif di tabel ini (lihat adaFilterAktif di bawah).
  const adaFilterAktif = Boolean(filterJenisAnomali || filterStatusAnomali)
  const totalFitur = adaFilterAktif ? (hasil?.total_fitur ?? 0) : totalFiturDataset

  // Layer WMS pratinjau peta: bidang DATASET INI, digabung dengan dropdown
  // pencarian anomali/prioritas yang aktif di tabel "Daftar Bidang" — jadi
  // kalau mis. dropdown diisi "Overlap-gap" atau "Prioritas Tinggi", peta
  // pratinjau ini pun HANYA menampilkan bidang yang cocok, bukan seluruh
  // dataset. Dirender GeoServer (WMS), bukan lagi dari array geojson di state
  // React.
  // PENTING (anti "warna loncat" — pola sama dengan yang diperbaiki di
  // Dashboard.jsx): `hasil.geoserver.sld_body` (warna kategori di peta) HANYA
  // diperbarui lewat effect async di atas (apiShowDataset), butuh round-trip
  // ke backend. Kalau bagian "jenis_anomali = true" di cqlFilterPeta langsung
  // dihitung dari `filterJenisAnomali` (state lokal, berubah INSTAN begitu
  // dropdown diganti) tanpa menunggu itu, peta akan sempat menyaring ke
  // kategori BARU sementara masih diwarnai pakai sld_body kategori LAMA —
  // bidang yang baru difilter itu tidak match rule SLD lama manapun, sehingga
  // GeoServer menggambarnya pakai fallback ElseFilter/ruleSehat (hijau) dulu,
  // sebelum sld_body baru datang & warnanya "loncat" ke warna yang benar.
  // `hasil.kategori_terpilih` (echo dari backend, lihat
  // ImporShpController::show()) dipakai sebagai penanda: bagian filter
  // kategori baru ikut diterapkan begitu penanda ini cocok dengan
  // filterJenisAnomali yang sedang aktif, supaya filter & warna selalu
  // berubah BERSAMAAN.
  const filterKategoriSudahSesuai = (hasil?.kategori_terpilih || '') === (filterJenisAnomali || '')

  const cqlFilterPeta = useMemo(() => {
    const bagian = [hasil?.cql_filter].filter(Boolean)
    if (filterJenisAnomali && filterKategoriSudahSesuai) {
      const kolom = JENIS_ANOMALI_OPTIONS.find((j) => j.kode === filterJenisAnomali)?.kolom
      if (kolom) bagian.push(`${kolom} = true`)
    }
    if (filterStatusAnomali === 'sehat') {
      bagian.push(`status_anomali <> 'anomali'`)
    } else if (filterStatusAnomali === 'anomali') {
      bagian.push(`status_anomali = 'anomali'`)
    }
    return bagian.length ? bagian.map((b) => `(${b})`).join(' AND ') : null
  }, [hasil?.cql_filter, filterJenisAnomali, filterKategoriSudahSesuai, filterStatusAnomali])

  const wmsConfigDataset = useMemo(
    () => (hasil?.geoserver ? buildWmsLayerProps(hasil.geoserver, { cqlFilter: cqlFilterPeta }) : null),
    [hasil?.geoserver, cqlFilterPeta]
  )

  const wmsConfigValidasi = useMemo(
    () => (
        hasil?.geoserver_validasi
            ? buildWmsLayerProps(
                hasil.geoserver_validasi,
                {
                    cqlFilter: cqlFilterPeta
                }
            )
            : null
    ),
    [hasil?.geoserver_validasi, cqlFilterPeta]
)

  // Pagination SERVER-SIDE: `barisAtribut` hanya berisi baris halaman aktif
  // (lihat useEffect di atas yang memuat ulang saat `halaman` berubah) — jadi
  // di sini tidak ada lagi pemotongan array di frontend seperti versi lama.
  const totalHalaman = Math.max(1, Math.ceil(totalFitur / BARIS_PER_HALAMAN))
  const baris = barisAtribut

  return (
    <main className="flex-1 p-4 sm:p-6 space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Impor Data Bidang (SHP)</h1>
        <p className="text-xs text-slate-500 mt-1">Unggah data shapefile bidang tanah untuk diproses, dideteksi anomalinya, dan disimpan menurut kategori (mis. cimahi_a, cimahi_b).</p>
      </div>

      {!hasil && (
        <div className="card p-5 space-y-4">
          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragOver(false)
              pickFile(e.dataTransfer.files?.[0])
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`rounded-xl border-2 border-dashed p-8 text-center cursor-pointer transition-colors ${
              dragOver ? 'border-blue-500 bg-blue-50' : 'border-slate-300 hover:bg-slate-50'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip"
              className="hidden"
              onChange={(e) => pickFile(e.target.files?.[0])}
            />
            {!file ? (
              <>
                <UploadCloud size={32} className="mx-auto text-slate-400 mb-3" />
                <p className="text-sm font-medium text-slate-700">Seret file ke sini, atau klik untuk memilih</p>
                <p className="text-xs text-slate-400 mt-1">Format: .zip (berisi .shp/.dbf/.shx/.prj) &middot; Maks. 1GB</p>
              </>
            ) : (
              <div className="flex items-center justify-center gap-3">
                <FileArchive size={28} className="text-blue-600 shrink-0" />
                <div className="text-left">
                  <p className="text-sm font-medium text-slate-700">{file.name}</p>
                  <p className="text-xs text-slate-400">{(file.size / 1024).toFixed(0)} KB</p>
                </div>
                <button onClick={(e) => { e.stopPropagation(); reset() }} className="text-slate-400 hover:text-red-500 ml-2">
                  <X size={16} />
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[200px]">
              <label className="text-xs font-medium text-slate-600 mb-1 flex items-center gap-1">
                <Tag size={12} /> Kode Kategori
              </label>
              <input
                type="text"
                list="daftar-kategori"
                value={groupCode}
                onChange={(e) => { setGroupCode(e.target.value); setGroupCodeTouched(true) }}
                placeholder="mis. cimahi_a"
                className="w-full text-sm border border-slate-300 rounded-lg px-3 py-2"
              />
              <datalist id="daftar-kategori">
                {groupOptions.map((g) => <option key={g} value={g} />)}
              </datalist>
            </div>
            <button
              onClick={mulaiUnggah}
              disabled={!file || uploadState === 'uploading'}
              className="flex items-center gap-2 bg-blue-600 text-white text-sm font-medium px-5 py-2.5 rounded-lg hover:bg-blue-700 disabled:opacity-50"
            >
              {uploadState === 'uploading' ? <Loader2 size={16} className="animate-spin" /> : <UploadCloud size={16} />}
              {uploadState === 'uploading' ? `Memproses... ${uploadProgress < 100 ? `${uploadProgress}%` : ''}` : 'Unggah & Proses'}
            </button>
          </div>
          <p className="text-[11px] text-slate-400 -mt-2">
            Gunakan kode yang sama untuk beberapa file agar semuanya terkumpul dalam satu kategori, mis. <code className="bg-slate-100 px-1 rounded">cimahi_a</code>, <code className="bg-slate-100 px-1 rounded">cimahi_b</code>. Ketik kode yang sudah ada untuk menambahkan data baru ke kategori tersebut.
          </p>

          {uploadState === 'error' && (
            <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-100 rounded-lg p-3">
              <AlertCircle size={14} className="shrink-0 mt-0.5" />
              {uploadError}
            </div>
          )}

          <div className="flex items-start gap-2 text-[11px] text-slate-400 bg-slate-50 rounded-lg p-3">
            <Info size={14} className="shrink-0 mt-0.5" />
            File diproses langsung oleh backend (parsing SHP &amp; deteksi anomali berbasis selisih luas tertulis vs. luas peta), lalu disimpan ke database sesuai kategori di atas. File zip asli ikut disimpan agar bisa diunduh ulang kapan saja.
          </div>
        </div>
      )}

      {hasil && (
        <div className="space-y-4">
          <div className="card p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
                <CheckCircle2 size={20} />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-800">
                  {hasil.uploadTerbaru ? `Impor selesai — ${hasil.uploadTerbaru.nama_file_asli}` : `Kategori ${hasil.dataset.kode}`}
                </p>
                <p className="text-xs text-slate-500">
                  {hasil.uploadTerbaru ? formatDate(hasil.uploadTerbaru.diunggah_pada) : formatDate(hasil.dataset.diperbarui_pada)}
                  {' '}&middot; Kategori: <span className="font-mono text-slate-600">{hasil.dataset.kode}</span>
                </p>
              </div>
            </div>
            <button onClick={reset} className="text-xs font-medium text-blue-600 hover:underline">Impor file lain</button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="card p-3 text-center">
              <Database size={16} className="mx-auto text-blue-600 mb-1" />
              <p className="text-[11px] text-slate-400">Total Bidang (Kategori Ini)</p>
              <p className="text-lg font-bold text-slate-800">{formatNumber(totalFiturDataset)}</p>
            </div>
            <div className="card p-3 text-center relative">
              {totalAnomali > 0 && (
                <button
                  onClick={() => setTampilkanRincianAnomali((v) => !v)}
                  title={tampilkanRincianAnomali ? 'Sembunyikan rincian per jenis' : 'Lihat rincian per jenis'}
                  className="absolute top-2 right-2 text-slate-300 hover:text-red-600"
                >
                  {tampilkanRincianAnomali ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              )}
              <AlertTriangle size={16} className="mx-auto text-red-600 mb-1" />
              <p className="text-[11px] text-slate-400">Anomali Terdeteksi</p>
              <p className="text-lg font-bold text-red-600">{formatNumber(totalAnomali)}</p>
            </div>
            <div className="card p-3 text-center">
              <ShieldCheck size={16} className="mx-auto text-emerald-600 mb-1" />
              <p className="text-[11px] text-slate-400">Bidang Sehat</p>
              <p className="text-lg font-bold text-emerald-600">{formatNumber(bidangSehat)}</p>
            </div>
          </div>

          {totalAnomali > 0 && tampilkanRincianAnomali && (
            <div className="card p-4">
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-semibold text-slate-800 text-sm">Rincian Anomali per Jenis</h2>
                <button
                  onClick={() => setTampilkanRincianAnomali(false)}
                  title="Sembunyikan rincian per jenis"
                  className="text-slate-400 hover:text-red-600"
                >
                  <EyeOff size={14} />
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {anomaliPerJenis.map((a) => (
                  <div key={a.kode} className={`rounded-lg border p-2.5 text-center ${a.jumlah > 0 ? 'border-red-100 bg-red-50/40' : 'border-slate-100'}`}>
                    <p className="text-[11px] text-slate-500 leading-snug" title={a.label}>{a.label}</p>
                    <p className={`text-base font-bold ${a.jumlah > 0 ? 'text-red-600' : 'text-slate-300'}`}>{formatNumber(a.jumlah)}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 card p-4">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h2 className="font-semibold text-slate-800 text-sm">Peta Kategori {hasil.dataset.kode}</h2>
                {/* Pindah ke halaman Peta (WebGIS) yang sesungguhnya — otomatis
                    di-zoom & difilter ke project ini saja (lewat dataset_id di
                    URL), tapi tombol "Tampilkan semua project" di sana bisa
                    melepas filternya kalau mau lihat data kantah lain juga. */}
                <Link
                  to={`/admin/peta?dataset_id=${hasil.dataset.id}&dataset_nama=${encodeURIComponent(hasil.dataset.nama)}`}
                  className="flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-800 hover:underline shrink-0"
                >
                  <MapIcon size={13} /> Buka di Peta WebGIS
                </Link>
              </div>
              <MapView
                wmsConfig={wmsConfigDataset}
                wmsConfigValidasi={wmsConfigValidasi}
                geoserverConfigForIdentify={hasil.geoserver}
                geoserverConfigForIdentifyValidasi={hasil.geoserver_validasi}
                bbox={hasil.bbox}
                highlight={mapHighlight}
                focus={mapFocus}
                height="380px"
                onIdentify={setMapHighlight}
                onFeatureClick={pilihBaris}
              />
            </div>

            <div className="card p-4">
              <h2 className="font-semibold text-slate-800 text-sm mb-3">Unduh Data</h2>
              <div className="space-y-2">
                <button onClick={unduhGeojson} className="w-full flex items-center gap-2 text-sm border border-slate-300 rounded-lg px-3 py-2.5 text-slate-700 hover:bg-slate-50">
                  <FileJson size={16} className="text-blue-600" /> Unduh GeoJSON
                </button>
                <button onClick={unduhCsv} className="w-full flex items-center gap-2 text-sm border border-slate-300 rounded-lg px-3 py-2.5 text-slate-700 hover:bg-slate-50">
                  <FileSpreadsheet size={16} className="text-emerald-600" /> Unduh CSV (Excel)
                </button>
              </div>

              <p className="text-[11px] font-medium text-slate-500 mt-4 mb-2">Riwayat file SHP asli</p>
              <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                {(hasil.riwayat_upload || []).map((u) => (
                  <button
                    key={u.id}
                    onClick={() => unduhZip(u.id, u.nama_file_asli)}
                    className="w-full flex items-center gap-2 text-xs border border-slate-200 rounded-lg px-2.5 py-2 text-slate-600 hover:bg-slate-50 text-left"
                  >
                    <FileArchive size={13} className="text-purple-600 shrink-0" />
                    <span className="flex-1 min-w-0">
                      <span className="block truncate">{u.nama_file_asli}</span>
                      {/* Siapa & kapan file ini diunggah — dari kolom diunggah_oleh/diunggah_pada
                          di shp_uploads (lihat ShpImportService::proses()). Kalau diunggah_oleh
                          kosong (mis. data lama sebelum kolom ini terisi, atau diunggah lewat
                          jalur tanpa user login), cukup tampilkan tanggalnya saja. */}
                      <span className="block text-[10px] text-slate-400 truncate">
                        {formatDate(u.diunggah_pada)}
                        {u.diunggah_oleh ? ` · ${u.diunggah_oleh}` : ''}
                      </span>
                    </span>
                    <Download size={12} className="shrink-0" />
                  </button>
                ))}
                {(!hasil.riwayat_upload || hasil.riwayat_upload.length === 0) && (
                  <p className="text-xs text-slate-400">Belum ada riwayat.</p>
                )}
              </div>

              {selected && (
                <div className="mt-4 pt-4 border-t border-slate-100 text-xs space-y-1.5">
                  <p className="font-semibold text-slate-700 mb-1">Detail Bidang Terpilih</p>
                  <div className="flex justify-between"><span className="text-slate-400">NIB</span><span className="text-slate-700">{selected.nib || '-'}</span></div>
                  <div className="flex justify-between items-center"><span className="text-slate-400">Status</span><StatusAnomaliBadge status={selected.status_anomali} tingkat={selected.tingkat_keparahan} /></div>
                  <div className="flex justify-between items-start gap-2"><span className="text-slate-400 shrink-0">Jenis Anomali</span><JenisAnomaliBadge labels={selected.jenis_anomali_label} /></div>
                  <div className="flex justify-between"><span className="text-slate-400">Luas Peta</span><span className="text-slate-700">{formatArea(selected.luas_peta)}</span></div>
                  <div className="flex justify-between"><span className="text-slate-400">Selisih</span><span className="text-slate-700">{formatPercent(selected.selisih_persen)}</span></div>
                </div>
              )}
            </div>
          </div>

          <div className="card p-4 overflow-x-auto">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h2 className="font-semibold text-slate-800 text-sm">
                Daftar Bidang ({formatNumber(totalFitur)} data)
              </h2>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={filterJenisAnomali}
                  onChange={(e) => setFilterJenisAnomali(e.target.value)}
                  disabled={filterStatusAnomali === 'sehat'}
                  title={filterStatusAnomali === 'sehat' ? 'Bidang sehat tidak punya jenis anomali' : 'Cari berdasarkan jenis anomali'}
                  className="text-xs border border-slate-300 rounded-lg px-2 py-1.5 text-slate-600 disabled:bg-slate-50 disabled:text-slate-300 disabled:cursor-not-allowed"
                >
                  <option value="">Semua Jenis Anomali</option>
                  {JENIS_ANOMALI_OPTIONS.map((j) => (
                    <option key={j.kode} value={j.kode}>{j.label}</option>
                  ))}
                </select>
                <select
                  value={filterStatusAnomali}
                  onChange={(e) => setFilterStatusAnomali(e.target.value)}
                  title="Cari berdasarkan status anomali"
                  className="text-xs border border-slate-300 rounded-lg px-2 py-1.5 text-slate-600"
                >
                  <option value="">Semua Status</option>
                  <option value="sehat">Sehat</option>
                  <option value="anomali">Anomali</option>
                </select>
                {totalHalaman > 1 && (
                  <>
                    <button
                      onClick={() => setHalaman((h) => Math.max(1, h - 1))}
                      disabled={halaman <= 1}
                      className="px-2 py-1 rounded border border-slate-300 disabled:opacity-40"
                    >
                      &laquo; Sebelumnya
                    </button>
                    <span className="text-slate-500">Halaman {halaman} / {totalHalaman}</span>
                    <button
                      onClick={() => setHalaman((h) => Math.min(totalHalaman, h + 1))}
                      disabled={halaman >= totalHalaman}
                      className="px-2 py-1 rounded border border-slate-300 disabled:opacity-40"
                    >
                      Berikutnya &raquo;
                    </button>
                  </>
                )}
              </div>
            </div>
            <table className="w-full text-xs whitespace-nowrap">
              <thead>
                <tr className="text-slate-400 text-left border-b border-slate-100">
                  <th className="py-1.5 pr-2 font-medium">NIB</th>
                  <th className="py-1.5 pr-2 font-medium">Kecamatan / Kelurahan</th>
                  <th className="py-1.5 pr-2 font-medium">Jenis Anomali</th>
                  <th className="py-1.5 pr-2 font-medium">Status</th>
                  <th className="py-1.5 pr-2 font-medium text-right">Luas Tertulis</th>
                  <th className="py-1.5 font-medium text-right">Luas Peta</th>
                </tr>
              </thead>
              <tbody>
                {loadingBaris && (
                  <tr><td colSpan={6} className="py-3 text-center text-slate-400"><Loader2 size={14} className="inline animate-spin mr-1" /> Memuat...</td></tr>
                )}
                {!loadingBaris && baris.map((p) => (
                  <tr
                    key={p.id}
                    className={`border-b border-slate-50 last:border-0 hover:bg-blue-50 cursor-pointer ${selected?.id === p.id ? 'bg-blue-50' : ''}`}
                    onClick={() => pilihBaris(p)}
                    title="Klik untuk melihat lokasi bidang ini di peta"
                  >
                    <td className="py-2 pr-2 font-medium text-slate-700">{p.nib || '-'}</td>
                    <td className="py-2 pr-2 text-slate-600">{[p.kelurahan, p.kecamatan].filter(Boolean).join(', ') || '-'}</td>
                    <td className="py-2 pr-2"><JenisAnomaliBadge labels={p.jenis_anomali_label} /></td>
                    <td className="py-2 pr-2"><StatusAnomaliBadge status={p.status_anomali} tingkat={p.tingkat_keparahan} /></td>
                    <td className="py-2 pr-2 text-right text-slate-500">{formatArea(p.luas_tertulis)}</td>
                    <td className="py-2 text-right text-slate-500">{formatArea(p.luas_peta)}</td>
                  </tr>
                ))}
                {baris.length === 0 && (
                  <tr><td colSpan={6} className="py-6 text-center text-slate-400">Tidak ada data pada halaman ini.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="card p-4 overflow-x-auto">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 className="font-semibold text-slate-800 text-sm flex items-center gap-2">
            <History size={15} /> Kategori Data Tersimpan ({formatNumber(datasets.length)} Project)
          </h2>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={riwayatSearch}
                onChange={(e) => setRiwayatSearch(e.target.value)}
                placeholder="Cari kode / nama kategori..."
                className="text-xs border border-slate-300 rounded-lg pl-7 pr-2 py-1.5 w-52"
              />
            </div>
            <select
              value={riwayatFilter}
              onChange={(e) => setRiwayatFilter(e.target.value)}
              className="text-xs border border-slate-300 rounded-lg px-2 py-1.5"
            >
              <option value="semua">Semua Kategori</option>
              {groupOptions.map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </div>
        </div>
        <table className="w-full text-xs whitespace-nowrap">
          <thead>
            <tr className="text-slate-400 text-left border-b border-slate-100">
              <th className="py-1.5 pr-2 font-medium">Kode Kategori</th>
              <th className="py-1.5 pr-2 font-medium">Nama / Wilayah</th>
              <th className="py-1.5 pr-2 font-medium">Diperbarui</th>
              <th className="py-1.5 pr-2 font-medium text-right">Total Bidang</th>
              <th className="py-1.5 pr-2 font-medium text-right">Anomali</th>
              <th className="py-1.5 font-medium">Aksi</th>
            </tr>
          </thead>
          <tbody>
            {loadingDatasets && (
              <tr><td colSpan={6} className="py-6 text-center text-slate-400">Memuat data...</td></tr>
            )}
            {!loadingDatasets && filteredDatasets.length === 0 && (
              <tr><td colSpan={6} className="py-6 text-center text-slate-400">Belum ada kategori data. Unggah file SHP pertama Anda di atas.</td></tr>
            )}
            {datasetsDitampilkan.map((d) => (
              <tr key={d.id} className="border-b border-slate-50 last:border-0">
                <td className="py-2 pr-2">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono font-medium bg-blue-50 text-blue-700">
                    <Tag size={11} /> {d.kode}
                  </span>
                </td>
                <td className="py-2 pr-2 font-medium text-slate-700">
                  {d.nama}
                  {(d.wilayah || d.kelurahan) && (
                    <span className="block text-xs font-normal text-slate-500">
                      {[d.kelurahan, d.wilayah].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </td>
                <td className="py-2 pr-2 text-slate-500">
                  {formatDate(d.diperbarui_pada)}
                  {/* Nama user yang terakhir mengunggah (diunggah_oleh dari upload
                      terbaru) — sebelumnya tidak pernah ditampilkan di halaman ini. */}
                  {d.upload_terbaru?.diunggah_oleh && (
                    <span className="block text-[10px] text-slate-400">oleh {d.upload_terbaru.diunggah_oleh}</span>
                  )}
                </td>
                <td className="py-2 pr-2 text-right text-slate-500">{formatNumber(d.total_fitur)}</td>
                <td className="py-2 pr-2 text-right text-red-600 font-medium">{formatNumber(d.total_anomali)}</td>
                <td className="py-2">
                  <div className="flex items-center gap-2.5">
                    <button onClick={() => lihatDataset(d)} title="Lihat di peta" className="text-slate-500 hover:text-blue-600">
                      <Eye size={14} />
                    </button>
                    <Link
                      to={`/admin?project=${encodeURIComponent(d.kode)}`}
                      title={`Buka di Beranda, otomatis terpilih project ${d.kode}`}
                      className="text-slate-500 hover:text-emerald-600"
                    >
                      <LayoutDashboard size={14} />
                    </Link>
                    <button
                      onClick={() => d.upload_terbaru && unduhZip(d.upload_terbaru.id, d.upload_terbaru.nama_file_asli)}
                      disabled={!d.upload_terbaru}
                      title={d.upload_terbaru ? 'Unduh file SHP terbaru' : 'Belum ada file'}
                      className="flex items-center gap-1 text-blue-600 font-medium hover:underline disabled:text-slate-300 disabled:no-underline disabled:cursor-not-allowed"
                    >
                      <Download size={13} /> Unduh
                    </button>
                    <button onClick={() => hapusDataset(d)} title="Hapus kategori" className="text-slate-400 hover:text-red-600">
                      <Trash2 size={14} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {/* Pagination client-side (10 kategori per halaman) — daftar kategori
            sudah lengkap diambil sekali lewat apiListDataset(), jadi cukup
            dipotong per halaman di sini tanpa perlu request ulang ke server. */}
        {totalHalamanKategori > 1 && (
          <div className="flex items-center justify-between gap-2 mt-3 pt-3 border-t border-slate-100 text-xs">
            <span className="text-slate-400">
              Menampilkan {(halamanKategori - 1) * KATEGORI_PER_HALAMAN + 1}
              –{Math.min(halamanKategori * KATEGORI_PER_HALAMAN, filteredDatasets.length)} dari {formatNumber(filteredDatasets.length)} kategori
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setHalamanKategori((h) => Math.max(1, h - 1))}
                disabled={halamanKategori <= 1}
                className="px-2 py-1 rounded border border-slate-300 disabled:opacity-40"
              >
                &laquo; Sebelumnya
              </button>
              <span className="text-slate-500">Halaman {halamanKategori} / {totalHalamanKategori}</span>
              <button
                onClick={() => setHalamanKategori((h) => Math.min(totalHalamanKategori, h + 1))}
                disabled={halamanKategori >= totalHalamanKategori}
                className="px-2 py-1 rounded border border-slate-300 disabled:opacity-40"
              >
                Berikutnya &raquo;
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  )
}