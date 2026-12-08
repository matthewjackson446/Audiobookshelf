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
    { path: '/library/:libraryId/narrators', name: 'narrators', component: () => import('./views/NarratorsView.vue'), props: true },
    { path: '/library/:libraryId/latest', name: 'latest', component: () => import('./views/LatestView.vue'), props: true },
    { path: '/library/:libraryId/collections', name: 'collections', component: () => import('./views/CollectionsView.vue'), props: (r) => ({ libraryId: r.params.libraryId, kind: 'collections' }) },
    { path: '/library/:libraryId/collections/:id', name: 'collection', component: () => import('./views/CollectionView.vue'), props: (r) => ({ ...r.params, kind: 'collection' }) },
    { path: '/library/:libraryId/playlists', name: 'playlists', component: () => import('./views/CollectionsView.vue'), props: (r) => ({ libraryId: r.params.libraryId, kind: 'playlists' }) },
    { path: '/library/:libraryId/playlists/:id', name: 'playlist', component: () => import('./views/CollectionView.vue'), props: (r) => ({ ...r.params, kind: 'playlist' }) },
    { path: '/downloads', name: 'downloads', component: () => import('./views/DownloadsView.vue') },
    { path: '/you', name: 'you', component: () => import('./views/YouView.vue') },
    { path: '/author/:id', name: 'author', component: () => import('./views/AuthorView.vue'), props: true },
    { path: '/read/:id', name: 'reader', component: () => import('./views/ReaderView.vue'), props: true },
    { path: '/item/:id', name: 'item', component: () => import('./views/ItemView.vue'), props: true },
    { path: '/search', name: 'search', component: () => import('./views/SearchView.vue') },
    {
      path: '/admin',
      component: () => import('./views/admin/AdminView.vue'),
      meta: { admin: true },
      children: [
        { path: '', redirect: { name: 'admin-users' } },
        { path: 'users', name: 'admin-users', component: () => import('./views/admin/UsersView.vue') },
        { path: 'libraries', name: 'admin-libraries', component: () => import('./views/admin/LibrariesView.vue') },
        { path: 'server', name: 'admin-server', component: () => import('./views/admin/ServerView.vue') },
        { path: 'backups', name: 'admin-backups', component: () => import('./views/admin/BackupsView.vue') },
        { path: 'logs', name: 'admin-logs', component: () => import('./views/admin/LogsView.vue') },
        { path: 'sessions', name: 'admin-sessions', component: () => import('./views/admin/SessionsView.vue') },
        { path: 'api-keys', name: 'admin-api-keys', component: () => import('./views/admin/ApiKeysView.vue') },
        { path: 'notifications', name: 'admin-notifications', component: () => import('./views/admin/NotificationsView.vue') },
        { path: 'email', name: 'admin-email', component: () => import('./views/admin/EmailView.vue') },
        { path: 'authentication', name: 'admin-auth', component: () => import('./views/admin/AuthView.vue') },
        { path: 'feeds', name: 'admin-feeds', component: () => import('./views/admin/FeedsView.vue') },
        { path: 'metadata', name: 'admin-metadata', component: () => import('./views/admin/MetadataView.vue') },
        { path: 'stats', name: 'admin-stats', component: () => import('./views/admin/StatsView.vue') },
        { path: 'review', name: 'admin-review', component: () => import('./views/admin/ReviewView.vue') }
      ]
    },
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
  if (to.matched.some((r) => r.meta.admin) && !auth.isAdmin) return { name: 'home' }
})
