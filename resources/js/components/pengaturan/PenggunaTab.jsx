import { useEffect, useState } from 'react'
import { UserPlus, Pencil, Ban, CheckCircle2 } from 'lucide-react'
import { apiGet } from '../../api/client.js'

const PERAN_COLOR = {
  Admin: 'bg-purple-100 text-purple-700',
  Supervisor: 'bg-blue-100 text-blue-700',
  Operator: 'bg-slate-100 text-slate-600',
}

export default function PenggunaTab() {
  const [users, setUsers] = useState([])

  useEffect(() => {
    apiGet('/pengaturan/pengguna').then(setUsers)
  }, [])

  const toggleStatus = (id) => {
    setUsers((us) => us.map((u) => (u.id === id ? { ...u, status: u.status === 'aktif' ? 'nonaktif' : 'aktif' } : u)))
  }

  return (
    <div className="card p-4">
      <div className="flex items-center justify-between mb-3">
        <div>
          <h2 className="font-semibold text-slate-800 text-sm">Daftar Pengguna</h2>
          <p className="text-xs text-slate-500 mt-0.5">Kelola akun petugas, operator, dan administrator sistem.</p>
        </div>
        <button className="flex items-center gap-1.5 text-xs font-medium bg-blue-600 text-white px-3 py-2 rounded-lg hover:bg-blue-700">
          <UserPlus size={14} /> Tambah Pengguna
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs whitespace-nowrap">
          <thead>
            <tr className="text-slate-400 text-left border-b border-slate-100">
              <th className="py-2 pr-2 font-medium">Nama</th>
              <th className="py-2 pr-2 font-medium">Email</th>
              <th className="py-2 pr-2 font-medium">Peran</th>
              <th className="py-2 pr-2 font-medium">Kantor</th>
              <th className="py-2 pr-2 font-medium">Status</th>
              <th className="py-2 font-medium">Aksi</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className="border-b border-slate-50 last:border-0">
                <td className="py-2.5 pr-2 font-medium text-slate-700">{u.nama}</td>
                <td className="py-2.5 pr-2 text-slate-500">{u.email}</td>
                <td className="py-2.5 pr-2">
                  <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${PERAN_COLOR[u.peran] || 'bg-slate-100 text-slate-600'}`}>{u.peran}</span>
                </td>
                <td className="py-2.5 pr-2 text-slate-500">{u.kantor}</td>
                <td className="py-2.5 pr-2">
                  <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${u.status === 'aktif' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                    {u.status === 'aktif' ? 'Aktif' : 'Nonaktif'}
                  </span>
                </td>
                <td className="py-2.5">
                  <div className="flex items-center gap-2">
                    <button title="Edit" className="text-slate-400 hover:text-blue-600"><Pencil size={14} /></button>
                    <button
                      title={u.status === 'aktif' ? 'Nonaktifkan' : 'Aktifkan'}
                      onClick={() => toggleStatus(u.id)}
                      className={u.status === 'aktif' ? 'text-slate-400 hover:text-red-600' : 'text-slate-400 hover:text-emerald-600'}
                    >
                      {u.status === 'aktif' ? <Ban size={14} /> : <CheckCircle2 size={14} />}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
