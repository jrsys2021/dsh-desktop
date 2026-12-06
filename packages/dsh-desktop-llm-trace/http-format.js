import zlib from 'node:zlib'

/** Header names that always carry credentials. */
const SECRET_HEADERS = new Set([
  'authorization', 'proxy-authorization', 'x-api-key', 'api-key', 'x-goog-api-key',
  'cookie', 'set-cookie', 'x-amz-security-token'
])
/** Other header and query names that look like credentials. */
const SECRET_NAME = /(?:^|[-_])(?:token|secret|password|passwd|signature|session|api[-_]?key|access[-_]?key|key)$/i
const MAX_DECODED_BYTES = 32 * 1024 * 1024

/**
 * Mask a credential, keeping an auth scheme (`Bearer`) and the length so a
 * reader can tell an empty key from a present one without seeing it.
 * @param {string} value
 */
export function maskSecret(value) {
  const match = /^(Bearer|Basic|Token)\s+(.*)$/i.exec(value)
  const secret = match ? match[2] : value
  const masked = `[redacted ${secret.length} chars]`
  return match ? `${match[1]} ${masked}` : masked
}

/** @param {string} name */
export function isSecretName(name) {
  const lower = name.toLowerCase()
  return SECRET_HEADERS.has(lower) || SECRET_NAME.test(lower)
}

/**
 * @param {[string, string][]} pairs
 * @returns {[string, string][]}
 */
export function redactHeaders(pairs) {
  return pairs.map(([name, value]) => [name, isSecretName(name) ? maskSecret(value) : value])
}

/**
 * Mask credential-looking query parameters (`?key=` on Google routes).
 * @param {string} url
 */
export function redactUrl(url) {
  const at = url.indexOf('?')
  if (at < 0) return url
  const params = url.slice(at + 1).split('&').map(part => {
    const eq = part.indexOf('=')
    if (eq < 0) return part
    let name = part.slice(0, eq)
    try { name = decodeURIComponent(name) } catch { /* keep the raw name */ }
    return isSecretName(name) ? `${part.slice(0, eq)}=${encodeURIComponent(maskSecret(part.slice(eq + 1)))}` : part
  })
  return `${url.slice(0, at)}?${params.join('&')}`
}

/** @param {[string, string][]} pairs @param {string} name */
export function headerValue(pairs, name) {
  const lower = name.toLowerCase()
  return pairs.find(([key]) => key.toLowerCase() === lower)?.[1]
}

function decompress(bytes, encoding) {
  const options = { maxOutputLength: MAX_DECODED_BYTES }
  const steps = encoding.split(',').map(item => item.trim().toLowerCase()).filter(item => item && item !== 'identity').reverse()
  let out = bytes
  for (const step of steps) {
    if (step === 'gzip' || step === 'x-gzip') out = zlib.gunzipSync(out, { ...options, finishFlush: zlib.constants.Z_SYNC_FLUSH })
    else if (step === 'deflate') out = zlib.inflateSync(out, options)
    else if (step === 'br') out = zlib.brotliDecompressSync(out, options)
    else if (step === 'zstd' && typeof zlib.zstdDecompressSync === 'function') out = zlib.zstdDecompressSync(out, options)
    else throw new Error(`unsupported content-encoding ${step}`)
  }
  return out
}

function isTextual(contentType) {
  if (contentType === undefined) return true
  const type = contentType.split(';', 1)[0].trim().toLowerCase()
  return type.startsWith('text/') || type.endsWith('json') || type.endsWith('+json') || type.endsWith('xml')
    || type === 'application/x-ndjson' || type === 'application/x-www-form-urlencoded' || type === 'application/javascript'
}

/**
 * Render a captured body for display. undici publishes bytes before
 * content-decoding, so compressed bodies are inflated here.
 * @param {Buffer} bytes - captured bytes, possibly truncated.
 * @param {[string, string][]} headers - headers of the side that sent the body.
 * @param {boolean} truncated - capture stopped at the size limit.
 * @returns {{ text?: string, note?: string, bytes: number }}
 */
export function decodeBody(bytes, headers, truncated) {
  const result = { bytes: bytes.length }
  if (bytes.length === 0) return result
  let decoded = bytes
  const encoding = headerValue(headers, 'content-encoding')
  if (encoding !== undefined) {
    try {
      decoded = decompress(bytes, encoding)
    } catch (error) {
      return { ...result, note: `decode failed (${encoding}): ${error instanceof Error ? error.message : String(error)}` }
    }
  }
  if (!isTextual(headerValue(headers, 'content-type'))) {
    return { ...result, note: `binary body (${headerValue(headers, 'content-type')}, ${decoded.length} bytes)` }
  }
  return { ...result, text: decoded.toString('utf8'), ...truncated ? { note: 'truncated at capture limit' } : {} }
}
