import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
export function plainDirectory(root,dir){
 const relative=path.relative(root,dir);if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw Error('COMMERCE_PATH_OUTSIDE_PROFILE');
 let cursor=root;for(const part of ['.',...relative.split(path.sep).filter(Boolean)]){cursor=part==='.'?cursor:path.join(cursor,part);if(fs.existsSync(cursor)){if(fs.lstatSync(cursor).isSymbolicLink()||!fs.statSync(cursor).isDirectory())throw Error('COMMERCE_LINK_DENIED');}else fs.mkdirSync(cursor,{mode:0o700});}return dir;
}
export function commerceDirectory(kind,home=process.env.DSH_HOME){
 const root=fs.realpathSync(home??os.homedir()),dir=home?path.join(root,'naumi','commerce',kind):path.join(root,'AppData','Local','Naumi','commerce',kind);return plainDirectory(root,dir);
}
