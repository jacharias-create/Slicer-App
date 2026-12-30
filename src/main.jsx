import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import './styles.css'

createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>)

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  // Self-heal stale caches after a redeploy: when a new SW takes control,
  // reload once so shell + assets + kernel all come from the same version.
  let reloading = false
  const hadController = !!navigator.serviceWorker.controller
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading || sessionStorage.getItem('sw-reloaded')) return
    reloading = true
    sessionStorage.setItem('sw-reloaded', '1')
    window.location.reload()
  })
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js')
      .then((reg) => reg.update())
      .catch(() => {})
  })
}
