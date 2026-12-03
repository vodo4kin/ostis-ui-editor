import type { ScClient } from 'ts-sc-client'
import type { InterfaceModel } from '../model/types'
import { connectSc } from './connection'
import {
  deleteModelFromSc as eraseModelConstruction,
  eraseInterfaceById,
} from './deleteModel'
import {
  listInterfaces,
  modelFromSc,
  type ScInterfaceRef,
} from './modelFromSc'
import { modelToScs } from './modelToScs'
import { generateModel, syncModel } from './writeModel'

export type { ScInterfaceRef }

export { connectSc }

export type WriteModelOptions = {
  baseline?: InterfaceModel
  client?: ScClient
}

export async function writeModelToSc(
  model: InterfaceModel,
  options: WriteModelOptions = {},
): Promise<void> {
  const sc = options.client ?? (await connectSc())
  const { baseline } = options
  if (baseline && baseline.id === model.id) {
    if (await syncModel(sc, baseline, model)) {
      return
    }
  }
  await eraseInterfaceById(sc, model.id)
  await generateModel(sc, model)
}

export async function readModelFromSc(
  modelId: string,
  client?: ScClient,
): Promise<InterfaceModel> {
  const sc = client ?? (await connectSc())
  return modelFromSc(sc, modelId)
}

export async function listInterfacesFromSc(
  client?: ScClient,
): Promise<ScInterfaceRef[]> {
  const sc = client ?? (await connectSc())
  return listInterfaces(sc)
}

export async function deleteModelFromSc(
  model: InterfaceModel,
  client?: ScClient,
): Promise<void> {
  const sc = client ?? (await connectSc())
  await eraseModelConstruction(model, sc)
}

export { modelToScs }
