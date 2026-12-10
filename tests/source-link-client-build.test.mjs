import test from "node:test";import assert from "node:assert/strict";import fs from "node:fs";import os from "node:os";import path from "node:path";import {execFileSync} from "node:child_process";
test("source-linked client builds preserve an unchanged mtime/inode and swap changed output without truncating an existing reader",t=>{
  const d=fs.mkdtempSync(path.join(os.tmpdir(),"board-bundle-"));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
  const file=path.join(d,"client.js"), source=path.join(d,"client/main.js");fs.mkdirSync(path.dirname(source));
  for(const p of ["scripts/build-client.mjs","server/i18n.mjs","locales/en.mjs"]){const target=path.join(d,p);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(new URL("../"+p,import.meta.url),target);}
  const run=(...args)=>execFileSync(process.execPath,["scripts/build-client.mjs",...args],{cwd:d});
  fs.writeFileSync(source,"    /* include:locale */\n// version A\n");run();
  const timestamp=new Date(2001,0,2);fs.utimesSync(file,timestamp,timestamp);if(process.platform!=="win32")fs.chmodSync(file,0o640);
  const first=fs.statSync(file,{bigint:true});run();run("--check");const again=fs.statSync(file,{bigint:true});
  assert.equal(again.mtimeNs,first.mtimeNs);assert.equal(again.ino,first.ino);
  const reader=fs.openSync(file,"r");
  try {fs.writeFileSync(source,"    /* include:locale */\n// version B\n");run();
    assert.match(fs.readFileSync(reader,"utf8"),/version A\n$/);assert.match(fs.readFileSync(file,"utf8"),/version B\n$/);
    if(process.platform!=="win32")assert.equal(fs.statSync(file).mode&0o777,0o640);
  } finally {fs.closeSync(reader);}
  assert.deepEqual(fs.readdirSync(d).filter(n=>n.endsWith(".tmp")),[]);
});