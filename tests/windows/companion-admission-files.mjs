// Hosted test staging only. Resolve the real command fixture's module graph
// before starting the isolated accounts. Never copy a checkout or node_modules.
import {registerHooks} from 'node:module';
import {relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {realpathSync} from 'node:fs';
const root=realpathSync(process.cwd());
const files=new Set(['tests/windows/companion-native-admission-worker.mjs']);
registerHooks({
  load(url,context,next){
    if(url.startsWith('file:')){
      const path=relative(root,realpathSync(fileURLToPath(url))).split(sep).join('/');
      if(!/^(?:(?:scripts|src)\/(?:[\w.-]+\/)*[\w.-]+\.m?js|tests\/(?:max3-command-fixture|helpers\/sqlite-d1)\.mjs)$/.test(path) ||
          path.split('/').includes('..')) throw new Error('MAX3_FIXTURE_UNEXPECTED_IMPORT');
      files.add(path);
    }else if(!url.startsWith('node:')) throw new Error('MAX3_FIXTURE_EXTERNAL_IMPORT');
    return next(url,context);
  }
});
await import('../max3-command-fixture.mjs');
for(const file of [...files].sort()) console.log(file);

