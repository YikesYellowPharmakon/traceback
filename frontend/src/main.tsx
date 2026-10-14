import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './tokens.css'
import './style.css'
import './agent.css'

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
