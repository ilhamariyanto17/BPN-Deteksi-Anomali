import {
  MapContainer, TileLayer, WMSTileLayer, GeoJSON, ScaleControl, Rectangle,
  Marker, Popup, useMap, useMapEvents,
} from 'react-leaflet'
import { useEffect, useMemo, useState, useRef } from 'react'
import L from 'leaflet'
import { formatArea } from '../utils/format.js'
import { fetchWmsFeatureInfo } from '../api/geoserver.js'

// Sama persis dengan skema warna default di backend (lihat
// App\Support\AnomaliSldBuilder::WARNA_ANOMALI / WARNA_SEHAT): tampilan
// pertama di peta cukup 2 warna, tidak dibedakan per tingkat keparahan lagi.
const WARNA_ANOMALI = '#EF4444'
const WARNA_SEHAT = '#22C55E'

function styleFeature(feature) {
  const isAnomali = feature.properties?.status_anomali === 'anomali'
  return {
    color: isAnomali ? WARNA_ANOMALI : WARNA_SEHAT,
    weight: isAnomali ? 2 : 1.4,
    fillColor: isAnomali ? WARNA_ANOMALI : WARNA_SEHAT,
    fillOpacity: isAnomali ? 0.28 : 0.12,
    dashArray: isAnomali ? '4 3' : null,
  }
}

/** Gaya outline untuk satu bidang yang sedang disorot (hasil klik baris/identify). */
function styleHighlight() {
  return {
    color: '#2563EB',
    weight: 3,
    fillColor: '#2563EB',
    fillOpacity: 0.15,
  }
}

function popupHtml(p = {}) {
  const wilayah = p.desa_kelurahan || p.kelurahan || null
  return `<div style="font-size:12px;line-height:1.5">
    <b>${p.nib || ''}</b><br/>
    ${p.pemilik ? `Pemilik: ${p.pemilik}<br/>` : ''}
    ${wilayah ? `${wilayah}, ${p.kecamatan || ''}<br/>` : ''}
    ${(p.luas_geometri || p.luas_peta) ? `Luas: ${formatArea(p.luas_geometri || p.luas_peta)}<br/>` : ''}
    ${p.status_anomali === 'anomali'
      ? `<span style="color:#DC2626;font-weight:600">${(p.jenis_anomali_label && p.jenis_anomali_label.length) ? p.jenis_anomali_label.join(', ') : (p.jenis_anomali ? p.jenis_anomali + ' - ' : 'Anomali - ')}${p.jenis_anomali_label ? '' : (p.tingkat_keparahan || '')}</span>`
      : '<span style="color:#16A34A;font-weight:600">Sehat</span>'}
  </div>`
}

/** Melacak posisi kursor & viewport peta utama, dilaporkan ke komponen induk. */
function MapTracker({ onMouseMove, onViewChange }) {
  const map = useMap()

  useMapEvents({
    mousemove: (e) => onMouseMove?.(e.latlng),
    moveend: () => onViewChange?.(map.getCenter(), map.getBounds(), map.getZoom()),
    zoomend: () => onViewChange?.(map.getCenter(), map.getBounds(), map.getZoom()),
  })

  return null
}

/**
 * Menggerakkan peta (flyTo) ke koordinat `focus` setiap kali berubah — dipakai
 * supaya klik baris di tabel/daftar bidang langsung mengarahkan peta ke lokasi
 * data tsb, bukan cuma menampilkan panel detail di samping.
 */
function FlyToFocus({ focus }) {
  const map = useMap()

  useEffect(() => {
    if (!focus || focus.lat == null || focus.lng == null) return
    map.flyTo([focus.lat, focus.lng], Math.max(map.getZoom(), focus.zoom ?? 17), { duration: 0.8 })
  }, [focus, map])

  return null
}

/**
 * Menyesuaikan viewport peta (fitBounds) ke seluruh data GeoJSON begitu data
 * baru selesai dimuat — supaya pengguna TIDAK perlu geser/zoom manual dulu
 * untuk menemukan lokasi data (mis. setelah impor SHP atau ganti filter
 * wilayah), peta langsung menampilkan cakupan datanya begitu tampil.
 * Dilewati kalau geojson kosong (biar tetap di tampilan default/nasional).
 */
