import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: { host: true, port: 5173 },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      // the game, the sound test page (sounds.html) and the model viewer (models.html), tools with notes for review passes
      input: { main: 'index.html', sounds: 'sounds.html', models: 'models.html' },
    },
  },
});
