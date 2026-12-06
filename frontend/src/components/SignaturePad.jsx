import { useEffect, useRef } from 'react'

export default function SignaturePad({ onChange, value = '', title = 'Firma del titular' }) {
  const canvasRef = useRef(null)
  const drawing = useRef(false)
  const ratioRef = useRef(1)
  const renderedValue = useRef('')

  const croppedSignature = canvas => {
    const context = canvas.getContext('2d')
    const { width, height } = canvas
    const { data } = context.getImageData(0, 0, width, height)
    let left = width, top = height, right = -1, bottom = -1
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 4
        if (!data[offset + 3] || (data[offset] >= 242 && data[offset + 1] >= 242 && data[offset + 2] >= 242)) continue
        left = Math.min(left, x); top = Math.min(top, y)
        right = Math.max(right, x); bottom = Math.max(bottom, y)
      }
    }
    if (right < left || bottom < top) return ''

    // The visible frame is CSS, not ink. Keep every captured stroke, including
    // flourishes at the canvas edges, and add transparent space around it.
    const padding = Math.round(14 * ratioRef.current)
    const crop = document.createElement('canvas')
    crop.width = right - left + 1 + padding * 2
    crop.height = bottom - top + 1 + padding * 2
    const croppedContext = crop.getContext('2d')
    croppedContext.fillStyle = '#fff'
    croppedContext.fillRect(0, 0, crop.width, crop.height)
    croppedContext.drawImage(canvas, left, top, right - left + 1, bottom - top + 1, padding, padding, right - left + 1, bottom - top + 1)

    // Export ink only so the document remains visible below the signature.
    const pixels = croppedContext.getImageData(0, 0, crop.width, crop.height)
    for (let i = 0; i < pixels.data.length; i += 4) {
      const luminance = pixels.data[i] * 0.2126 + pixels.data[i + 1] * 0.7152 + pixels.data[i + 2] * 0.0722
      const alpha = Math.max(0, Math.min(255, Math.round((255 - luminance) / (255 - 43) * 255)))
      pixels.data[i] = 20
      pixels.data[i + 1] = 43
      pixels.data[i + 2] = 72
      pixels.data[i + 3] = alpha < 8 ? 0 : alpha
    }
    croppedContext.putImageData(pixels, 0, 0)
    return crop.toDataURL('image/png')
  }

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ratio = Math.max(1, window.devicePixelRatio || 1)
    ratioRef.current = ratio
    const rect = canvas.getBoundingClientRect()
    canvas.width = Math.round(rect.width * ratio)
    canvas.height = Math.round(rect.height * ratio)
    const context = canvas.getContext('2d')
    context.scale(ratio, ratio)
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width / ratio, canvas.height / ratio)
    context.strokeStyle = '#142b48'
    context.lineWidth = 2.5
    context.lineCap = 'round'
    context.lineJoin = 'round'
    renderedValue.current = ''
  }, [])

  useEffect(() => {
    if (value === renderedValue.current) return
    const canvas = canvasRef.current
    if (!canvas) return
    const context = canvas.getContext('2d')
    const ratio = ratioRef.current
    const width = canvas.width / ratio, height = canvas.height / ratio
    context.fillStyle = '#fff'
    context.fillRect(0, 0, width, height)
    if (!value) { renderedValue.current = ''; return }
    let active = true
    const image = new Image()
    image.onload = () => {
      if (!active || drawing.current) return
      const imageWidth = image.width / ratio, imageHeight = image.height / ratio
      const scale = Math.min(1, Math.max(1, width - 16) / imageWidth, Math.max(1, height - 16) / imageHeight)
      const drawWidth = imageWidth * scale, drawHeight = imageHeight * scale
      context.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight)
      renderedValue.current = value
    }
    image.src = value
    return () => { active = false }
  }, [value])

  const point = event => {
    const canvas = canvasRef.current
    const rect = canvas.getBoundingClientRect()
    return {
      x: (event.clientX - rect.left) * canvas.width / rect.width / ratioRef.current,
      y: (event.clientY - rect.top) * canvas.height / rect.height / ratioRef.current,
    }
  }
  const start = event => {
    if (event.button !== undefined && event.button !== 0) return
    const canvas = canvasRef.current
    canvas.setPointerCapture(event.pointerId)
    const context = canvas.getContext('2d')
    const { x, y } = point(event)
    context.beginPath(); context.moveTo(x, y)
    drawing.current = true
  }
  const move = event => {
    if (!drawing.current) return
    const context = canvasRef.current.getContext('2d')
    const { x, y } = point(event)
    context.lineTo(x, y); context.stroke()
  }
  const stop = () => {
    if (!drawing.current) return
    drawing.current = false
    const signature = croppedSignature(canvasRef.current)
    renderedValue.current = signature
    onChange(signature)
  }
  return <div className="signature-input"><div><strong>{title}</strong><p className="muted">Firme dentro del recuadro con su dedo, lápiz o mouse.</p></div><canvas ref={canvasRef} className="signature-pad" aria-label={`Área para dibujar: ${title.toLowerCase()}`} onPointerDown={start} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop} /><small>La firma se guardará asociada al expediente y al documento generado.</small></div>
}