function FitToData({ geojson, enabled, padding }) {
  const map = useMap()

  useEffect(() => {
    if (!enabled || !geojson?.features?.length) return
    try {
      const layer = L.geoJSON(geojson)
      const bounds = layer.getBounds()
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: padding ?? [24, 24], maxZoom: 17 })
      }
    } catch {
      // Data geometri kosong/tidak valid — biarkan viewport peta apa adanya.
    }
    // Sengaja hanya bergantung pada "identitas" data (jumlah fitur + fitur
    // pertama), bukan referensi objek geojson yang bisa berubah tiap render
    // tanpa datanya benar-benar berbeda.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geojson?.features?.length, geojson?.features?.[0]?.properties?.id, map, enabled])

  return null
}

/**
 * Versi fitBounds untuk arsitektur WMS/WFS: cakupan data dihitung di backend
 * lewat PostGIS ST_Extent (bukan dari geometry di browser), datang sebagai
 * `{ minx, miny, maxx, maxy }` dalam derajat WGS84. Dipakai halaman admin
 * (Peta & Impor Data) supaya peta langsung fit ke cakupan hasil filter/dataset
 * begitu bbox-nya siap, tanpa perlu mengunduh geometry satu-satu.
 */
function FitToBbox({ bbox, enabled, padding }) {
  const map = useMap()

  useEffect(() => {
    if (!enabled || !bbox) return
    const { minx, miny, maxx, maxy } = bbox
    if ([minx, miny, maxx, maxy].some((v) => v == null || Number.isNaN(v))) return
    try {
      const bounds = L.latLngBounds([miny, minx], [maxy, maxx])
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: padding ?? [24, 24], maxZoom: 17 })
      }
    } catch {
      // bbox tidak valid — biarkan viewport peta apa adanya.
    }
  }, [bbox?.minx, bbox?.miny, bbox?.maxx, bbox?.maxy, map, enabled])

  return null
}

// Jeda debounce (ms) sebelum mengecek ada/tidaknya bidang tanah di posisi
// kursor saat ini — mencegah satu request WMS GetFeatureInfo per piksel yang
// dilewati mouse (bisa ratusan request/detik kalau tanpa jeda ini).
const HOVER_DEBOUNCE_MS = 120

/**
 * Menangani klik & hover di peta untuk "Identifikasi" bidang tanah lewat WMS
 * GetFeatureInfo (menggantikan klik langsung pada layer GeoJSON di browser,
 * karena data bidang tanah sekarang dirender sebagai raster WMS, bukan lagi
 * vector GeoJSON yang di-render React-Leaflet).
 *
 * Kursor HANYA berubah jadi "pointer" (menandakan bisa diklik) saat memang
 * sedang berada tepat di atas sebuah bidang tanah yang nyata di WMS —
 * dicek lewat GetFeatureInfo yang di-debounce tiap kali mouse bergerak.
 * Di posisi kosong (tidak ada bidang, atau ada tapi tersaring filter aktif)
 * kursor tetap default, TIDAK berpura-pura bisa diklik.
 *
 * Saat fitur ditemukan (klik): `onIdentify` menerima GeoJSON Feature lengkap
 * (dipakai untuk menyorot/highlight bentuknya di peta), dan `onFeatureClick`
 * menerima atributnya saja (dipakai panel detail/tabel di sisi kanan).
 */
