import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import Shell from './layouts/Shell.jsx'
import App from './App.jsx'
import Login from './pages/Login.jsx'
import Clientes from './pages/Clientes.jsx'
import Cobranza from './pages/Cobranza.jsx'
import Ticket from './pages/Ticket.jsx'
import AdminAbonos from './pages/AdminAbonos.jsx'
import AdminVencidos from './pages/AdminVencidos.jsx'
import AdminClientes from './pages/AdminClientes.jsx'
import AdminProductos from './pages/AdminProductos.jsx'
import AdminCobranzaSucursal from './pages/AdminCobranzaSucursal.jsx'
import ClientLocation from './pages/ClientLocation.jsx'
import { clearSession, readSession } from './lib/session'
import { isAdminRole } from './lib/roles.mjs'
import './index.css'
import './admin.css'
import './collection-table.css'
function RequireAuth({ children }) {
  const location = useLocation()
  const [session, setSession] = useState(readSession)
  useEffect(() => {
    const update = () => setSession(readSession())
    const expired = () => { clearSession(); setSession(null) }
    window.addEventListener('session-expired', expired)
    window.addEventListener('storage', update)
    const timer = session ? setTimeout(expired, Math.min(session.expiresAt - Date.now(), 2147483647)) : null
    return () => { clearTimeout(timer); window.removeEventListener('session-expired', expired); window.removeEventListener('storage', update) }
  }, [session])
  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname, expired: true }} />
  return children
}
function RequireAdmin({ children }) {
  if (!isAdminRole(readSession()?.user?.role)) return <Navigate to="/" replace />
  return children
}
createRoot(document.getElementById('root')).render(
  <React.StrictMode><BrowserRouter><Routes>
    <Route path="/login" element={<Login />} />
    <Route path="/" element={<RequireAuth><Shell /></RequireAuth>}>
      <Route index element={<App />} />
      <Route path="clientes" element={<Clientes />} />
      <Route path="clientes/:clientId/ubicacion" element={<RequireAdmin><ClientLocation /></RequireAdmin>} />
      <Route path="cobranza/:clientId" element={<Cobranza />} />
      <Route path="abonos" element={<RequireAdmin><AdminAbonos /></RequireAdmin>} />
      <Route path="vencidos" element={<RequireAdmin><AdminVencidos /></RequireAdmin>} />
      <Route path="gestion-clientes" element={<RequireAdmin><AdminClientes /></RequireAdmin>} />
      <Route path="productos" element={<RequireAdmin><AdminProductos /></RequireAdmin>} />
      <Route path="cobranza-sucursal" element={<RequireAdmin><AdminCobranzaSucursal /></RequireAdmin>} />
      <Route path="ticket/:series/:number" element={<Ticket />} />
      <Route path="ticket/:paymentId" element={<Ticket />} />
      <Route path="*" element={<div className="panel"><h1>Página no encontrada</h1><p>Usa el menú para volver a tu cartera.</p><a href="/clientes" className="button">Ver clientes</a></div>} />
    </Route>
  </Routes></BrowserRouter></React.StrictMode>
)
