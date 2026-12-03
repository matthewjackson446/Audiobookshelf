import { createRouter, createWebHistory } from 'vue-router'
import { useAuth } from './stores/auth'

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/signin', name: 'login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
    { path: '/', name: 'home', component: () => import('./views/HomeView.vue') },
    { path: '/library/:libraryId', name: 'library', component: () => import('./views/LibraryView.vue'), props: true },
    { path: '/library/:libraryId/series', name: 'series-list', component: () => import('./views/SeriesListView.vue'), props: true },
    { path: '/library/:libraryId/series/:seriesId', name: 'series', component: () => import('./views/SeriesView.vue'), props: true },
    { path: '/library/:libraryId/authors', name: 'authors', component: () => import('./views/AuthorsView.vue'), props: true },
    { path: '/author/:id', name: 'author', component: () => import('./views/AuthorView.vue'), props: true },
    { path: '/item/:id', name: 'item', component: () => import('./views/ItemView.vue'), props: true },
    { path: '/search', name: 'search', component: () => import('./views/SearchView.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/' }
  ],
  scrollBehavior: (_to, _from, saved) => saved ?? { top: 0 }
})

let restored = false
router.beforeEach(async (to) => {
  const auth = useAuth()
  if (!restored) {
    restored = true
    await auth.restore()
  }
  if (!to.meta.public && !auth.isLoggedIn) return { name: 'login', query: { redirect: to.fullPath } }
  if (to.name === 'login' && auth.isLoggedIn) return { name: 'home' }
})