function IdentifyOnClick({
  geoserverConfig, cqlFilter,
  // Layer KEDUA (validator, tabel shp_features_validasi) — SEBELUMNYA
  // komponen ini hanya pernah menerima & mengecek SATU config (checker),
  // jadi begitu WMS layer validasi juga dirender di peta (lihat wmsConfigValidasi
  // di MapView), klik/hover pada bidang yang HANYA ada di shp_features_validasi
  // selalu dilaporkan "tidak ada bidang tanah di titik ini" — padahal
  // bidangnya memang tampil sebagai tile WMS, cuma tidak pernah dicek lewat
  // GetFeatureInfo. Sekarang: coba layer checker dulu, kalau kosong baru
  // coba layer validator, di titik/koordinat yang SAMA persis.
  geoserverConfigValidasi, cqlFilterValidasi,
  enabled, onIdentify, onFeatureClick,
}) {
  const map = useMap()
  const [loading, setLoading] = useState(false)
  const [hovering, setHovering] = useState(false)
  const hoverTimerRef = useRef(null)
  const hoverAbortRef = useRef(null)
  // Token naik tiap gerakan mouse baru — dipakai membuang hasil pengecekan
  // hover yang sudah usang (mis. kursor sudah pindah sebelum request lama
  // selesai) tanpa perlu bergantung ke AbortController saja (beberapa
  // lingkungan fetch/mock tidak selalu menghormati `signal`).
  const hoverTokenRef = useRef(0)

  const adaGeoserver = Boolean(geoserverConfig || geoserverConfigValidasi)

  const batalkanHoverPending = () => {
    if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null }
    if (hoverAbortRef.current) { hoverAbortRef.current.abort(); hoverAbortRef.current = null }
  }

  /** Coba layer checker dulu; kalau tidak ketemu (null), baru coba layer validator. */
  const cariFitur = async (latlng, opts = {}) => {
    if (geoserverConfig) {
      const fitur = await fetchWmsFeatureInfo(geoserverConfig, map, latlng, { cqlFilter, ...opts })
      if (fitur) return fitur
    }
    if (geoserverConfigValidasi) {
      return fetchWmsFeatureInfo(geoserverConfigValidasi, map, latlng, { cqlFilter: cqlFilterValidasi, ...opts })
    }
    return null
  }

  useMapEvents({
    click: async (e) => {
      if (!enabled || !adaGeoserver) return
      batalkanHoverPending()
      setLoading(true)
      // Popup "memuat..." langsung muncul di titik klik supaya ada respons
      // instan (WMS GetFeatureInfo perlu bulak-balik ke server, tidak instan).
      const popup = L.popup({ closeButton: true })
        .setLatLng(e.latlng)
        .setContent('<div style="font-size:12px;color:#64748B">Memuat info bidang&hellip;</div>')
        .openOn(map)
      try {
        const feature = await cariFitur(e.latlng)
        // Kalau popup sudah ditutup pengguna sebelum request selesai, tidak
        // perlu lanjut mengisi kontennya.
        if (!map.hasLayer(popup)) return
        if (feature) {
          popup.setContent(popupHtml(feature.properties ?? {}))
          onIdentify?.(feature)
          onFeatureClick?.(feature.properties ?? feature)
        } else {
          popup.setContent('<div style="font-size:12px;color:#64748B">Tidak ada bidang tanah di titik ini.</div>')
        }
      } catch {
        if (map.hasLayer(popup)) {
          popup.setContent('<div style="font-size:12px;color:#DC2626">Gagal memuat info (GeoServer tidak terjangkau).</div>')
        }
      } finally {
        setLoading(false)
      }
    },
    mousemove: (e) => {
      if (!enabled || !adaGeoserver || loading) return
      batalkanHoverPending()
      const token = ++hoverTokenRef.current
      hoverTimerRef.current = setTimeout(() => {
        const controller = new AbortController()
        hoverAbortRef.current = controller
        cariFitur(e.latlng, { signal: controller.signal })
          .then((feature) => {
            if (token !== hoverTokenRef.current) return // kursor sudah pindah, hasil ini basi
            setHovering(!!feature)
          })
          .catch(() => {
            if (token !== hoverTokenRef.current) return
            setHovering(false)
          })
      }, HOVER_DEBOUNCE_MS)
    },
    mouseout: () => {
      batalkanHoverPending()
      setHovering(false)
    },
  })

  useEffect(() => () => batalkanHoverPending(), [])

  useEffect(() => {
    const el = map.getContainer()
    el.style.cursor = !enabled || !adaGeoserver
      ? ''
      : loading ? 'progress' : (hovering ? 'pointer' : '')
    return () => { el.style.cursor = '' }
  }, [enabled, adaGeoserver, loading, hovering, map])

  // Mode identifikasi dimatikan / GeoServer tidak dikonfigurasi -> pastikan
  // status hover tidak "nyangkut" aktif dari sebelumnya.
  useEffect(() => {
    if (!enabled || !adaGeoserver) { batalkanHoverPending(); setHovering(false) }
  }, [enabled, adaGeoserver])

  return null
}

