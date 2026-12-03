import * as ZXing from "html5-qrcode/third_party/zxing-js.umd.js"

const zxing = ZXing.default || ZXing
const DEFAULT_ZOOM = 2.5
const ANALYSIS_EDGE = 1920
const HARD_EDGE = 1280
const DETECT_TIMEOUT_MS = 400
const MAINTAIN_MS = 4000

const CAMERA_ATTEMPTS = [
  {
    facingMode: { ideal: "environment" },
    width: { ideal: 1920 },
    height: { ideal: 1080 },
    frameRate: { ideal: 30 },
  },
  {
    facingMode: { ideal: "environment" },
    width: { ideal: 1280 },
    height: { ideal: 720 },
  },
  { facingMode: "environment" },
]

export function createQrCamera(video, onCode) {
  let stream = null
  let timer = 0
  let frameCallback = 0
  let stopped = false
  let reading = false
  let detector = null
  let detectorFailures = 0
  let restoreTimer = 0
  let fullFrameUnsupported = false
  let fullFrameErrors = 0
  let torchOn = false
  let digitalZoom = 1
  let zoomState = null
  let lastMaintain = 0
  let worker = null
  let workerReady = false
  let workerFailed = false
  let hardBusy = false
  let hardRegion = 0
  let lastHard = 0
  let pendingId = 0
  let hardTimer = 0
  const fastCanvas = document.createElement("canvas")
  const fastContext = fastCanvas.getContext("2d", { alpha: false })
  const hardCanvas = document.createElement("canvas")
  const hardContext = hardCanvas.getContext("2d", { alpha: false, willReadFrequently: true })

  async function start() {
    let lastError = null
    for (const constraints of CAMERA_ATTEMPTS) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: constraints })
        if (stopped) {
          stream.getTracks().forEach((track) => track.stop())
          stream = null
          return null
        }
        break
      } catch (err) {
        lastError = err
      }
    }
    if (stopped) return null
    if (!stream) throw lastError || new Error("המצלמה לא זמינה")

    const track = stream.getVideoTracks()[0]
    video.srcObject = stream
    video.muted = true
    video.playsInline = true
    video.setAttribute("playsinline", "true")
    await video.play()
    if (stopped) return releaseStart()
    await boostResolution(track)
    if (stopped) return releaseStart()
    const torch = await tuneTrack(track)
    detector = await createDetector()
    if (stopped) return releaseStart()
    zoomState = readZoom(track)
    const zoom = await applyZoom(DEFAULT_ZOOM)
    if (stopped) return releaseStart()
    ensureWorker()
    lastMaintain = performance.now()
    schedule()
    return { torch, zoom }
  }

  function releaseStart() {
    stream?.getTracks().forEach((track) => track.stop())
    stream = null
    video.srcObject = null
    return null
  }

  async function boostResolution(track) {
    const caps = track.getCapabilities?.() || {}
    const maxW = Number(caps.width?.max)
    const maxH = Number(caps.height?.max)
    if (!Number.isFinite(maxW) || !Number.isFinite(maxH) || maxW < 2 || maxH < 2) return
    const longest = Math.max(maxW, maxH)
    const cap = Math.min(longest, ANALYSIS_EDGE)
    const current = track.getSettings?.() || {}
    const currentLongest = Math.max(Number(current.width) || 0, Number(current.height) || 0)
    if (currentLongest >= cap * 0.9) return
    const scale = cap / longest
    try {
      await track.applyConstraints({
        width: { ideal: Math.round(maxW * scale) },
        height: { ideal: Math.round(maxH * scale) },
      })
      if (video.paused) await video.play()
    } catch {
      // Keep the stream that already opened.
    }
  }

  async function applyZoom(next) {
    const track = stream?.getVideoTracks()[0]
    if (!zoomState || !track) return zoomState ? { ...zoomState } : null
    const value = clampZoom(next, zoomState)
    zoomState = { ...zoomState, value }
    if (zoomState.hardware) {
      const applied = await applyHardwareZoom(track)
      if (!applied) {
        zoomState = { ...DIGITAL_ZOOM, value: clampZoom(value, DIGITAL_ZOOM) }
      }
    }
    if (zoomState.hardware) {
      digitalZoom = 1
      video.style.transform = ""
    } else {
      digitalZoom = zoomState.value
      video.style.transformOrigin = "center center"
      video.style.transform = digitalZoom > 1.01 ? `scale(${digitalZoom})` : ""
    }
    return { ...zoomState }
  }

  function schedule() {
    if (stopped) return
    if (typeof video.requestVideoFrameCallback === "function") {
      frameCallback = video.requestVideoFrameCallback(() => {
        void tick()
      })
      return
    }
    timer = window.setTimeout(() => {
      void tick()
    }, 80)
  }

  function cancelSchedule() {
    if (frameCallback && typeof video.cancelVideoFrameCallback === "function") {
      video.cancelVideoFrameCallback(frameCallback)
    }
    window.clearTimeout(timer)
    frameCallback = 0
    timer = 0
  }

  async function tick() {
    if (stopped) return
    const now = performance.now()
    if (now - lastMaintain > MAINTAIN_MS) {
      lastMaintain = now
      const track = stream?.getVideoTracks()[0]
      if (track) {
        try {
          await track.applyConstraints({ advanced: [currentAdvanced(track)] })
        } catch {
          // Focus is reapplied on the next cycle.
        }
      }
    }
    if (!reading && video.readyState >= 2) {
      reading = true
      try {
        const text = await readFast()
        if (text && !stopped) onCode(text)
        else if (!stopped) kickHard()
      } catch {
        // A missed frame is normal. The next one tries again.
      }
      reading = false
    }
    schedule()
  }

  async function readFast() {
    if (!detector || !video.videoWidth || !video.videoHeight) return ""
    const zoom = digitalZoom > 1.01 ? digitalZoom : 0
    if (zoom) {
      const crop = await centerSource(video, zoom)
      if (crop) {
        try {
          const result = await detect(crop.source)
          if (result.text) return result.text
        } finally {
          crop.close?.()
        }
      }
    }
    if (!fullFrameUnsupported) {
      const result = await detect(video)
      if (result.status === "error") {
        fullFrameErrors += 1
        if (fullFrameErrors >= 4) fullFrameUnsupported = true
      } else {
        fullFrameErrors = 0
      }
      if (result.text || !fullFrameUnsupported) return result.text
    }
    const frame = drawRegion(fastCanvas, fastContext, video, "full", 0, ANALYSIS_EDGE)
    if (!frame) return ""
    return (await detect(frame)).text
  }

  async function detect(source) {
    if (!detector || !source) return { text: "", status: "miss" }
    try {
      const codes = await withTimeout(detector.detect(source), DETECT_TIMEOUT_MS)
      const text = codes?.find((code) => code.rawValue)?.rawValue || ""
      if (text) detectorFailures = 0
      return { text, status: text ? "hit" : "miss" }
    } catch (err) {
      if (err?.message === "timeout") return { text: "", status: "timeout" }
      noteDetectorFailure(err)
      return { text: "", status: "error" }
    }
  }

  function noteDetectorFailure(err) {
    if (!detector) return
    if (err?.name === "NotSupportedError") {
      detector = null
      return
    }
    detectorFailures += 1
    if (detectorFailures < 8) return
    detector = null
    detectorFailures = 0
    window.clearTimeout(restoreTimer)
    restoreTimer = window.setTimeout(() => {
      if (stopped) return
      void createDetector().then((next) => {
        if (!stopped && !detector) detector = next
      })
    }, 4000)
  }

  function kickHard() {
    if (hardBusy || stopped || !video.videoWidth) return
    const minGap = detector ? 280 : workerReady ? 0 : 200
    if (performance.now() - lastHard < minGap) return
    const zoom = digitalZoom > 1.01 ? digitalZoom : 0
    const region = zoom && hardRegion++ % 2 === 0 ? "center" : "full"
    const canvas = drawRegion(hardCanvas, hardContext, video, region, zoom, HARD_EDGE)
    if (!canvas) return
    lastHard = performance.now()
    const active = ensureWorker()
    if (active && workerReady) {
      let data = null
      try {
        data = hardContext.getImageData(0, 0, canvas.width, canvas.height)
      } catch {
        return
      }
      hardBusy = true
      pendingId += 1
      const id = pendingId
      window.clearTimeout(hardTimer)
      hardTimer = window.setTimeout(() => {
        if (!stopped && pendingId === id) failWorker()
      }, 8000)
      try {
        active.postMessage(
          { type: "decode", id, buffer: data.data.buffer, width: canvas.width, height: canvas.height },
          [data.data.buffer],
        )
      } catch {
        window.clearTimeout(hardTimer)
        hardBusy = false
      }
      return
    }
    hardBusy = true
    window.setTimeout(() => {
      try {
        const text = readWithZxing(canvas)
        if (text && !stopped) onCode(text)
      } finally {
        hardBusy = false
      }
    }, 0)
  }

  function ensureWorker() {
    if (worker || workerFailed || stopped) return worker
    if (typeof Worker !== "function") {
      workerFailed = true
      return null
    }
    try {
      worker = new Worker(new URL("./qrDecodeWorker.js", import.meta.url), { type: "module" })
      worker.onmessage = onWorkerMessage
      worker.onerror = () => failWorker()
      worker.postMessage({ type: "warmup" })
    } catch {
      failWorker()
    }
    return worker
  }

  function onWorkerMessage(event) {
    const data = event.data || {}
    if (data.type === "ready") {
      workerReady = true
      return
    }
    if (data.type === "error" && data.id == null) {
      failWorker()
      return
    }
    if (data.id !== pendingId) return
    window.clearTimeout(hardTimer)
    hardBusy = false
    if (data.text && !stopped) onCode(data.text)
  }

  function failWorker() {
    workerFailed = true
    workerReady = false
    hardBusy = false
    stopWorker()
  }

  function stopWorker() {
    hardBusy = false
    if (!worker) return
    worker.onmessage = null
    worker.onerror = null
    worker.terminate()
    worker = null
  }

  async function centerSource(source, zoom) {
    const width = source.videoWidth
    const height = source.videoHeight
    if (!width || !height) return null
    const box = centerBox(width, height, zoom)
    if (Math.max(box.sw, box.sh) <= ANALYSIS_EDGE && typeof createImageBitmap === "function") {
      try {
        const bitmap = await createImageBitmap(source, box.sx, box.sy, box.sw, box.sh)
        return { source: bitmap, close: () => bitmap.close() }
      } catch {
        // Canvas crop below covers browsers that reject a video bitmap.
      }
    }
    const canvas = drawRegion(fastCanvas, fastContext, source, "center", zoom, ANALYSIS_EDGE)
    return canvas ? { source: canvas } : null
  }

  function currentAdvanced(track) {
    const caps = track.getCapabilities?.() || {}
    const item = {}
    if (caps.focusMode?.includes("continuous")) item.focusMode = "continuous"
    if (caps.exposureMode?.includes("continuous")) item.exposureMode = "continuous"
    if (caps.whiteBalanceMode?.includes("continuous")) item.whiteBalanceMode = "continuous"
    if (caps.pointsOfInterest) item.pointsOfInterest = [{ x: 0.5, y: 0.5 }]
    if (zoomState?.hardware) item.zoom = zoomState.value
    if (caps.torch) item.torch = torchOn
    return item
  }

  async function applyHardwareZoom(track) {
    try {
      await track.applyConstraints({ advanced: [currentAdvanced(track)] })
      return true
    } catch {
      try {
        await track.applyConstraints({ zoom: zoomState.value })
        return true
      } catch {
        return false
      }
    }
  }

  function readWithZxing(target) {
    const hints = new Map()
    hints.set(zxing.DecodeHintType.POSSIBLE_FORMATS, [zxing.BarcodeFormat.QR_CODE])
    hints.set(zxing.DecodeHintType.TRY_HARDER, true)
    const readers = [zxing.HybridBinarizer, zxing.GlobalHistogramBinarizer].filter(Boolean)
    for (const Binarizer of readers) {
      try {
        const sourceImage = new zxing.HTMLCanvasElementLuminanceSource(target)
        const bitmap = new zxing.BinaryBitmap(new Binarizer(sourceImage))
        const text = new zxing.QRCodeReader().decode(bitmap, hints)?.text || ""
        if (text) return text
      } catch {
        // This binarizer missed. The next one, or the next frame, tries again.
      }
    }
    return ""
  }

  return {
    start,
    async setTorch(on) {
      const track = stream?.getVideoTracks()[0]
      if (!track) return
      const previous = torchOn
      torchOn = on
      try {
        await track.applyConstraints({ advanced: [currentAdvanced(track)] })
      } catch {
        try {
          const fallback = { torch: on }
          if (zoomState?.hardware) fallback.zoom = zoomState.value
          await track.applyConstraints({ advanced: [fallback] })
        } catch (err) {
          torchOn = previous
          throw err
        }
      }
    },
    async setZoom(next) {
      return applyZoom(next)
    },
    async stop() {
      stopped = true
      cancelSchedule()
      window.clearTimeout(restoreTimer)
      window.clearTimeout(hardTimer)
      stopWorker()
      digitalZoom = 1
      zoomState = null
      torchOn = false
      video.style.transform = ""
      stream?.getTracks().forEach((track) => track.stop())
      stream = null
      if (video.srcObject) video.srcObject = null
    },
  }
}

