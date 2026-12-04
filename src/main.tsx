import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { DealRoomPortfolio } from './DealRoomPortfolio'
import './styles/deal-room.css'
import './styles/neo.css'

const container = document.getElementById('root')
if (!container) throw new Error('Root element #root not found')

createRoot(container).render(
  <StrictMode>
    <DealRoomPortfolio />
  </StrictMode>,
)