/** Melaporkan level zoom peta ke komponen induk setiap kali berubah — dipakai
 *  untuk memutuskan kapan WMS boleh mulai dirender (lihat `wmsMinZoom` di
 *  bawah), terlepas dari showCoordinates/showMinimap aktif atau tidak. */
function ZoomReporter({ onZoomChange }) {
  const map = useMap()

  useMapEvents({
    zoomend: () => onZoomChange?.(map.getZoom()),
  })

  useEffect(() => { onZoomChange?.(map.getZoom()) }, [map, onZoomChange])

  return null
}

/**
 * Pin ringkasan per PROJECT (dataset) untuk tampilan default peta admin
 * sebelum WMS dimuat — satu lingkaran bernomor per project (jumlah bidang),
 * mirip pola cluster "Jumlah Kantor BPN" di peta publik. Diklik -> memanggil
 * `onPinClick(pin)` supaya halaman induk bisa flyTo + otomatis mem-filter ke
 * project tsb (yang sekaligus membuat WMS-nya dimuat, lihat Peta.jsx).
 */
function warnaPin(jumlah) {
  if (jumlah > 50) return '#1D4ED8' // biru tua, mirip kategori "> 50 Kantor"
  if (jumlah > 20) return '#2563EB'
  if (jumlah > 10) return '#3B82F6'
  return '#0F172A'
}

function ukuranPin(jumlah) {
  if (jumlah > 50) return 34
  if (jumlah > 20) return 30
  if (jumlah > 10) return 26
  return 20
}

