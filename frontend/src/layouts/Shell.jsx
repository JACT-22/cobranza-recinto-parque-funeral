import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { readSession, clearSession } from '../lib/session'
import { isAdminRole } from '../lib/roles.mjs'
import logoSmall from '../assets/logos/logo-recinto.png'
export default function Shell() {
  const navigate = useNavigate()
  const user = readSession()?.user
  return <div className="app-shell">
    <header className="app-header"><div className="header-inner">
      <NavLink to="/" className="brand"><img src={logoSmall} alt="Recinto Parque Funeral" /><span>Recinto<span className="brand-caption">Cobranza</span></span></NavLink>
      <div className="account"><span>{user?.name || 'Usuario'}<small>{user?.role || ''}</small></span><button className="button secondary" onClick={() => { clearSession(); navigate('/login', {replace:true}) }}>Salir</button></div>
    </div><nav className="nav-inner" aria-label="Menú principal"><NavLink to="/" end>Inicio</NavLink><NavLink to="/clientes">Clientes</NavLink>{isAdminRole(user?.role)&&<><NavLink to="/gestion-clientes">Gestión de clientes</NavLink><NavLink to="/productos">Productos</NavLink><NavLink to="/cobranza-sucursal">Cobranza en sucursal</NavLink><NavLink to="/abonos">Abonos</NavLink><NavLink to="/vencidos">Vencidos</NavLink></>}</nav></header>
    <main className="page"><Outlet /></main>
    <footer className="app-footer">
      <div>Siempre abierto · Carretera Estatal Jiménez–Camargo km 77 S/N, Col. Tierra y Libertad, Jiménez, Chihuahua, C.P. 33984</div>
      <div><a href="https://recintoparquefuneral.com.mx" target="_blank" rel="noreferrer">recintoparquefuneral.com.mx</a> · <a href="tel:+526291017230">+52 629 101 7230</a> · <a href="mailto:contacto@recintoparquefuneral.com.mx">contacto@recintoparquefuneral.com.mx</a></div>
      <div><a href="https://instagram.com/recintoparquefuneral" target="_blank" rel="noreferrer">Instagram: @recintoparquefuneral</a> · Messenger: Recinto Parque Funeral</div>
    </footer>
  </div>
}
