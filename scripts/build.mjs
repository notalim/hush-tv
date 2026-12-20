// bundles service/ into one file, dist/service.js: tizenbrew fetches only the serviceFile from jsdelivr
// and runs it in a vm context whose require resolves node built-ins only. target node 12, the oldest
// service runtime on tvs from 2021 on (tizen 6.0)
import { build } from 'esbuild';

await build({
  entryPoints: ['service/index.js'],
  outfile: 'dist/service.js',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node12',
  legalComments: 'inline',
  banner: { js: '// hush-tv service, built from github.com/notalim/hush-tv (GPL-3.0). see service/ for the source' },
});
console.log('built dist/service.js');
