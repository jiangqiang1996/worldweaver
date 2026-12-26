<template>
  <div class="cm-editor">
    <Codemirror
      v-model="draft"
      :extensions="extensions"
      :tab-size="2"
      :indent-with-tab="true"
      :autofocus="false"
      :placeholder="placeholder"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { basicSetup } from 'codemirror'
import { json } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'
import { EditorView } from '@codemirror/view'
import { Codemirror } from 'vue-codemirror'
import { useWorldStore } from '../stores/world'

const props = withDefaults(defineProps<{
  modelValue: string
  language?: 'json' | 'markdown'
  placeholder?: string
}>(), { language: 'json', placeholder: '' })
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const store = useWorldStore()
const draft = ref(props.modelValue)
watch(() => props.modelValue, (v) => { if (v !== draft.value) draft.value = v })
watch(draft, (v) => { if (v !== props.modelValue) emit('update:modelValue', v) })

const extensions = computed(() => [
  basicSetup,
  props.language === 'json' ? json() : markdown(),
  EditorView.lineWrapping,
  EditorView.darkTheme.of(store.theme === 'dark')
])
</script>
