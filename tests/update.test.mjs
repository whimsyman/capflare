import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cp,mkdtemp,readFile,readdir,rm,appendFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {buildPages} from '../scripts/build-pages.mjs';
import {watchForUpdates} from '../web/update.js';

test('checked-in Pages files match the current source and desktop release',async()=>{
  const result=await buildPages(undefined,true);
  const pkg=JSON.parse(await readFile(new URL('../desktop/package.json',import.meta.url),'utf8'));
  assert.equal(result.version,pkg.version);
});

test('a release pins the complete module graph, styles, icon and font with a matching CSP',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'capflare-release-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await cp(new URL('../web/',import.meta.url),dir,{recursive:true});
  const manifest=await buildPages(dir);
  const {version,build,importMapHash}=manifest;
  const read=name=>readFile(join(dir,name),'utf8');
  const html=await read('index.html');
  const raw=html.match(/<script type="importmap">([^<]+)<\/script>/)[1];
  const {imports}=JSON.parse(raw);
  const modules=(await readdir(dir)).filter(name=>name.endsWith('.js')).sort();
  assert.deepEqual(Object.keys(imports).sort(),modules.map(name=>'./'+name));
  for(const name of modules)assert.equal(imports['./'+name],'./'+name+'?v='+build);
  assert.equal(importMapHash,'sha256-'+createHash('sha256').update(raw).digest('base64'));
  assert.ok(html.includes("script-src 'self' '"+importMapHash+"'"));
  assert.ok(html.indexOf('type="importmap"')<html.indexOf('type="module"'));
  assert.ok(html.includes('v'+version+' · '+build.slice(0,8)));
  assert.equal((html.match(/type="importmap"/g)||[]).length,1);
  for(const [,path] of html.matchAll(/(?:src|href)="(\.\/[^"]+)"/g))assert.ok(path.endsWith('?v='+build),path);
  assert.ok((await read('style.css')).includes('inter.woff2?v='+build));
  assert.deepEqual(JSON.parse(await read('release.json')),manifest);
  assert.deepEqual(await buildPages(dir,true),manifest);
  assert.deepEqual(await buildPages(dir),manifest);
  assert.equal(await read('index.html'),html);
  await appendFile(join(dir,'signals.js'),'\n// changed leaf\n');
  await assert.rejects(buildPages(dir,true),/Outdated/);
  const next=await buildPages(dir);
  assert.notEqual(next.build,build);
  assert.notEqual(next.importMapHash,importMapHash);
  assert.ok(!(await read('index.html')).includes(importMapHash));
  assert.deepEqual(await buildPages(dir,true),next);
});

const current='1234567890abcdef',latest='fedcba0987654321';
function preview(href='https://example.invalid/capflare/?lang=en#scanner'){
  const banners=[],requests=[];
  const doc={
    hidden:false,addEventListener(){},removeEventListener(){},
    getElementById:()=>banners[0],
    querySelector:s=>s==='main'?{prepend:node=>banners.push(node)}:{content:current,dataset:{created:'1000'}},
    createElement:tag=>({tag,setAttribute(){},append(...children){this.children=children;},
      remove(){banners.splice(banners.indexOf(this),1);}})
  };
  return {document:doc,location:new URL(href),banners,requests,
    addEventListener(){},removeEventListener(){},clearInterval(){},setInterval(fn){this.poll=fn;return 1;},
    release:{build:latest,createdAt:2000},
    async fetch(url,options){
      requests.push({url,options});
      if(!this.release)throw new Error('offline');
      return Response.json(this.release);
    }};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('a newer release offers an optional refresh and keeps the selected page',async t=>{
  const win=preview();
  const clock=t.mock.method(Date,'now',()=>100_000);
  const stop=watchForUpdates(win);
  await settle();
  assert.equal(win.requests.length,1);
  assert.equal(win.requests[0].url.pathname,'/capflare/release.json');
  assert.equal(win.requests[0].options.cache,'no-store');
  assert.equal(win.banners.length,1);
  const [,reload,later]=win.banners[0].children;
  assert.equal(win.location.hash,'#scanner');
  win.location.hash='#wallets';
  reload.onclick();
  assert.equal(reload.href,'https://example.invalid/capflare/?lang=en&capflare-build='+latest+'#wallets');
  later.onclick();
  clock.mock.mockImplementation(()=>500_000);
  await win.poll();
  assert.equal(win.banners.length,0);
  assert.notEqual(win.requests[0].url.href,win.requests[1].url.href);
  stop();
});

test('local, desktop and hidden pages skip polling. Old, invalid or offline releases stay silent',async()=>{
  for(const href of ['http://localhost:4173','https://127.0.0.1','capflare://app/index.html']){
    const win=preview(href);
    assert.equal(watchForUpdates(win),undefined);
    assert.equal(win.requests.length,0);
  }
  const hidden=preview();
  hidden.document.hidden=true;
  watchForUpdates(hidden);
  assert.equal(hidden.requests.length,0);
  for(const release of [null,{build:current,createdAt:5000},{build:latest,createdAt:500},
    {build:'https://untrusted.invalid',createdAt:2000}]){
    const win=preview();
    win.release=release;
    watchForUpdates(win);
    await settle();
    assert.equal(win.banners.length,0);
  }
});
