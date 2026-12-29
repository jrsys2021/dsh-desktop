const { randomBytes } = require('node:crypto')

/** Credential and session cookie for a disposable Harness verification probe. */
function createProbeDesktopAuth() {
  const secret = randomBytes(32).toString('base64url')
  return {
    secret,
    message: { type: 'desktop-auth', secret },
    cookie: `dsh-desktop-session=${secret}`
  }
}

module.exports = { createProbeDesktopAuth }
