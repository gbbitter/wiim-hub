import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Minimale native versie die deze webversie nodig heeft.
 * Ophogen samen met NATIVE_API in WiimHttpPlugin.java als de native code verandert.
 */
const MIN_NATIVE = 3;

/** NATIVE_API van de nieuwste APK (zelfde commit): de app biedt dan 'Update installeren' aan. */
const LATEST_NATIVE = Number(
  /NATIVE_API = (\d+);/.exec(readFileSync('android/app/src/main/java/nl/gijsbitter/wiimhub/WiimHttpPlugin.java', 'utf8'))?.[1] ?? 0,
);

const sha = process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GITHUB_SHA ?? '';
const builtAt = new Date().toISOString();
const version = sha ? sha.slice(0, 7) : `dev-${builtAt.replace(/[^0-9]/g, '').slice(0, 12)}`;

/** Schrijft dist/update.json: de lijst bestanden die de update-knop ophaalt. */
function updateManifest(): Plugin {
  let outDir = 'dist';
  return {
    name: 'draaiknop-update-manifest',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const full = join(dir, name);
          if (statSync(full).isDirectory()) walk(full);
          else files.push(relative(outDir, full).split('\\').join('/'));
        }
      };
      walk(outDir);
      // Stemmetjes van de mix haalt de WiiM van de website; de app hoeft ze niet te downloaden.
      const list = files.filter((f) => f !== 'update.json' && !f.startsWith('jingles/')).sort();
      writeFileSync(join(outDir, 'update.json'), JSON.stringify({ version, builtAt, minNative: MIN_NATIVE, latestNative: LATEST_NATIVE, files: list }, null, 2));
    },
  };
}

export default defineConfig({
  plugins: [react(), updateManifest()],
  define: {
    __WEB_VERSION__: JSON.stringify(version),
    __BUILT_AT__: JSON.stringify(builtAt),
  },
  build: { outDir: 'dist', target: 'es2022' },
});
