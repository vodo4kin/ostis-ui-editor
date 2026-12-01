export type DialogRole = 'user' | 'assistant'

export type DialogMessageState =
  | 'pending'
  | 'done'
  | 'error'
  | 'cancelled'

export type DialogContextMode = 'none' | 'selection' | 'whole'

export type DialogContextOptions = {
  mode: DialogContextMode
  interfaceId?: string
  componentIds?: string[]
}

export type DialogSourceRef = {
  idtf: string
}

export type DialogMessage = {
  id: string
  role: DialogRole
  text: string
  state: DialogMessageState
  createdAt: string
  sources?: DialogSourceRef[]
  error?: string
  context?: DialogContextOptions
}

export type DialogClientOptions = {
  timeoutMs?: number
}
