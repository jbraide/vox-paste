import { createRoot } from 'react-dom/client'
import Overlay from './Overlay'
import '../overlay.css'

const container = document.getElementById('root')
if (!container) {
  throw new Error('Overlay root element is missing.')
}

// Avoid StrictMode double effects here: recording starts a real microphone stream.
createRoot(container).render(<Overlay />)
