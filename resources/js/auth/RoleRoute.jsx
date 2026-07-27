import { Navigate } from 'react-router-dom'
import { useAuth } from './AuthContext.jsx'

/**
 * Pembatas akses per-menu berdasarkan `user.type` (admin | checker | validator).
 * Dipasang DI DALAM <ProtectedRoute> (jadi user pasti sudah login di sini).
 *
 * `role === 'admin'` selalu diloloskan otomatis (superuser untuk urusan menu),
 * sama seperti EnsureUserType di backend — supaya keduanya konsisten.
 *
 * Kalau user tidak berhak, redirect ke /admin (Beranda) alih-alih menampilkan
 * halaman kosong/error.
 */
export default function RoleRoute({ allow = [], children }) {
  const { user } = useAuth()

  const boleh = user?.role === 'admin' || allow.includes(user?.type)

  if (!boleh) {
    return <Navigate to="/admin" replace />
  }

  return children
}
