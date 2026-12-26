import { createRouter, createWebHashHistory } from 'vue-router'
import LibraryView from '../views/LibraryView.vue'
import CreateWizardView from '../views/CreateWizardView.vue'
import WorkbenchView from '../views/WorkbenchView.vue'
import SettingsView from '../views/SettingsView.vue'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'library', component: LibraryView },
    { path: '/create', name: 'create', component: CreateWizardView },
    { path: '/world/:id', name: 'workbench', component: WorkbenchView, props: true },
    { path: '/settings', name: 'settings', component: SettingsView }
  ]
})
