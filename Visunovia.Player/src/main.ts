import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import { configureWebGame } from './core/webApi'

if (document.querySelector('meta[name="visunovia-web"]')) configureWebGame(document.baseURI)
createApp(App).mount('#app')