function drawRegion(canvas, context, source, region, zoom, maxEdge) {
  const width = source.videoWidth
  const height = source.videoHeight
  if (!width || !height || !context) return null
  let sx = 0
  let sy = 0
  let sw = width
  let sh = height
  if (region === "center" && zoom > 1.01) {
    const box = centerBox(width, height, zoom)
    sx = box.sx
    sy = box.sy
    sw = box.sw
    sh = box.sh
  }
  const scale = Math.min(1, maxEdge / Math.max(sw, sh))
  const dw = Math.max(1, Math.round(sw * scale))
  const dh = Math.max(1, Math.round(sh * scale))
  if (canvas.width !== dw) canvas.width = dw
  if (canvas.height !== dh) canvas.height = dh
  context.imageSmoothingEnabled = scale < 0.999
  context.drawImage(source, sx, sy, sw, sh, 0, 0, dw, dh)
  return canvas
}

function centerBox(width, height, zoom) {
  const sw = Math.max(1, Math.min(width, Math.round(width / zoom)))
  const sh = Math.max(1, Math.min(height, Math.round(height / zoom)))
  return {
    sx: Math.max(0, Math.min(width - sw, Math.round((width - sw) / 2))),
    sy: Math.max(0, Math.min(height - sh, Math.round((height - sh) / 2))),
    sw,
    sh,
  }
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

const DIGITAL_ZOOM = { min: 1, max: 4, step: 0.1, value: 1, hardware: false }

function readZoom(track) {
  const caps = track.getCapabilities?.() || {}
  const range = caps.zoom
  const current = track.getSettings?.().zoom
  if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max) || range.max <= range.min + 0.05) {
    return { ...DIGITAL_ZOOM }
  }
  const max = Math.min(range.max, 8)
  const step = range.step > 0 ? range.step : 0.1
  const value = clampZoom(current ?? range.min, { min: range.min, max, step })
  return { min: range.min, max, step, value, hardware: true }
}

