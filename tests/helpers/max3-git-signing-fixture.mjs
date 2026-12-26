import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// A disposable SSH signing identity, outside the fixture repository.
// Never reads or changes a user's keys or global Git configuration.
export async function makeFixtureSigner(root, repo, name='fixture-signing') {
  const key=path.join(root,name);
  const run=(program,...args)=>execFileSync(program,args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  run('ssh-keygen','-q','-t','ed25519','-N','','-f',key);
  const fingerprint=run('ssh-keygen','-E','sha256','-lf',key+'.pub').split(' ')[1];
  const allowed=path.join(root,name+'-allowed-signers');
  await writeFile(allowed,'max3@localhost '+(await readFile(key+'.pub','utf8')).trim()+'\n');
  for(const [k,v] of [['gpg.format','ssh'],['user.signingkey',key],['gpg.ssh.allowedSignersFile',allowed],
    ['max3.signerFingerprint',fingerprint],['commit.gpgsign','false']])
    run('git','-C',repo,'config','--local',k,v);
  return {key,fingerprint,allowed};
}
