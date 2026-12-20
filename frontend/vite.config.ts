import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

// Dev only: proxy what nginx proxies in production.
//   PROXMOX_URL=https://pve.lab:8006 BACKEND_URL=http://localhost:3000 npm run dev
export default defineConfig(({ mode }) => {
  const env = { ...process.env, ...loadEnv(mode, process.cwd(), '') }
  const pve = { target: env.PROXMOX_URL || 'https://localhost:8006', changeOrigin: true, secure: false, ws: true }
  return {
    plugins: [react()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 5173,
      strictPort: true,
      proxy: {
        '^/(api2|pve2|pwt|novnc|xtermjs)': pve,
        '/__console__': { ...pve, rewrite: (p: string) => p.replace(/^\/__console__/, '/') },
        '/api/': { target: env.BACKEND_URL || 'http://localhost:3000', changeOrigin: true, ws: true },
      },
    },
    build: {
      outDir: 'dist',
      sourcemap: false,
      minify: 'terser',
      rollupOptions: {
        output: {
          manualChunks: {
            'vendor-react': ['react', 'react-dom', 'react-router-dom'],
            'vendor-ui': ['@radix-ui/react-slot', '@radix-ui/react-dialog', '@radix-ui/react-dropdown-menu'],
            'vendor-utils': ['axios', 'zustand', '@tanstack/react-query'],
          },
        },
      },
      chunkSizeWarningLimit: 1000,
    },
  }
})

