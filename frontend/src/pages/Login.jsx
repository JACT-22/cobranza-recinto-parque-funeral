import { useRef, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { login } from '../api/auth'
import { readSession } from '../lib/session'
import logo from '../assets/logos/logo-recinto.png'
export default function Login() {
 const [username,setUsername]=useState(''),[password,setPassword]=useState(''),[loading,setLoading]=useState(false),[error,setError]=useState('')
 const busy=useRef(false), navigate=useNavigate(), location=useLocation()
 if(readSession()) return <Navigate to="/" replace />
 async function submit(e){e.preventDefault();if(busy.current)return;busy.current=true;setLoading(true);setError('')
  try {const {token,user}=await login(username.trim(),password);localStorage.setItem('token',token);localStorage.setItem('user',JSON.stringify(user)); const from=location.state?.from; navigate(from?.startsWith('/')&&!from.startsWith('//')&&from!='/login'?from:'/',{replace:true})}
  catch(e){setError(e.response?.status===401?'Usuario o contraseña incorrectos.':!e.response?'No se pudo conectar con el servidor. Revisa tu conexión.':'No se pudo iniciar sesión. Intenta de nuevo.')}
  finally{busy.current=false;setLoading(false)}
 }
 return <main className="login-page"><section className="login-card"><img src={logo} alt="Recinto Parque Funeral" className="login-logo"/><p className="eyebrow">Sistema de cobranza · Jiménez, Chihuahua</p><h1>Iniciar sesión</h1><p>Ingresa para consultar tu cartera.</p>
 {location.state?.expired&&<div className="notice" role="status">Inicia sesión para continuar.</div>}
 <form onSubmit={submit} className="form-grid"><label htmlFor="username">Usuario</label><input id="username" autoComplete="username" required autoFocus value={username} onChange={e=>setUsername(e.target.value)} disabled={loading}/>
 <label htmlFor="password">Contraseña</label><input id="password" type="password" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)} disabled={loading}/>
 {error&&<div className="error" role="alert">{error}</div>}<button className="button" disabled={loading}>{loading?'Ingresando…':'Entrar'}</button></form></section></main>
}
