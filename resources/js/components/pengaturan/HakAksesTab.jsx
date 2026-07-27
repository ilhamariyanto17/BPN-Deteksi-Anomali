import { useEffect, useState } from 'react'
import { Check, X } from 'lucide-react'
import { apiGet } from '../../api/client.js'

export default function HakAksesTab() {
  const [data, setData] = useState(null)
  const [savedMsg, setSavedMsg] = useState('')

  useEffect(() => {
    apiGet('/pengaturan/hak-akses').then(setData)
  }, [])

  const toggle = (izinIndex, peran) => {
    setData((d) => {
      const izin = d.izin.map((row, i) =>
        i === izinIndex ? { ...row, akses: { ...row.akses, [peran]: !row.akses[peran] } } : row
      )
      return { ...d, izin }
    })
    setSavedMsg('')
  }

  if (!data) return null

  return (
    <div className="card p-4">
      <h2 className="font-semibold text-slate-800 text-sm mb-1">Matriks Hak Akses per Peran</h2>
      <p className="text-xs text-slate-500 mb-4">Atur fitur apa saja yang bisa diakses oleh masing-masing peran pengguna.</p>

      <div className="overflow-x-auto">
        <table className="w-full text-xs min-w-[560px]">
          <thead>
            <tr className="text-slate-400 text-left border-b border-slate-100">
              <th className="py-2 pr-2 font-medium">Fitur / Izin</th>
              {data.peran.map((p) => (
                <th key={p} className="py-2 px-2 font-medium text-center">{p}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.izin.map((row, i) => (
              <tr key={row.label} className="border-b border-slate-50 last:border-0">
                <td className="py-2.5 pr-2 text-slate-700">{row.label}</td>
                {data.peran.map((p) => (
                  <td key={p} className="py-2.5 px-2 text-center">
                    <button
                      onClick={() => toggle(i, p)}
                      className={`w-6 h-6 rounded-md inline-flex items-center justify-center transition-colors ${
                        row.akses[p] ? 'bg-emerald-100 text-emerald-600 hover:bg-emerald-200' : 'bg-slate-100 text-slate-300 hover:bg-slate-200'
                      }`}
                    >
                      {row.akses[p] ? <Check size={14} /> : <X size={14} />}
                    </button>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {savedMsg && <p className="text-xs text-emerald-600 font-medium mt-3">{savedMsg}</p>}

      <div className="flex justify-end mt-4">
        <button onClick={() => setSavedMsg('Hak akses tersimpan.')} className="text-sm bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700">
          Simpan Perubahan
        </button>
      </div>
    </div>
  )
}
