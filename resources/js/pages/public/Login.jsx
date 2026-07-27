import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Landmark, Eye, EyeOff, LogIn } from 'lucide-react'
import { useAuth } from '../../auth/AuthContext.jsx'

export default function Login() {
  const { login } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const from = location.state?.from || '/admin'

  const submit = async (e) => {
    e.preventDefault()
    setLoading(true)
    setError('')
    const res = await login(username, password)
    setLoading(false)
    if (res.success) navigate(from, { replace: true })
    else setError(res.message)
  }

  return (
    <div className="min-h-screen bg-navy-900 flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <Link to="/" className="flex items-center gap-3 justify-center mb-8">
          <div className="w-12 h-12 rounded-full bg-gradient-to-br from-amber-400 to-amber-600 flex items-center justify-center text-white">
            <Landmark size={24} />
          </div>
          <div className="text-left leading-tight">
            <p className="font-extrabold text-white text-sm">KEMENTERIAN ATR/BPN</p>
            <p className="text-[11px] text-blue-300">Melayani, Profesional, Terpercaya</p>
          </div>
        </Link>

        <div className="bg-white rounded-2xl p-7 shadow-2xl">
          <h1 className="text-lg font-bold text-slate-900">Masuk ke Dashboard Petugas</h1>
          <p className="text-xs text-slate-500 mt-1 mb-6">Khusus untuk petugas dan operator kantor pertanahan yang terdaftar.</p>

          <form onSubmit={submit} className="space-y-4">
            <div>
              <label className="text-xs font-medium text-slate-600 mb-1 block">Username</label>
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="mis. admin"
                required
                className="w-full text-sm border border-slate-300 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-slate-600 mb-1 block">Password</label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022"
                  required
                  className="w-full text-sm border border-slate-300 rounded-lg px-3 py-2.5 pr-10 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                />
                <button type="button" onClick={() => setShowPassword((s) => !s)} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400">
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            {error && <p className="text-xs text-red-600 font-medium">{error}</p>}

            <button
              type="submit"
              disabled={loading}
              className="w-full flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold py-2.5 rounded-lg disabled:opacity-60"
            >
              <LogIn size={16} /> {loading ? 'Memproses...' : 'Masuk'}
            </button>
          </form>

          <div className="mt-5 pt-4 border-t border-slate-100 text-[11px] text-slate-400 leading-relaxed">
            {/* <b>Akun demo:</b><br />
            <code className="bg-slate-100 px-1 rounded">admin</code> / <code className="bg-slate-100 px-1 rounded">admin123</code> — melihat semua project<br />
            <code className="bg-slate-100 px-1 rounded">hasna</code> / <code className="bg-slate-100 px-1 rounded">hasna123</code> — Kantah Padasuka<br />
            <code className="bg-slate-100 px-1 rounded">bumi</code> / <code className="bg-slate-100 px-1 rounded">bumi123</code> — Kantah Cimahi */}
          </div>
        </div>

        <p className="text-center text-slate-400 text-xs mt-5">
          <Link to="/" className="hover:text-white">&larr; Kembali ke Beranda</Link>
        </p>
      </div>
    </div>
  )
}