function clampZoom(value, range) {
  const number = Number(value)
  const safe = Number.isFinite(number) ? number : range.min
  const clamped = Math.min(range.max, Math.max(range.min, safe))
  if (!range.step) return clamped
  const steps = Math.round((clamped - range.min) / range.step)
  const snapped = range.min + steps * range.step
  return Math.min(range.max, Math.round(snapped * 1000) / 1000)
}

async function createDetector() {
  if (typeof globalThis.BarcodeDetector !== "function") return null
  try {
    if (typeof BarcodeDetector.getSupportedFormats === "function") {
      try {
        const formats = await withTimeout(BarcodeDetector.getSupportedFormats(), 800)
        if (Array.isArray(formats) && formats.length && !formats.includes("qr_code")) return null
      } catch {
        // The constructor below still tries when the format list is slow.
      }
    }
    return new BarcodeDetector({ formats: ["qr_code"] })
  } catch {
    return null
  }
}

async function tuneTrack(track) {
  const caps = track.getCapabilities?.() || {}
  const item = {}
  if (caps.focusMode?.includes("continuous")) item.focusMode = "continuous"
  if (caps.exposureMode?.includes("continuous")) item.exposureMode = "continuous"
  if (caps.whiteBalanceMode?.includes("continuous")) item.whiteBalanceMode = "continuous"
  if (caps.pointsOfInterest) item.pointsOfInterest = [{ x: 0.5, y: 0.5 }]
  if (Object.keys(item).length) {
    try {
      await track.applyConstraints({ advanced: [item] })
    } catch {
      // The camera still works without these modes.
    }
  }
  if (caps.resizeMode?.includes("none")) {
    try {
      await track.applyConstraints({ advanced: [{ resizeMode: "none" }] })
    } catch {
      // A cropped sensor frame is still usable.
    }
  }
  return Boolean(caps.torch)
}
