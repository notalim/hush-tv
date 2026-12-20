// bundles service/ into one file, dist/service.js: tizenbrew fetches only the serviceFile from jsdelivr
// and runs it in a vm context whose require resolves node built-ins only. target node 12, the oldest
// service runtime on tvs from 2021 on (tizen 6.0)
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
// the page states the version it expects from the service; the two ship together
const page = readFileSync(new URL('../app/app.js', import.meta.url), 'utf8');
if (!page.includes(`PAGE_VERSION = '${version}'`)) throw new Error(`app/app.js PAGE_VERSION is not ${version}`);

await build({
  entryPoints: ['service/index.js'],
  outfile: 'dist/service.js',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node12',
  legalComments: 'inline',
  define: { __HUSH_TV_VERSION__: JSON.stringify(version) },
  banner: { js: '// hush-tv service, built from github.com/notalim/hush-tv (GPL-3.0). see service/ for the source' },
  // names this file in stack traces when tizenbrew runs it with vm.runInContext, so the guard can tell
  // this service's errors from its neighbours' (service/guard.js)
  footer: { js: '//# sourceURL=hush-tv/dist/service.js' },
});
console.log('built dist/service.js ' + version);