function ProjectPinMarkers({ pins, onPinClick }) {
  if (!pins?.length) return null

  return pins.map((p) => {
    if (p.lat == null || p.lng == null || Number.isNaN(p.lat) || Number.isNaN(p.lng)) return null
    const size = ukuranPin(p.jumlah_fitur)
    const icon = L.divIcon({
      className: '',
      html: `<div style="
        width:${size}px;height:${size}px;border-radius:9999px;
        background:${warnaPin(p.jumlah_fitur)};color:#fff;
        display:flex;align-items:center;justify-content:center;
        font-size:${size > 28 ? 12 : 11}px;font-weight:700;
        border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35);
        cursor:pointer;">${p.jumlah_fitur}</div>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
    })

    return (
      <Marker
        key={p.dataset_id}
        position={[p.lat, p.lng]}
        icon={icon}
        eventHandlers={{ click: () => onPinClick?.(p) }}
      >
        <Popup>
          <div style={{ fontSize: 12, lineHeight: 1.5 }}>
            <b>{p.nama}</b>{p.wilayah ? ` — ${p.wilayah}` : ''}<br />
            {p.jumlah_fitur} bidang tanah{p.jumlah_anomali ? `, ${p.jumlah_anomali} anomali` : ''}<br />
            <span style={{ color: '#2563EB' }}>Klik pin untuk perbesar &amp; buka project ini</span>
          </div>
        </Popup>
      </Marker>
    )
  })
}

function CoordinateReadout({ coords }) {
  if (!coords) return null
  return (
    <div className="absolute top-2 right-2 z-[400] bg-white/90 border border-slate-200 rounded-md px-2 py-1 text-[10px] font-mono text-slate-500 pointer-events-none">
      {coords.lat.toFixed(5)}, {coords.lng.toFixed(5)}
    </div>
  )
}

function OverviewMinimap({ center, bounds, zoom }) {
  if (!center) return null
  const miniZoom = Math.max(zoom - 6, 4)

  return (
    <div className="absolute bottom-3 right-3 z-[400] w-32 h-24 sm:w-36 sm:h-28 rounded-lg overflow-hidden border-2 border-white shadow-card">
      <MapContainer
        center={center}
        zoom={miniZoom}
        style={{ height: '100%', width: '100%' }}
        zoomControl={false}
        dragging={false}
        scrollWheelZoom={false}
        doubleClickZoom={false}
        touchZoom={false}
        attributionControl={false}
      >
        <TileLayer url="https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png" />
        {bounds && <Rectangle bounds={bounds} pathOptions={{ color: '#DC2626', weight: 2, fillOpacity: 0.08 }} />}
      </MapContainer>
    </div>
  )
}

export default function MapView({
  // ---- Mode lama: seluruh data dikirim sebagai satu GeoJSON FeatureCollection
  // (dipakai halaman publik, pages/Peta.jsx) ----
  geojson,

  // ---- Mode baru: bidang tanah dirender GeoServer, browser hanya menampilkan
  // tile WMS + (opsional) satu fitur yang disorot lewat WFS/GetFeatureInfo
  // (dipakai halaman admin: pages/admin/Peta.jsx & pages/admin/ImporData.jsx) ----
  wmsConfig, // { url, layers, format, transparent, version, cql_filter? } — lihat api/geoserver.js#buildWmsLayerProps
  // Layer WMS KEDUA (data validator, tabel shp_features_validasi) — bentuk
  // props-nya SAMA PERSIS dengan wmsConfig di atas, dirender sebagai
  // <WMSTileLayer> terpisah (bukan digabung ke wmsConfig) supaya checker &
  // validator tetap dua layer independen di peta.
  wmsConfigValidasi,
  geoserverConfigForIdentify, // { base_url, workspace, layer_qualified } — dipakai utk WMS GetFeatureInfo saat peta diklik (layer checker)
  // Config identify untuk layer KEDUA (validator) — bentuknya SAMA PERSIS
  // dengan geoserverConfigForIdentify di atas. SEBELUMNYA tidak ada prop ini
  // sama sekali, jadi identifikasi klik/hover TIDAK PERNAH mengecek layer
  // validasi walau tile WMS-nya (wmsConfigValidasi) sudah tampil di peta —
  // klik pada bidang yang hanya ada di shp_features_validasi selalu
  // dilaporkan "tidak ada bidang tanah di titik ini" (lihat IdentifyOnClick).
  geoserverConfigForIdentifyValidasi,
  highlight, // GeoJSON Feature (geometry) satu bidang yang sedang disorot
  bbox, // { minx, miny, maxx, maxy } — cakupan data saat ini (dari PostGIS ST_Extent), dipakai fitBounds
  identifikasiOn = true, // aktif/nonaktifkan klik-untuk-identifikasi di peta
  onIdentify, // (featureGeoJSON) => void — dipanggil saat identifikasi di peta menemukan fitur

  // ---- Pin ringkasan per project (tampilan default sebelum WMS dimuat) ----
  projectPins, // [{ dataset_id, kode, nama, wilayah, lat, lng, jumlah_fitur, jumlah_anomali }]
  onPinClick, // (pin) => void — dipanggil saat sebuah pin project diklik
  onZoomChange, // (zoom:number) => void — dilaporkan tiap kali zoom peta berubah

  // ---- Dipakai kedua mode ----
  center = [-7.7326, 110.365],
  zoom = 13,
  height = '100%',
  onFeatureClick, // mode lama: (properties) => void saat klik langsung fitur GeoJSON; mode baru: dipanggil juga hasil identify
  showScale = true,
  showCoordinates = false,
  showMinimap = false,
  fitToData = true, // otomatis fitBounds ke data (geojson/bbox) begitu dimuat, biar tak perlu geser/zoom manual
  focus, // { lat, lng, zoom? } — set ini (mis. dari klik baris tabel) supaya peta terbang ke lokasi tsb
}) {
  const geoJsonKey = useMemo(() => JSON.stringify(geojson?.features?.length || 0) + zoom, [geojson, zoom])
  const highlightKey = useMemo(
    () => (highlight ? JSON.stringify(highlight.properties?.id ?? highlight.id ?? highlight.geometry) : 'none'),
    [highlight]
  )
  // PENTING (anti-flicker): di-memo berdasar NILAI cql_filter, bukan dibuat
  // ulang tiap render — kalau tidak, MapView re-render (mis. tiap mousemove
  // saat showCoordinates aktif) akan selalu membuat objek params BARU, yang
  // membuat react-leaflet mengira parameter WMS berubah dan memanggil
  // layer.setParams() berulang-ulang -> tile WMS dimuat ulang terus (kelap-kelip),
  // padahal isinya sama persis dengan sebelumnya.
  //
  // *** BUG (filter tidak pernah "lepas" lagi setelah pernah aktif) ***
  // Leaflet (`L.TileLayer.WMS.setParams`) MENGGABUNG (`L.extend`) params baru
  // ke params lama, TIDAK menggantinya. Jadi begitu `cql_filter` pernah
  // terisi lalu kita kirim `undefined`/`{}` (mis. saat kategori anomali
  // dibalikin ke "Semua Kategori"), key `cql_filter` LAMA tetap nyangkut di
  // layer WMS-nya — peta terlihat masih tersaring padahal filter di UI
  // sudah "Semua". Solusi: SELALU kirim `cql_filter` eksplisit, pakai kata
  // kunci CQL `INCLUDE` (artinya "cocok dengan semua fitur") saat memang
  // tidak ada filter apa pun, supaya key-nya benar-benar ter-overwrite.
  const wmsParams = useMemo(
    () => ({
      cql_filter: wmsConfig?.cql_filter || 'INCLUDE',
      // Warna per jenis anomali (lihat App\Support\AnomaliSldBuilder di
      // backend) — disisipkan ke params WMS supaya benar-benar sampai ke
      // GeoServer sebagai parameter `sld_body`. Kalau tidak ada (mis.
      // wmsConfig lama sebelum fitur ini), key ini SENGAJA TIDAK
      // disertakan sama sekali (bukan string kosong) — beda dengan
      // cql_filter di atas yang punya nilai netral valid ('INCLUDE'),
      // sld_body tidak punya nilai "kosong tapi valid" seperti itu.
      ...(wmsConfig?.sld_body ? { sld_body: wmsConfig.sld_body } : {}),
    }),
    [wmsConfig?.cql_filter, wmsConfig?.sld_body]
  )
  // Sama seperti wmsParams di atas (anti-flicker: di-memo dari NILAI
  // cql_filter, bukan objek baru tiap render) — tapi untuk layer validasi,
  // yang punya instance WMSTileLayer & params-nya sendiri.
  const wmsParamsValidasi = useMemo(
    () => ({
      cql_filter: wmsConfigValidasi?.cql_filter || 'INCLUDE',
      ...(wmsConfigValidasi?.sld_body ? { sld_body: wmsConfigValidasi.sld_body } : {}),
    }),
    [wmsConfigValidasi?.cql_filter, wmsConfigValidasi?.sld_body]
  )
  const [coords, setCoords] = useState(null)
  const [view, setView] = useState({ center: null, bounds: null, zoom })

  return (
    <div style={{ height }} className="relative rounded-xl overflow-hidden border border-slate-200">
      <MapContainer center={center} zoom={zoom} scrollWheelZoom style={{ height: '100%', width: '100%' }}>
        <TileLayer
          attribution='&copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics'
          url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
        />
        {showScale && <ScaleControl position="bottomleft" />}

        <ZoomReporter onZoomChange={onZoomChange} />

        {projectPins && <ProjectPinMarkers pins={projectPins} onPinClick={onPinClick} />}

        {/* Mode baru: raster WMS menampilkan seluruh bidang tanah (hasil filter/dataset).
            PENTING: `key` HANYA dari url+layers (identitas layer/koneksi GeoServer),
            BUKAN dari cql_filter. react-leaflet sudah bisa memperbarui `params`
            (termasuk cql_filter) pada instance WMSTileLayer yang sama lewat
            layer.setParams() — kalau cql_filter ikut masuk ke `key`, React akan
            unmount+remount SELURUH layer setiap filter berubah (mis. tiap kali
            checkbox anomali dicentang), yang artinya Leaflet melepas layer lama
            dari peta lalu memasang yang baru dari nol -> inilah yang terlihat
            sebagai peta "kelap-kelip"/flicker. Tanpa key dinamis ini, cuma
            tile-nya yang dimuat ulang dengan parameter baru, tanpa efek kedip. */}
        {wmsConfig && (
          <WMSTileLayer
            key={`${wmsConfig.url}|${wmsConfig.layers}`}
            url={wmsConfig.url}
            layers={wmsConfig.layers}
            format={wmsConfig.format || 'image/png'}
            transparent={wmsConfig.transparent ?? true}
            version={wmsConfig.version || '1.1.0'}
            params={wmsParams}
          />
        )}

        {/* Layer WMS KEDUA: data validator (shp_features_validasi) — sama
            polanya persis dengan layer checker di atas (key dari url+layers
            SAJA, bukan cql_filter, dengan alasan anti-flicker yang sama). */}
        {wmsConfigValidasi && (
          <WMSTileLayer
            key={`${wmsConfigValidasi.url}|${wmsConfigValidasi.layers}`}
            url={wmsConfigValidasi.url}
            layers={wmsConfigValidasi.layers}
            format={wmsConfigValidasi.format || 'image/png'}
            transparent={wmsConfigValidasi.transparent ?? true}
            version={wmsConfigValidasi.version || '1.1.0'}
            params={wmsParamsValidasi}
          />
        )}

        {/* Mode baru: outline satu bidang yang sedang disorot (dari klik baris tabel / identifikasi) */}
        {highlight && (
          <GeoJSON key={highlightKey} data={highlight} style={styleHighlight} />
        )}

        {geojson && <FitToData geojson={geojson} enabled={fitToData} />}
        {bbox && <FitToBbox bbox={bbox} enabled={fitToData} />}
        {focus && <FlyToFocus focus={focus} />}

        {(geoserverConfigForIdentify || geoserverConfigForIdentifyValidasi) && (
          <IdentifyOnClick
            geoserverConfig={geoserverConfigForIdentify}
            cqlFilter={wmsConfig?.cql_filter}
            geoserverConfigValidasi={geoserverConfigForIdentifyValidasi}
            cqlFilterValidasi={wmsConfigValidasi?.cql_filter}
            enabled={identifikasiOn}
            onIdentify={onIdentify}
            onFeatureClick={onFeatureClick}
          />
        )}

        {(showCoordinates || showMinimap) && (
          <MapTracker
            onMouseMove={showCoordinates ? setCoords : undefined}
            onViewChange={showMinimap ? (c, b, z) => setView({ center: c, bounds: b, zoom: z }) : undefined}
          />
        )}

        {/* Mode lama: seluruh data sebagai layer GeoJSON vector di browser */}
        {geojson && (
          <GeoJSON
            key={geoJsonKey}
            data={geojson}
            style={styleFeature}
            onEachFeature={(feature, layer) => {
              const p = feature.properties || {}
              const wilayah = p.desa_kelurahan || p.kelurahan || null
              layer.bindTooltip(
                `${p.nib || p.pemilik || 'Bidang tanah'}${wilayah ? ` &middot; ${wilayah}` : ''}`,
                { direction: 'top', opacity: 1, className: 'bpn-tooltip' }
              )
              layer.bindPopup(popupHtml(p))
              if (onFeatureClick) {
                layer.on('click', () => onFeatureClick(p))
              }
            }}
          />
        )}
      </MapContainer>

      {showCoordinates && <CoordinateReadout coords={coords} />}
      {showMinimap && <OverviewMinimap center={view.center} bounds={view.bounds} zoom={view.zoom} />}
    </div>
  )
}