import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { DesktopAuthenticationEnd, receiveDesktopSecret } from '../../src/host/authentication'
import { DesktopParentAuthentication } from '../../src/main/shell/backend/parent-authentication'

class FakeChannel {
  connected: boolean
  private readonly listeners = new Map<string, Set<(argument: unknown) => void>>()

  constructor(connected = true) {
    this.connected = connected
  }

  on(event: 'message', listener: (message: unknown) => void): void
  on(event: 'disconnect', listener: () => void): void
  on(event: 'message' | 'disconnect', listener: (argument: unknown) => void): void {
    const listeners = this.listeners.get(event) ?? new Set()
    listeners.add(listener)
    this.listeners.set(event, listeners)
  }

  off(event: 'message', listener: (message: unknown) => void): void
  off(event: 'disconnect', listener: () => void): void
  off(event: 'message' | 'disconnect', listener: (argument: unknown) => void): void {
    this.listeners.get(event)?.delete(listener)
  }

  emitMessage(message: unknown): void {
    for (const listener of [...(this.listeners.get('message') ?? [])]) listener(message)
  }

  disconnect(): void {
    this.connected = false
    for (const listener of [...(this.listeners.get('disconnect') ?? [])]) listener(undefined)
  }
}

const secret = randomBytes(32).toString('base64url')

describe('host desktop authentication receipt', () => {
  it('accepts one canonical 32-byte base64url secret', async () => {
    const channel = new FakeChannel()
    const receipt = receiveDesktopSecret(channel)
    channel.emitMessage({ type: 'desktop-auth', secret })
    await expect(receipt.secret).resolves.toBe(secret)
    expect(receipt.signal.aborted).toBe(false)
  })

  it('rejects malformed credentials and extra fields', async () => {
    for (const message of [
      { type: 'desktop-auth', secret: secret.slice(1) },
      { type: 'desktop-auth', secret: `${'A'.repeat(42)}B` },
      { type: 'desktop-auth', secret, extra: true },
      { type: 'desktop-auth' }
    ]) {
      const channel = new FakeChannel()
      const receipt = receiveDesktopSecret(channel)
      channel.emitMessage(message)
      await expect(receipt.secret).rejects.toThrow('Desktop authentication message is invalid')
      expect(receipt.signal.aborted).toBe(true)
    }
  })

  it('ends with distinct normal termination reasons', async () => {
    const shutdownChannel = new FakeChannel()
    const shutdown = receiveDesktopSecret(shutdownChannel)
    shutdownChannel.emitMessage({ type: 'shutdown' })
    await expect(shutdown.secret).rejects.toMatchObject({ name: 'DesktopAuthenticationEnd', kind: 'shutdown' })
    expect(shutdown.signal.reason).toBeInstanceOf(DesktopAuthenticationEnd)

    const disconnectedChannel = new FakeChannel()
    const disconnected = receiveDesktopSecret(disconnectedChannel)
    disconnectedChannel.disconnect()
    await expect(disconnected.secret).rejects.toMatchObject({ name: 'DesktopAuthenticationEnd', kind: 'disconnected' })

    const alreadyDisconnected = receiveDesktopSecret(new FakeChannel(false))
    await expect(alreadyDisconnected.secret).rejects.toMatchObject({ name: 'DesktopAuthenticationEnd', kind: 'disconnected' })
  })

  it('rejects duplicate credentials and disposal while keeping a resolved secret', async () => {
    const channel = new FakeChannel()
    const receipt = receiveDesktopSecret(channel)
    channel.emitMessage({ type: 'desktop-auth', secret })
    await expect(receipt.secret).resolves.toBe(secret)
    channel.emitMessage({ type: 'desktop-auth', secret })
    expect(receipt.signal.aborted).toBe(true)
    expect(receipt.signal.reason).toEqual(new Error('Desktop authentication credential already received'))
    receipt.dispose()

    const disposed = receiveDesktopSecret(new FakeChannel())
    disposed.dispose()
    await expect(disposed.secret).rejects.toThrow('Desktop authentication receiver disposed')
  })
})

describe('parent desktop authentication', () => {
  type SendChannel = Parameters<DesktopParentAuthentication['deliver']>[0]

  it('sends the secret once and synthesizes the Host cookie locally', async () => {
    const authentication = new DesktopParentAuthentication()
    await expect(authentication.readyCookie()).rejects.toThrow('became ready before the authentication handoff')
    const sent: { message: unknown, callback: ((error: Error | null) => void) | undefined }[] = []
    const channel: SendChannel = {
      send(message, callback) {
        sent.push({ message, callback })
        callback?.(null)
        return true
      }
    }
    await authentication.deliver(channel)
    await authentication.deliver(channel)
    expect(sent).toHaveLength(1)
    const message = sent[0]?.message as { type: string, secret: string }
    expect(message.type).toBe('desktop-auth')
    expect(message.secret).toMatch(/^[A-Za-z0-9_-]{43}$/u)
    await expect(authentication.readyCookie()).resolves.toBe(`dsh-desktop-session=${message.secret}`)
  })

  it('reports handoff failures without leaking the secret', async () => {
    const authentication = new DesktopParentAuthentication()
    let handedSecret = ''
    const channel: SendChannel = {
      send(message, callback) {
        handedSecret = (message as { secret?: string }).secret ?? ''
        callback?.(new Error('broken channel'))
        return true
      }
    }
    await expect(authentication.deliver(channel)).rejects.toThrow('dsh desktop host authentication handoff failed')
    await expect(authentication.readyCookie()).rejects.toThrow('dsh desktop host authentication handoff failed')
    expect(handedSecret).toMatch(/^[A-Za-z0-9_-]{43}$/u)
    await expect(authentication.deliver(channel)).rejects.toThrow('dsh desktop host authentication handoff failed')

    const throwing = new DesktopParentAuthentication()
    const throwChannel: SendChannel = {
      send() { throw new Error('closed') }
    }
    await expect(throwing.deliver(throwChannel)).rejects.toThrow('dsh desktop host authentication handoff failed')
  })
})
