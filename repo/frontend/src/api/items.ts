import type { components } from '../types/api'
import { request } from './client'

export type Item = components['schemas']['ItemData']
export type ItemPage = components['schemas']['ItemPage']
export type ItemInput = components['schemas']['ItemCreate']
export type Health = components['schemas']['HealthData']

export function fetchItems(page: number, pageSize: number): Promise<ItemPage> {
  return request<ItemPage>(`/api/v1/items?page=${page}&page_size=${pageSize}`)
}

export function fetchHealth(): Promise<Health> {
  return request<Health>('/api/health')
}

export function createItem(input: ItemInput): Promise<Item> {
  return request<Item>('/api/v1/items', { method: 'POST', body: JSON.stringify(input) })
}

export function updateItem(id: number, input: components['schemas']['ItemUpdate']): Promise<Item> {
  return request<Item>(`/api/v1/items/${id}`, { method: 'PATCH', body: JSON.stringify(input) })
}

export function deleteItem(id: number): Promise<null> {
  return request<null>(`/api/v1/items/${id}`, { method: 'DELETE' })
}
