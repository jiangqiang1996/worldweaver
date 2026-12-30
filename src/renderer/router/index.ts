import { createRouter, createWebHashHistory } from 'vue-router'
import LibraryView from '../views/LibraryView.vue'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'library', component: LibraryView },
    { path: '/create', name: 'create', component: () => import('../views/CreateWizardView.vue') },
    { path: '/world/:id', name: 'workbench', component: () => import('../views/WorkbenchView.vue'), props: true },
    { path: '/settings', name: 'settings', component: () => import('../views/SettingsView.vue') }
  ]
})
