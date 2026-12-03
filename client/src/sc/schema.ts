import { ScAddr, ScClient, ScType } from 'ts-sc-client'
import type { ComponentTypeId, PropKey } from '../model/types'
import { resolveIdtfs } from './batch'
import { CLASS_INTERFACE, PROP_TO_CLASS, REL, TYPE_TO_CLASS } from './names'

export type ScSchema = {
  iface: ScAddr
  systemId: ScAddr
  rel: Record<keyof typeof REL, ScAddr>
  typeClass: Record<ComponentTypeId, ScAddr>
  typeByClass: Map<number, ComponentTypeId>
  propClass: Partial<Record<PropKey, ScAddr>>
}

const SYSTEM_IDENTIFIER = 'nrel_system_identifier'

const cache = new WeakMap<ScClient, Promise<ScSchema>>()

async function loadSchema(client: ScClient): Promise<ScSchema> {
  const required = [
    CLASS_INTERFACE,
    SYSTEM_IDENTIFIER,
    ...Object.values(REL),
    ...Object.values(TYPE_TO_CLASS),
  ]
  const found = await resolveIdtfs(client, [
    ...required,
    ...Object.values(PROP_TO_CLASS),
  ])
  for (const id of required) {
    if (!found.has(id)) {
      throw new Error(`error.keyMissing|${id}`)
    }
  }
  const pick = <K extends string>(names: Record<K, string>) =>
    Object.fromEntries(
      Object.entries<string>(names).map(([key, idtf]) => [key, found.get(idtf)]),
    ) as Record<K, ScAddr>

  const typeClass = pick(TYPE_TO_CLASS)
  const propClass: Partial<Record<PropKey, ScAddr>> = {}
  for (const [key, idtf] of Object.entries(PROP_TO_CLASS)) {
    const addr = found.get(idtf)
    if (addr) {
      propClass[key as PropKey] = addr
    }
  }
  return {
    iface: found.get(CLASS_INTERFACE) as ScAddr,
    systemId: found.get(SYSTEM_IDENTIFIER) as ScAddr,
    rel: pick(REL),
    typeClass,
    typeByClass: new Map(
      Object.entries(typeClass).map(([typeId, addr]) => [
        addr.value,
        typeId as ComponentTypeId,
      ]),
    ),
    propClass,
  }
}

export function getSchema(client: ScClient): Promise<ScSchema> {
  let pending = cache.get(client)
  if (!pending) {
    pending = loadSchema(client)
    pending.catch(() => cache.delete(client))
    cache.set(client, pending)
  }
  return pending
}

export async function requirePropClasses(
  client: ScClient,
  schema: ScSchema,
): Promise<Record<PropKey, ScAddr>> {
  const missing = (Object.keys(PROP_TO_CLASS) as PropKey[]).filter(
    (key) => !schema.propClass[key],
  )
  if (missing.length > 0) {
    const created = await resolveIdtfs(
      client,
      missing.map((key) => PROP_TO_CLASS[key]),
      ScType.ConstNodeClass,
    )
    for (const key of missing) {
      const addr = created.get(PROP_TO_CLASS[key])
      if (!addr) {
        throw new Error(`error.keyMissing|${PROP_TO_CLASS[key]}`)
      }
      schema.propClass[key] = addr
    }
  }
  return schema.propClass as Record<PropKey, ScAddr>
}
