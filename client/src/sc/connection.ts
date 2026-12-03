import { ScClient, ScType } from 'ts-sc-client'
import { appConfig } from '../config'

export const DEFAULT_SC_URL = 'ws://127.0.0.1:8090/ws_json'

let shared: ScClient | null = null
let sharedSocket: WebSocket | null = null

const lostListeners = new Set<() => void>()
const pendingGuards = new Set<(err: Error) => void>()

function closeSocket(socket: WebSocket | null): void {
  if (!socket) {
    return
  }
  try {
    socket.close()
  } catch {
    /* ignore */
  }
}

function onSocketLost(socket: WebSocket): void {
  if (socket !== sharedSocket) {
    return
  }
  resetScClient()
  for (const fail of [...pendingGuards]) {
    fail(new Error('error.connectionLost'))
  }
  for (const listener of [...lostListeners]) {
    listener()
  }
}

export function getScClient(url = DEFAULT_SC_URL): ScClient {
  if (!shared) {
    const socket = new WebSocket(url)
    socket.addEventListener('close', () => onSocketLost(socket))
    socket.addEventListener('error', () => onSocketLost(socket))
    sharedSocket = socket
    shared = new ScClient(socket)
  }
  return shared
}

export function resetScClient(): void {
  const socket = sharedSocket
  shared = null
  sharedSocket = null
  closeSocket(socket)
}

export function subscribeScLost(listener: () => void): () => void {
  lostListeners.add(listener)
  return () => {
    lostListeners.delete(listener)
  }
}

export function guardScTask<T>(
  task: Promise<T>,
  timeoutMs: number = appConfig.scOperationTimeoutMs,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      fail(new Error('error.scOperationTimeout'))
    }, timeoutMs)
    function done() {
      globalThis.clearTimeout(timer)
      pendingGuards.delete(fail)
    }
    function fail(err: Error) {
      done()
      reject(err)
    }
    pendingGuards.add(fail)
    task.then(
      (value) => {
        done()
        resolve(value)
      },
      (err: unknown) => {
        done()
        reject(err)
      },
    )
  })
}

export async function waitScOpen(
  client: ScClient,
  timeoutMs: number = appConfig.scConnectTimeoutMs,
): Promise<void> {
  const ping = client
    .resolveKeynodes([{ id: 'concept_ui_interface', type: new ScType() }])
    .then((map) => {
      if (!map.concept_ui_interface?.isValid()) {
        throw new Error('error.kbNoSchema')
      }
    })

  await Promise.race([
    ping,
    new Promise<never>((_, reject) => {
      globalThis.setTimeout(() => {
        reject(new Error('error.connectTimeout'))
      }, timeoutMs)
    }),
  ])
}

export async function connectSc(url?: string): Promise<ScClient> {
  const client = getScClient(url)
  try {
    await waitScOpen(client)
    return client
  } catch (err) {
    resetScClient()
    throw err
  }
}
