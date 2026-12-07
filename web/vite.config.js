import { defineConfig } from 'vite';
import { execSync } from 'node:child_process';

// Version shown in the footer: the commit the site is built from, with
// "+" when files under web/ differ from it (uncommitted changes).
function gitVersion() {
  try {
    const git = (args) => execSync(`git ${args}`, { cwd: import.meta.dirname, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const id = git('rev-parse --short=7 HEAD');
    return git('status --porcelain --untracked-files=no -- .') ? `${id}+` : id;
  } catch {
    return 'dev';
  }
}

// Cross-origin isolation enables SharedArrayBuffer, so ProveKit can prove with
// several threads. Static hosts must send the same two headers.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

// Vite serves some internal files (e.g. the client env module imported by
// workers) without the configured headers; WebKit then refuses to load the
// proof worker. Set the headers on every dev-server response.
const isolateAll = {
  name: 'isolate-all-responses',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      for (const [k, v] of Object.entries(isolation)) res.setHeader(k, v);
      next();
    });
  },
};

export default defineConfig({
  plugins: [isolateAll],
  base: './',
  define: { __APP_VERSION__: JSON.stringify(gitVersion()) },
  server: { headers: isolation },
  preview: { headers: isolation },
  optimizeDeps: {
    exclude: ['@noir-lang/noirc_abi', '@noir-lang/acvm_js', 'zxing-wasm'],
  },
  worker: { format: 'es' },
  build: { target: 'esnext', chunkSizeWarningLimit: 20000 },
});
