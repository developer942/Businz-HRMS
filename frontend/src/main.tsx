import './utils/storageGuard'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './styles/main.css'
import './styles/apple-glass.css'
import { initGlobalKeyboardGuard } from './utils/keyboardUtils'

// Install global keyboard protection across entire HRMS application
initGlobalKeyboardGuard();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
