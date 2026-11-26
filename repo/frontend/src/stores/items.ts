import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import {
  createItem,
  deleteItem,
  fetchHealth,
  fetchItems,
  updateItem,
  type Health,
  type Item,
  type ItemInput,
} from '../api/items'

export const useItemsStore = defineStore('items', () => {
  const items = ref<Item[]>([])
  const health = ref<Health | null>(null)
  const total = ref(0)
  const page = ref(1)
  const pageSize = ref(8)
  const loading = ref(false)
  const error = ref('')
  const empty = computed(() => !loading.value && items.value.length === 0)

  async function load(): Promise<void> {
    loading.value = true
    error.value = ''
    try {
      const [itemPage, serviceHealth] = await Promise.all([
        fetchItems(page.value, pageSize.value),
        fetchHealth(),
      ])
      items.value = itemPage.items
      total.value = itemPage.total
      health.value = serviceHealth
    } catch (cause) {
      error.value = cause instanceof Error ? `刷新失败：${cause.message}` : '刷新失败'
      throw cause
    } finally {
      loading.value = false
    }
  }

  async function refreshAfterMutation(): Promise<void> {
    try {
      await load()
    } catch {
      // The write has already succeeded; the alert reports only the refresh failure.
    }
  }

  async function create(input: ItemInput): Promise<void> {
    const item = await createItem(input)
    const wasFirstPage = page.value === 1
    page.value = 1
    total.value += 1
    if (wasFirstPage) {
      items.value = [item, ...items.value].slice(0, pageSize.value)
    } else {
      await refreshAfterMutation()
    }
  }

  async function update(id: number, input: ItemInput): Promise<void> {
    const item = await updateItem(id, input)
    items.value = items.value.map((current) => current.id === id ? item : current)
  }

  async function remove(id: number): Promise<void> {
    await deleteItem(id)
    items.value = items.value.filter((item) => item.id !== id)
    total.value = Math.max(0, total.value - 1)
    if (items.value.length === 0 && page.value > 1) {
      page.value -= 1
      await refreshAfterMutation()
    }
  }

  async function changePage(nextPage: number): Promise<void> {
    const previousPage = page.value
    page.value = nextPage
    try {
      await load()
    } catch {
      page.value = previousPage
    }
  }

  return { items, health, total, page, pageSize, loading, error, empty, load, create, update, remove, changePage }
})
