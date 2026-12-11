// CVs that RecruitOS hands over with a hired candidate ("Send to PeopleOS").
//
// The person record carries `cv: { path, filename, mimeType, size }`; the file itself sits at
// `cvs/<personId>.bin` in the data repo, encrypted with the same passphrase as every record
// (VITE_ENCRYPTION_SECRET), but kept out of direct-reports.json so that file stays small.
//
// File format: the raw bytes of CryptoJS's OpenSSL output ("Salted__" + 8-byte salt + AES-256-CBC
// ciphertext), i.e. exactly what CryptoJS.AES.encrypt(wordArray, SECRET).toString() base64-encodes.
// Stored as binary so the GitHub upload is ~1.33× the file size, not ~1.8× for nested base64.
// Plaintext: [4-byte big-endian header length][UTF-8 JSON { filename, mimeType }][file bytes].
// RecruitOS (src/lib/peopleOs.js) writes this format — change both together.
import CryptoJS from 'crypto-js'
import { readFileBytes } from './dataStore'

const SECRET = import.meta.env.VITE_ENCRYPTION_SECRET

function bytesToBase64(bytes) {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192))
  return btoa(bin)
}

function wordArrayToBytes(wa) {
  const { words, sigBytes } = wa
  const out = new Uint8Array(sigBytes)
  for (let i = 0; i < sigBytes; i++) out[i] = (words[i >>> 2] >>> (24 - (i % 4) * 8)) & 0xff
  return out
}

/** Loads and decrypts a person's CV. Returns { filename, mimeType, bytes } or null if missing. */
export async function loadCv(cv) {
  if (!cv?.path) return null
  const raw = await readFileBytes(cv.path)
  if (!raw) return null
  const plain = wordArrayToBytes(CryptoJS.AES.decrypt(bytesToBase64(raw), SECRET))
  if (plain.length < 4) throw new Error('CV could not be decrypted.')
  const headLen = new DataView(plain.buffer).getUint32(0)
  const head = JSON.parse(new TextDecoder().decode(plain.subarray(4, 4 + headLen)))
  return { filename: head.filename || cv.filename || 'cv', mimeType: head.mimeType || cv.mimeType || 'application/octet-stream', bytes: plain.subarray(4 + headLen) }
}

/** Opens the CV in a new tab (PDF) or downloads it (anything else). */
export async function openCv(cv) {
  // Open the tab synchronously (inside the click) — browsers block window.open after an await
  const isPdf = /pdf/i.test(cv?.mimeType || '') || /\.pdf$/i.test(cv?.filename || '')
  const win = isPdf ? window.open('', '_blank') : null
  try {
    const file = await loadCv(cv)
    if (!file) throw new Error('CV file not found in the data repo.')
    const url = URL.createObjectURL(new Blob([file.bytes], { type: file.mimeType }))
    if (win) { win.location.href = url }
    else {
      const a = document.createElement('a')
      a.href = url; a.download = file.filename
      document.body.appendChild(a); a.click(); a.remove()
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (err) {
    win?.close()
    throw err
  }
}
