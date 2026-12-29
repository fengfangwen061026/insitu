import { createApp } from 'vue'
import { initPlatformDocumentAttr } from './utils/platform'
import App from './App.vue'
import './styles/main.css'
import './styles/motion.css'
import './stores/preferences'

initPlatformDocumentAttr()
createApp(App).mount('#app')
