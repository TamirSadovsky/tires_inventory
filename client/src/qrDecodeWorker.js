import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader"
import readerWasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url"

let ready = null

function warmup() {
  if (!ready) {
    ready = prepareZXingModule({
      fireImmediately: true,
      overrides: {
        locateFile: (path, prefix) => (path.endsWith(".wasm") ? readerWasmUrl : prefix + path),
      },
    }).then(
      () => true,
      (err) => {
        ready = null
        throw err
      },
    )
  }
  return ready
}

const OPTIONS = {
  formats: ["QRCode"],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  tryDenoise: true,
  maxNumberOfSymbols: 1,
  textMode: "Plain",
}

let decoding = false

self.onmessage = async (event) => {
  const message = event.data || {}
  if (message.type === "warmup") {
    try {
      await warmup()
      self.postMessage({ type: "ready" })
    } catch (err) {
      self.postMessage({ type: "error", message: String(err?.message || err) })
    }
    return
  }
  if (message.type !== "decode") return
  if (decoding) return
  decoding = true
  try {
    await warmup()
    const image = new ImageData(new Uint8ClampedArray(message.buffer), message.width, message.height)
    for (const binarizer of ["LocalAverage", "GlobalHistogram"]) {
      const results = await readBarcodes(image, { ...OPTIONS, binarizer })
      const hit = results?.find((item) => item.isValid && item.text)
      if (hit) {
        self.postMessage({ type: "decode", id: message.id, text: hit.text })
        return
      }
    }
    self.postMessage({ type: "decode", id: message.id, text: "" })
  } catch (err) {
    self.postMessage({ type: "decode", id: message.id, text: "", message: String(err?.message || err) })
  } finally {
    decoding = false
  }
}
