/** Parent-process ownership of the private Desktop authentication handshake. */
import { randomBytes } from 'node:crypto'
import type { DesktopHostChild } from './host-process'

export class DesktopParentAuthentication {
  readonly #secret = randomBytes(32).toString('base64url')
  #delivery: Promise<void> | undefined

  deliver(channel: Pick<DesktopHostChild, 'send'>): Promise<void> {
    return this.#delivery ??= new Promise<void>((resolve, reject) => {
      const failed = (): void => {
        reject(new Error('dsh desktop host authentication handoff failed'))
      }
      try {
        channel.send({ type: 'desktop-auth', secret: this.#secret }, error => {
          if (error !== null) failed()
          else resolve()
        })
      } catch {
        failed()
      }
    })
  }

  async readyCookie(): Promise<string> {
    if (this.#delivery === undefined) throw new Error('dsh desktop host became ready before the authentication handoff')
    await this.#delivery
    return `dsh-desktop-session=${this.#secret}`
  }
}
