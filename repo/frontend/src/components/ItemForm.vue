<script setup lang="ts">
import { Plus } from '@element-plus/icons-vue'
import { reactive, ref } from 'vue'
import type { FormInstance, FormRules } from 'element-plus'
import { ElMessage } from 'element-plus'
import { useItemsStore } from '../stores/items'

const store = useItemsStore()
const formRef = ref<FormInstance>()
const submitting = ref(false)
const form = reactive({ name: '', description: '' })
const rules: FormRules = {
  name: [
    { required: true, whitespace: true, message: '请输入条目名称', trigger: 'blur' },
    { min: 1, max: 120, message: '名称最多 120 个字符', trigger: 'blur' },
  ],
  description: [{ max: 2000, message: '描述最多 2000 个字符', trigger: 'blur' }],
}

async function submit(): Promise<void> {
  if (!formRef.value || !(await formRef.value.validate().catch(() => false))) return
  submitting.value = true
  try {
    await store.create({ name: form.name.trim(), description: form.description.trim() || null })
    formRef.value.resetFields()
  } catch (cause) {
    ElMessage.error(cause instanceof Error ? cause.message : '添加失败')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <section class="create-panel" aria-labelledby="create-title">
    <div class="section-heading">
      <span class="section-index">01</span>
      <div>
        <h2 id="create-title">记录新条目</h2>
        <p>把想法放进一个清晰、可追踪的地方。</p>
      </div>
    </div>
    <el-form ref="formRef" :model="form" :rules="rules" label-position="top" @submit.prevent="submit">
      <el-form-item label="名称" prop="name">
        <el-input v-model="form.name" maxlength="120" placeholder="例如：整理本周项目进展" size="large" />
      </el-form-item>
      <el-form-item label="描述" prop="description">
        <el-input v-model="form.description" type="textarea" :rows="3" maxlength="2000" placeholder="补充一些背景（可选）" resize="none" />
      </el-form-item>
      <el-button type="primary" native-type="submit" :icon="Plus" :loading="submitting">添加条目</el-button>
    </el-form>
  </section>
</template>
