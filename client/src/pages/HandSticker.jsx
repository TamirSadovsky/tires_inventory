import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { BackButton } from "../components/BackButton.jsx"
import { api, readWarehouse, saveWarehouse } from "../api.js"

const BACK = "/count/scan"

export function HandSticker() {
  const navigate = useNavigate()
  const videoRef = useRef(null)
  const finderRef = useRef(null)
  const streamRef = useRef(null)
  const zoomRef = useRef(null)
  const [warehouse, setWarehouse] = useState(() => readWarehouse())
  const [photo, setPhoto] = useState("")
  const [quantity, setQuantity] = useState("")
  const [cameraError, setCameraError] = useState("")
  const [error, setError] = useState("")
  const [missingPhoto, setMissingPhoto] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const video = videoRef.current
    let stopped = false
    openCamera(video)
      .then(async (stream) => {
        if (stopped) {
          stopStream(stream)
          return
        }
        streamRef.current = stream
        const zoom = readHandZoom(stream.getVideoTracks()[0])
        zoomRef.current = zoom
        await applyZoom(video, zoom, zoom.value)
      })
      .catch((err) => {
        if (!stopped) setCameraError(err?.message || "המצלמה לא נפתחה")
      })
    return () => {
      stopped = true
      stopStream(streamRef.current)
      streamRef.current = null
    }
  }, [])

  useEffect(() => {
    let active = true
    api
      .warehouses()
      .then((data) => {
        if (!active) return
        const list = data.warehouses || []
        const saved = readWarehouse()
        const current = saved && list.find((house) => house.id === saved.id)
        const preferred = current || list.find((house) => house.id === 1) || list[0] || null
        if (preferred) {
          saveWarehouse(preferred)
          setWarehouse(preferred)
        } else {
          setWarehouse(null)
        }
      })
      .catch((err) => {
        if (active) setError(err.message)
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const node = finderRef.current
    if (!node) return undefined
    let pinch = null
    function onStart(event) {
      if (event.touches.length !== 2 || !zoomRef.current) return
      pinch = {
        distance: touchDistance(event.touches),
        zoom: zoomRef.current.value,
      }
    }
    function onMove(event) {
      if (!pinch || event.touches.length !== 2) return
      event.preventDefault()
      const ratio = touchDistance(event.touches) / pinch.distance
      applyZoom(videoRef.current, zoomRef.current, pinch.zoom * ratio)
    }
    function onEnd() {
      pinch = null
    }
    node.addEventListener("touchstart", onStart, { passive: true })
    node.addEventListener("touchmove", onMove, { passive: false })
    node.addEventListener("touchend", onEnd)
    node.addEventListener("touchcancel", onEnd)
    return () => {
      node.removeEventListener("touchstart", onStart)
      node.removeEventListener("touchmove", onMove)
      node.removeEventListener("touchend", onEnd)
      node.removeEventListener("touchcancel", onEnd)
    }
  }, [])

  function takePhoto() {
    const frame = captureFrame(videoRef.current, zoomRef.current)
    if (!frame) {
      setCameraError("המצלמה עדיין לא מוכנה")
      return
    }
    setPhoto(frame)
    setMissingPhoto(false)
    setCameraError("")
  }

  async function onConfirm(event) {
    event.preventDefault()
    if (!photo) {
      setMissingPhoto(true)
      setError("")
      return
    }
    const qty = Number(quantity)
    if (!Number.isInteger(qty) || qty < 1) {
      setError("לא הוקלדה כמות במלאי")
      setMissingPhoto(false)
      return
    }
    if (!warehouse) {
      setError("צריך לבחור מחסן")
      setMissingPhoto(false)
      return
    }
    setBusy(true)
    setError("")
    try {
      await api.saveHandSticker({
        image: photo,
        warehouseId: warehouse.id,
        quantity: qty,
      })
      navigate(BACK)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="scan-page has-save hand-page">
      <div className="scan-head">
        <div className="scan-title-row">
          <BackButton onClick={() => navigate(BACK)} />
          <h1>צילום מדבקה</h1>
        </div>
        <button
          type="button"
          className="warehouse-field"
          onClick={() => navigate(`/count/warehouse?return=${encodeURIComponent("/count/hand")}`)}
        >
          <small>מחסן</small>
          <strong>{warehouse?.description || "בחירה"}</strong>
        </button>
      </div>
      <div className="panel">
        <div className="viewfinder" ref={finderRef} style={{ touchAction: "none" }}>
          <video ref={videoRef} className="scan-video" autoPlay muted playsInline />
          {photo ? <img className="shot" src={photo} alt="המדבקה שצולמה" /> : null}
          {cameraError && !photo ? <div className="viewfinder-idle">{cameraError}</div> : null}
          {photo ? (
            <button type="button" className="shutter-retake" onClick={() => setPhoto("")} disabled={busy}>
              <CameraIcon />
              צלם שוב
            </button>
          ) : (
            <button type="button" className="shutter" onClick={takePhoto} disabled={busy} aria-label="צלם">
              <span className="shutter-core">
                <CameraIcon />
              </span>
            </button>
          )}
        </div>
      </div>
      <form className="save-dock" onSubmit={onConfirm}>
        <div className="qty-block">
          <span>כמות במלאי</span>
          <div className="qty" dir="ltr">
            <button type="button" onClick={() => changeQuantity(quantity, -1, setQuantity)} aria-label="הפחת כמות">−</button>
            <input
              inputMode="numeric"
              enterKeyHint="done"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value.replace(/[^\d]/g, ""))}
              aria-label="כמות במלאי"
            />
            <button type="button" onClick={() => changeQuantity(quantity, 1, setQuantity)} aria-label="הוסף כמות">+</button>
          </div>
        </div>
        {missingPhoto ? (
          <div className="missing-photo" role="alert">
            <strong>אין תמונה</strong>
            <p>האם לחזור לסריקה?</p>
            <div className="row-actions">
              <button type="button" className="button primary" onClick={() => navigate(BACK)}>חזרה לסריקה</button>
              <button type="button" className="button ghost" onClick={() => setMissingPhoto(false)}>להישאר</button>
            </div>
          </div>
        ) : null}
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <button className="button primary confirm" type="submit" disabled={busy}>
          {busy ? <><span className="spinner spinner-inline" aria-hidden="true" /> שומר…</> : "אישור"}
        </button>
      </form>
      {busy ? (
        <div className="save-overlay" role="status">
          <span className="spinner" aria-hidden="true" />
          <strong>שומר את התמונה</strong>
        </div>
      ) : null}
    </section>
  )
}

function CameraIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M4 8h3l1.6-2.5h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="13.2" r="3.4" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  )
}

function changeQuantity(current, delta, setQuantity) {
  const next = Math.max(0, (Number(current) || 0) + delta)
  setQuantity(next ? String(next) : "")
}

function captureFrame(video, zoom) {
  const width = video?.videoWidth
  const height = video?.videoHeight
  if (!width || !height) return ""
  const zoomFactor = !zoom?.hardware && zoom?.value > 1.01 ? zoom.value : 1
  const cropWidth = width / zoomFactor
  const cropHeight = height / zoomFactor
  const scale = Math.min(1, 1600 / Math.max(cropWidth, cropHeight))
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(cropWidth * scale))
  canvas.height = Math.max(1, Math.round(cropHeight * scale))
  canvas.getContext("2d").drawImage(
    video,
    (width - cropWidth) / 2,
    (height - cropHeight) / 2,
    cropWidth,
    cropHeight,
    0,
    0,
    canvas.width,
    canvas.height,
  )
  return canvas.toDataURL("image/jpeg", 0.82)
}

async function openCamera(video) {
  const attempts = [
    { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    { facingMode: "environment" },
    true,
  ]
  let lastError = null
  for (const constraints of attempts) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: constraints })
      video.srcObject = stream
      video.muted = true
      video.playsInline = true
      await video.play()
      return stream
    } catch (err) {
      lastError = err
    }
  }
  throw lastError || new Error("המצלמה לא נפתחה")
}

function stopStream(stream) {
  stream?.getTracks().forEach((track) => track.stop())
}

function readHandZoom(track) {
  const caps = track?.getCapabilities?.() || {}
  const range = caps.zoom
  const digital = { min: 1, max: 4, step: 0.1, value: 1, hardware: false, track }
  if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max) || range.max <= range.min + 0.05) {
    return digital
  }
  const limits = { min: range.min, max: Math.min(range.max, 8), step: range.step > 0 ? range.step : 0.1 }
  return { ...limits, value: clampZoom(1, limits), hardware: true, track }
}

async function applyZoom(video, state, next) {
  if (!state) return
  const request = (state.request || 0) + 1
  state.request = request
  const value = clampZoom(next, state)
  state.value = value
  if (state.hardware && state.track) {
    const applied = await applyHardwareZoom(state.track, value)
    if (request !== state.request) return
    if (!applied) {
      state.hardware = false
      state.min = 1
      state.max = 4
      state.step = 0.1
      state.value = clampZoom(value, state)
    }
  }
  if (!video || request !== state.request) return
  if (state.hardware) {
    video.style.transform = ""
  } else {
    video.style.transformOrigin = "center center"
    video.style.transform = state.value > 1.01 ? `scale(${state.value})` : ""
  }
}

async function applyHardwareZoom(track, value) {
  try {
    await track.applyConstraints({ advanced: [{ zoom: value }] })
    return true
  } catch {
    try {
      await track.applyConstraints({ zoom: value })
      return true
    } catch {
      return false
    }
  }
}

function clampZoom(value, range) {
  const number = Number(value)
  const safe = Number.isFinite(number) ? number : range.min
  const clamped = Math.min(range.max, Math.max(range.min, safe))
  if (!range.step) return clamped
  const steps = Math.round((clamped - range.min) / range.step)
  return Math.min(range.max, Math.round((range.min + steps * range.step) * 1000) / 1000)
}

function touchDistance(touches) {
  const [first, second] = touches
  const dx = first.clientX - second.clientX
  const dy = first.clientY - second.clientY
  return Math.hypot(dx, dy) || 1
}
