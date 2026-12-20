import {readdir} from 'node:fs/promises'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
const root=fileURLToPath(new URL('../../',import.meta.url))
let count=0
async function check(directory){for(const entry of await readdir(join(root,directory),{withFileTypes:true})){if(entry.name==='.data')continue;const path=join(directory,entry.name);if(entry.isDirectory())await check(path);else if(/\.(mjs|js)$/.test(path)){const result=spawnSync(process.execPath,['--check',join(root,path)],{encoding:'utf8',windowsHide:true});if(result.status!==0){process.stderr.write(result.stderr);process.exit(result.status||1)}count++}}}
for(const path of ['dist','backend/src','backend/scripts'])await check(path)
console.log(`Syntax checked: ${count} JavaScript modules`)
