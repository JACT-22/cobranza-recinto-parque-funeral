import { useEffect, useState } from 'react'
import { api, errorMessage } from '../api/client'
import { money } from '../lib/money'

export default function AdminProductos() {
  const [products, setProducts] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    setLoading(true); setError('')
    api.get('/api/v1/admin/products').then(({ data }) => { if (active) setProducts(data) })
      .catch(e => { if (active) setError(errorMessage(e, 'No se pudo cargar el catálogo.')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [attempt])
  return <>
    <div className="page-heading heading-row"><div><p className="eyebrow">Administración</p><h1>Catálogo de productos</h1><p>Productos y precios usados para crear contratos.</p></div><button className="button secondary" disabled={loading} onClick={() => setAttempt(x => x + 1)}>Actualizar</button></div>
    <section className="panel">{error ? <div className="error" role="alert">{error}</div> : loading ? <div className="empty-state" role="status">Cargando catálogo…</div> : <div className="table-scroll"><table><thead><tr><th>Clave</th><th>Producto</th><th className="amount">Precio</th></tr></thead><tbody>{products.map(product => <tr key={product.uuid}><td>{product.code}</td><td className="client-name">{product.name}</td><td className="amount">{money(product.price)}</td></tr>)}</tbody></table></div>}</section>
  </>
}
