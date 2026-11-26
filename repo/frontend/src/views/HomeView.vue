<script setup lang="ts">
import { Delete, Edit, Refresh } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { onMounted, reactive, ref } from 'vue'
import ItemForm from '../components/ItemForm.vue'
import type { Item } from '../api/items'
import { useItemsStore } from '../stores/items'

const store = useItemsStore()
const editing = ref<Item | null>(null)
const saving = ref(false)
const editForm = reactive({ name: '', description: '' })

onMounted(async () => {
  try {
    await store.load()
  } catch {
    ElMessage.error(store.error)
  }
})

function startEdit(item: Item): void {
  editing.value = item
  editForm.name = item.name
  editForm.description = item.description ?? ''
}

async function saveEdit(): Promise<void> {
  if (!editing.value || !editForm.name.trim()) return
  saving.value = true
  try {
    await store.update(editing.value.id, {
      name: editForm.name.trim(),
      description: editForm.description.trim() || null,
    })
    editing.value = null
    ElMessage.success('条目已更新')
  } catch (cause) {
    ElMessage.error(cause instanceof Error ? cause.message : '更新失败')
  } finally {
    saving.value = false
  }
}

async function remove(item: Item): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除「${item.name}」吗？此操作无法撤销。`, '删除条目', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning',
    })
    await store.remove(item.id)
    ElMessage.success('条目已删除')
  } catch (cause) {
    if (cause instanceof Error) ElMessage.error(cause.message)
  }
}

async function refresh(): Promise<void> {
  try {
    await store.load()
  } catch {
    ElMessage.error(store.error)
  }
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(value))
}
</script>

<template>
  <main class="workspace">
    <header class="topbar">
      <a class="brand" href="/" aria-label="条目工作台首页">
        <span class="brand-mark">I</span>
        <span>ITEMS<span class="brand-sub">工作台</span></span>
      </a>
      <div class="connection" :class="{ online: store.health?.status === 'ok' }">
        <span class="status-dot" />
        {{ store.health?.status === 'ok' ? '服务运行正常' : '正在连接服务' }}
      </div>
    </header>

    <section class="intro">
      <p class="eyebrow">你的个人记录空间</p>
      <h1>把要做的事，<br>放回秩序里。</h1>
      <p class="intro-copy">简单记录，随时更新。<br>专注于当下真正重要的事。</p>
    </section>

    <div class="content-grid">
      <ItemForm />
      <section class="list-panel" aria-labelledby="list-title">
        <div class="list-heading">
          <div class="section-heading">
            <div>
              <h2 id="list-title">全部条目 <span class="count">{{ store.total }}</span></h2>
              <p>最新添加的内容排在最前面。</p>
            </div>
          </div>
          <el-button class="refresh-button" :icon="Refresh" circle aria-label="刷新条目" :loading="store.loading" @click="refresh" />
        </div>

        <el-alert v-if="store.error" :title="store.error" type="error" show-icon :closable="false" />
        <div v-if="store.loading" class="item-list" aria-label="正在加载">
          <el-skeleton v-for="n in 3" :key="n" :rows="2" animated class="item-skeleton" />
        </div>
        <el-empty v-else-if="store.empty && !store.error" description="这里还很安静，添加第一个条目吧。" :image-size="90" />
        <div v-else class="item-list">
          <article v-for="item in store.items" :key="item.id" class="item-card">
            <div class="item-copy">
              <h3>{{ item.name }}</h3>
              <p>{{ item.description || '暂无描述' }}</p>
              <time :datetime="item.created_at">{{ formatDate(item.created_at) }}</time>
            </div>
            <div class="item-actions">
              <el-button :icon="Edit" circle aria-label="编辑条目" @click="startEdit(item)" />
              <el-button :icon="Delete" circle aria-label="删除条目" @click="remove(item)" />
            </div>
          </article>
        </div>
        <el-pagination v-if="store.total > store.pageSize" v-model:current-page="store.page" :page-size="store.pageSize" :total="store.total" layout="prev, pager, next" @current-change="store.changePage" />
      </section>
    </div>

    <footer><span>LESS NOISE. MORE CLARITY.</span><span>FastAPI · Vue 3</span></footer>

    <el-dialog :model-value="editing !== null" title="编辑条目" width="min(480px, 92vw)" @close="editing = null">
      <el-form label-position="top" @submit.prevent="saveEdit">
        <el-form-item label="名称" required><el-input v-model="editForm.name" maxlength="120" /></el-form-item>
        <el-form-item label="描述"><el-input v-model="editForm.description" type="textarea" :rows="4" maxlength="2000" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editing = null">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="!editForm.name.trim()" @click="saveEdit">保存修改</el-button>
      </template>
    </el-dialog>
  </main>
</template>
