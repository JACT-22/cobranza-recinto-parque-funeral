import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

const satelliteKey = String(import.meta.env.VITE_ARCGIS_API_KEY || '').trim()
const satelliteAvailable = Boolean(satelliteKey)
const esriCredit = '<a href="https://www.esri.com/" target="_blank" rel="noreferrer">Powered by Esri</a> | Esri, Vantor, Earthstar Geographics, and the GIS User Community'
const labelsCredit = 'Esri, TomTom, Garmin, FAO, NOAA, USGS, &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>, and the GIS User Community'

export default function EditableClientMap({ center, location, onLocationChange, readOnly = false }) {
  const elementRef = useRef(null)
  const mapRef = useRef(null)
  const markerRef = useRef(null)
  const layersRef = useRef({})
  const onChangeRef = useRef(onLocationChange)
  const [view, setView] = useState('hybrid')
  const [mapError, setMapError] = useState('')
  onChangeRef.current = onLocationChange

  const placeMarker = latlng => {
    const map = mapRef.current
    if (!map) return
    if (!markerRef.current) {
      const icon = L.divIcon({ className: 'leaflet-client-pin-wrap', html: '<span class="leaflet-client-pin"><span></span></span>', iconSize: [32, 42], iconAnchor: [16, 40] })
      markerRef.current = L.marker(latlng, { icon, draggable: !readOnly }).addTo(map)
      markerRef.current.bindTooltip(readOnly ? 'Domicilio del cliente' : 'Arrastra el pin o toca el mapa para ajustarlo')
      if (!readOnly) markerRef.current.on('dragend', () => {
        const point = markerRef.current.getLatLng()
        onChangeRef.current?.({ latitude: point.lat, longitude: point.lng, accuracy_m: null, captured_at: new Date().toISOString(), source: 'manual' })
      })
    } else markerRef.current.setLatLng(latlng)
  }

  useEffect(() => {
    if (!satelliteAvailable || !elementRef.current || mapRef.current) return
    const map = L.map(elementRef.current, { zoomControl: true, scrollWheelZoom: false, minZoom: 1 }).setView(center, readOnly ? 18 : 16)
    mapRef.current = map
    const satellite = L.tileLayer(`https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=${encodeURIComponent(satelliteKey)}`, {
      maxZoom: 20, maxNativeZoom: 19,
      referrerPolicy: 'origin',
      attribution: esriCredit,
    })
    const labels = L.tileLayer(`https://static-map-tiles-api.arcgis.com/arcgis/rest/services/static-basemap-tiles-service/v1/arcgis/imagery/labels/static/tile/{z}/{y}/{x}?language=es&token=${encodeURIComponent(satelliteKey)}`, {
      // ArcGIS labels use the 512 px vector tiling scheme: its level is one
      // lower than Leaflet's 256 px zoom for the same geographic resolution.
      tileSize: 512, zoomOffset: -1, minZoom: 1, maxZoom: 20,
      referrerPolicy: 'origin',
      pane: 'overlayPane', attribution: labelsCredit,
    })
    satellite.on('tileerror', () => {
      if (!map.hasLayer(satellite)) return
      setMapError('No se pudo cargar parte de la imagen satelital. Revisa tu conexión y pulsa Híbrida o Satélite para reintentar.')
    })
    labels.on('tileerror', () => {
      if (!map.hasLayer(labels)) return
      map.removeLayer(labels)
      setView('satellite')
      setMapError('No se pudieron cargar los nombres de las calles. Se muestra Satélite sin etiquetas; puedes volver a intentar Híbrida.')
    })
    layersRef.current = { satellite, labels }
    satellite.addTo(map)
    labels.addTo(map)
    if (!readOnly) map.on('click', event => {
      placeMarker(event.latlng)
      onChangeRef.current?.({ latitude: event.latlng.lat, longitude: event.latlng.lng, accuracy_m: null, captured_at: new Date().toISOString(), source: 'manual' })
    })
    const resizeTimer = setTimeout(() => map.invalidateSize(), 0)
    return () => {
      clearTimeout(resizeTimer)
      map.remove()
      mapRef.current = null
      markerRef.current = null
      layersRef.current = {}
    }
  }, [readOnly])

  useEffect(() => {
    const map = mapRef.current
    const layers = layersRef.current
    const selected = view === 'hybrid' ? [layers.satellite, layers.labels] : [layers.satellite]
    if (!map || selected.some(layer => !layer)) return
    for (const layer of Object.values(layers)) if (layer && !selected.includes(layer) && map.hasLayer(layer)) map.removeLayer(layer)
    for (const layer of selected) if (!map.hasLayer(layer)) layer.addTo(map)
  }, [view, readOnly])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (location) map.setView([Number(location.latitude), Number(location.longitude)], Math.max(map.getZoom(), 17))
    else map.setView(center, readOnly ? 18 : 16)
  }, [center[0], center[1], location?.latitude, location?.longitude, readOnly])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (!location) {
      if (markerRef.current) map.removeLayer(markerRef.current)
      markerRef.current = null
      return
    }
    placeMarker(L.latLng(Number(location.latitude), Number(location.longitude)))
  }, [location?.latitude, location?.longitude, readOnly])

  const selectView = nextView => {
    if (!satelliteAvailable) return
    if (mapError) {
      layersRef.current.satellite?.redraw()
      if (nextView === 'hybrid') layersRef.current.labels?.redraw()
    }
    setMapError('')
    setView(nextView)
  }

  return <div className="editable-map-field">
    <div className="map-view-controls" role="group" aria-label="Vista del mapa">
      <button type="button" className="button secondary small" aria-pressed={view === 'hybrid'} disabled={!satelliteAvailable} onClick={() => selectView('hybrid')}>Híbrida</button>
      <button type="button" className="button secondary small" aria-pressed={view === 'satellite'} disabled={!satelliteAvailable} onClick={() => selectView('satellite')}>Satélite</button>
    </div>
    {!satelliteAvailable && <small className="map-help">El mapa no está disponible en este momento. Intenta de nuevo más tarde.</small>}
    {mapError && <small className="error-inline" role="status">{mapError}</small>}
    {satelliteAvailable && <div className="editable-map" ref={elementRef} role="application" aria-label={`Mapa ${readOnly ? 'de consulta' : 'interactivo'} en vista ${view === 'hybrid' ? 'híbrida' : 'satelital'}; ${readOnly ? 'domicilio del cliente con pin fijo' : 'toca el mapa o arrastra el pin para elegir la ubicación del cliente'}`} />}
  </div>
}
