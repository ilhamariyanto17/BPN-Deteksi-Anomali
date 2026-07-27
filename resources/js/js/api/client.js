import axios from 'axios'
import * as mock from '../data/mockData.js'

// NOTE: Mode dummy data aktif — instance axios di bawah ini TIDAK dipakai
// untuk sementara (apiGet/apiPost/apiPut langsung mengembalikan data mock).
// Biarkan tetap ada agar mudah mengaktifkan kembali koneksi backend nanti.
// UI dan API kini satu origin (disajikan oleh Laravel yang sama), jadi
// default-nya path relatif '/api'. VITE_API_URL tetap bisa dipakai untuk
// override (mis. saat `npm run dev` terpisah dari `php artisan serve`).
const API_BASE_URL = import.meta.env.VITE_API_URL || '/api'
const TOKEN_STORAGE_KEY = 'bpn_auth_token'
export { TOKEN_STORAGE_KEY }

const http = axios.create({
  baseURL: API_BASE_URL,
  timeout: 6000,
})

// Menempelkan token Bearer (Laravel Sanctum) ke SETIAP request keluar,
// dibaca ulang dari localStorage tiap request (bukan disalin sekali ke
// closure) supaya selalu sinkron begitu user login/logout/ganti akun tanpa
// perlu reload halaman.
http.interceptors.request.use((config) => {
  const token = localStorage.getItem(TOKEN_STORAGE_KEY)
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

/**
 * Autentikasi — token Bearer (Sanctum), BUKAN mock. Selalu memanggil
 * backend sungguhan karena tidak masuk akal mem-fake-kan login.
 */
export async function apiLogin(username, password) {
  const { data } = await http.post('/login', { username, password })
  return data // { token, user }
}

export async function apiLogout() {
  try {
    await http.post('/logout')
  } catch {
    // Token sudah tidak valid/kadaluwarsa di server — tetap anggap logout
    // berhasil di sisi client (token lokal akan dihapus oleh pemanggil).
  }
}

export async function apiMe() {
  const { data } = await http.get('/me')
  return data
}

// Peta endpoint -> fungsi mock yang sesuai, dipakai sebagai fallback
// otomatis jika backend Laravel belum berjalan (mis. saat demo frontend
// saja). Ini membuat dashboard tetap bisa ditampilkan end-to-end.
const MOCK_MAP = {
  '/beranda': mock.getBeranda,
  '/wilayah': mock.getWilayah,
  '/peta/bidang': mock.getPetaBidang,
  '/peta/layers': mock.getPetaLayers,
  '/anomali': mock.getAnomaliList,
  '/anomali/stats': mock.getAnomaliStats,
  '/monitoring': mock.getMonitoring,
  '/laporan/jenis': mock.getLaporanJenis,
  '/analitik/heatmap': mock.getAnalitikHeatmap,
  '/analitik/korelasi': mock.getAnalitikKorelasi,
  '/analitik/klaster': mock.getAnalitikKlaster,
  '/analitik/prediksi': mock.getAnalitikPrediksi,
  '/analitik/temporal': mock.getAnalitikTemporal,
  '/pengaturan/jenis-anomali': mock.getPengaturanJenisAnomali,
  '/pengaturan/threshold': mock.getThresholdList,
  '/pengaturan/pengguna': mock.getPenggunaList,
  '/pengaturan/hak-akses': mock.getHakAkses,
  '/pengaturan/basemap': mock.getBasemapList,
  '/pengaturan/integrasi': mock.getIntegrasiList,
  '/pemeriksaan': mock.getPemeriksaanQueue,
  '/publik/provinsi': mock.getProvinsiList,
  '/publik/kantor': mock.getKantorList,
  '/publik/ringkasan': mock.getRingkasanPublik,
}

function resolveMock(path, params) {
  if (MOCK_MAP[path]) return MOCK_MAP[path](params)
  if (path.startsWith('/pemeriksaan/')) return mock.getPemeriksaanDetail(path.split('/')[2])
  if (path.startsWith('/perbaikan/')) return mock.getPerbaikanDetail(path.split('/')[2])
  if (path.startsWith('/peta/bidang/')) return mock.getPetaBidangDetail(path.split('/')[3])
  if (path.startsWith('/anomali/')) return mock.getAnomaliDetail(path.split('/')[2])
  if (path.startsWith('/publik/kantor/')) return mock.getKantorDetail(path.split('/')[3])
  return null
}

// Endpoint yang WAJIB selalu memanggil backend Laravel sungguhan (bukan
// dummy), karena controllernya sudah dihitung dari data ASLI (shp_features)
// dan sudah ikut isolasi per kantah (lihat BerandaController & PetaController):
// user role "kantah" hanya melihat ringkasan/sebaran project miliknya
// sendiri, role "admin" melihat seluruhnya. Dashboard admin (Beranda)
// memakai kedua endpoint ini (statistik + preview peta sebaran).
const ENDPOINT_DATA_ASLI = ['/beranda', '/peta/bidang']

/**
 * MODE DUMMY DATA (untuk modul yang backend-nya belum terhubung ke data
 * asli/isolasi kantah, mis. Anomali/Pemeriksaan/Perbaikan/Monitoring/
 * Laporan/Analitik/Pengaturan — masih jalan di atas tabel demo lama).
 * -------------------------------------------------------------------
 * Endpoint di ENDPOINT_DATA_ASLI di atas SELALU memanggil backend
 * sungguhan. Endpoint lainnya tetap memakai data dummy dari
 * src/data/mockData.js sampai controller aslinya juga dihubungkan ke data
 * & isolasi kantah yang sesungguhnya.
 */
export async function apiGet(path, params = {}) {
  if (ENDPOINT_DATA_ASLI.includes(path)) {
    try {
      const { data } = await http.get(path, { params })
      return data
    } catch (err) {
      // Fallback ke mock HANYA saat memang belum login (dipakai halaman
      // publik/landing yang mengintip ringkasan tanpa token — endpoint
      // /beranda mewajibkan auth:sanctum). Selain itu (mis. error 500 di
      // backend saat SUDAH login) tetap dilempar apa adanya, supaya
      // dashboard admin tidak diam-diam menampilkan data dummy saat
      // backend sungguhan sedang bermasalah.
      const belumLogin = err?.response?.status === 401
      if (belumLogin) {
        const fallback = resolveMock(path, params)
        if (fallback) return fallback
      }
      throw err
    }
  }

  const fallback = resolveMock(path, params)
  if (fallback) return fallback
  throw new Error(`[DUMMY MODE] Tidak ada data mock untuk endpoint: ${path}`)
}

export async function apiPost(path, payload = {}) {
  // ==================== ORIGINAL API CALL (dinonaktifkan) ====================
  // try {
  //   const { data } = await http.post(path, payload)
  //   return data
  // } catch (err) {
  //   return { message: 'Tersimpan secara lokal (mode demo tanpa backend).', demo: true, payload }
  // }
  // ============================================================================

  // ==================== DUMMY DATA MODE (aktif) ====================
  return { message: 'Tersimpan secara lokal (mode dummy data).', demo: true, payload }
  // ====================================================================
}

export async function apiPut(path, payload = {}) {
  // ==================== ORIGINAL API CALL (dinonaktifkan) ====================
  // try {
  //   const { data } = await http.put(path, payload)
  //   return data
  // } catch (err) {
  //   return { message: 'Perubahan tersimpan secara lokal (mode demo tanpa backend).', demo: true, payload }
  // }
  // ============================================================================

  // ==================== DUMMY DATA MODE (aktif) ====================
  return { message: 'Perubahan tersimpan secara lokal (mode dummy data).', demo: true, payload }
  // ====================================================================
}

/**
 * FITUR IMPOR SHP — selalu memanggil backend Laravel yang sesungguhnya
 * (tidak memakai mode dummy di atas) karena melibatkan pemrosesan file
 * .shp/.dbf yang nyata di server serta penyimpanan file zip aslinya.
 */

/** Daftar semua kategori/kelompok data SHP beserta ringkasannya. */
export async function apiListDataset() {
  const { data } = await http.get('/impor/dataset')
  return data.data
}

/** Detail satu kategori: metadata, riwayat upload, dan geojson seluruh fiturnya. */
export async function apiShowDataset(kode, { limit } = {}) {
  // Dataset hasil import besar (ratusan ribu fitur) butuh waktu lebih dari
  // timeout default (6 detik) untuk diambil & diubah jadi GeoJSON, jadi
  // endpoint ini dikasih timeout sendiri yang jauh lebih longgar — sama
  // seperti upload, supaya tidak dianggap "gagal" padahal datanya di database
  // sudah lengkap dan cuma butuh waktu lebih lama untuk ditransfer.
  const { data } = await http.get(`/impor/dataset/${kode}`, {
    params: limit ? { limit } : {},
    timeout: 2 * 60 * 1000, // 2 menit
  })
  return data
}

/** Unggah file .zip (shp/dbf/shx/prj) untuk sebuah kategori (dibuat otomatis bila baru). */
export async function apiUploadShp({ file, kategori, nama, wilayah }, onUploadProgress) {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('kategori', kategori)
  if (nama) formData.append('nama', nama)
  if (wilayah) formData.append('wilayah', wilayah)

  const { data } = await http.post('/impor/dataset/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    onUploadProgress,
    // File bisa sampai ~1GB, jadi timeout default (6 detik) tidak cukup.
    // Diberi waktu s.d. 30 menit; 0 berarti tanpa batas jika ingin dihapus sama sekali.
    timeout: 30 * 60 * 1000,
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
  })
  return data
}

/**
 * PETA ADMIN (data asli) & REFERENSI WILAYAH NASIONAL — sama seperti fitur
 * Impor SHP di atas, endpoint-endpoint ini SELALU memanggil backend Laravel
 * sungguhan (bukan mode dummy), karena harus menampilkan data bidang tanah
 * ASLI hasil impor (tabel shp_features) beserta filter wilayah administratif
 * resmi (provinsi -> kabupaten/kota -> kecamatan -> kelurahan/desa).
 */

/**
 * GeoJSON bidang tanah asli (shp_features) se-Indonesia, bisa difilter berjenjang.
 * CATATAN ARSITEKTUR BARU: endpoint ini sekarang mengembalikan ATRIBUT SAJA
 * (field `data`, tanpa geometry) — dipakai untuk tabel/pencarian. Rendering
 * seluruh bidang di peta dilakukan lewat WMS GeoServer (lihat
 * src/api/geoserver.js), bukan lagi lewat fungsi ini.
 */
export async function apiGetPetaBidangNasional(params = {}) {
  const { data } = await http.get('/peta/bidang', { params, timeout: 30 * 1000 })
  return data
}

/** Bounding box (extent) hasil filter saat ini — dipakai untuk fitBounds awal tanpa mengunduh geometry. */
export async function apiGetPetaBidangExtent(params = {}) {
  const { data } = await http.get('/peta/bidang-extent', { params, timeout: 15 * 1000 })
  return data.bbox
}

/**
 * Fallback: satu fitur LENGKAP (geometry + atribut) berdasarkan `id` atau `nib`.
 * Jalur UTAMA untuk kebutuhan ini adalah WFS langsung ke GeoServer
 * (fetchWfsFeature di src/api/geoserver.js) — fungsi ini hanya dipakai kalau
 * GeoServer tidak tersedia.
 */
export async function apiGetPetaBidangSatuan({ id, nib } = {}) {
  const { data } = await http.get('/peta/bidang-satuan', { params: { id, nib } })
  return data
}

/** Daftar layer dasar & legenda untuk halaman Peta admin, TERMASUK konfigurasi koneksi GeoServer (WMS/WFS). */
export async function apiGetPetaLayers() {
  const { data } = await http.get('/peta/layers')
  return data
}

/**
 * Ringkasan per project (pin lokasi + jumlah bidang/anomali), sudah
 * ter-isolasi per kantah oleh backend — dipakai tampilan default peta
 * admin (sebelum di-zoom/pilih project) supaya tidak langsung memuat WMS
 * seluruh Indonesia.
 */
export async function apiGetPetaRingkasanProject() {
  const { data } = await http.get('/peta/ringkasan-project')
  return data.data
}

export async function apiGetProvinsiNasional() {
  const { data } = await http.get('/wilayah-nasional/provinsi')
  return data.data
}

export async function apiGetKabupatenKotaNasional(provinsiId) {
  const { data } = await http.get(`/wilayah-nasional/provinsi/${provinsiId}/kabupaten-kota`)
  return data.data
}

export async function apiGetKecamatanNasional(kabupatenKotaId) {
  const { data } = await http.get(`/wilayah-nasional/kabupaten-kota/${kabupatenKotaId}/kecamatan`)
  return data.data
}

export async function apiGetDesaNasional(kecamatanId) {
  const { data } = await http.get(`/wilayah-nasional/kecamatan/${kecamatanId}/desa`)
  return data.data
}

/** Hapus satu kategori beserta seluruh riwayat upload & fiturnya. */
export async function apiDeleteDataset(kode) {
  const { data } = await http.delete(`/impor/dataset/${kode}`)
  return data
}

/** Unduh ulang file zip SHP asli sebagai Blob (dipakai bersama downloadBlob di komponen). */
export async function apiDownloadUploadZip(uploadId) {
  const { data } = await http.get(`/impor/upload/${uploadId}/download`, { responseType: 'blob' })
  return data
}

export default http