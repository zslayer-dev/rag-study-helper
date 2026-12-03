import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// base: './' — 상대 경로로 빌드해서 저장소 이름이 정해지기 전에도 GitHub Pages 하위 경로에서 동작하게 한다.
export default defineConfig({
  base: './',
  plugins: [react()],
})
