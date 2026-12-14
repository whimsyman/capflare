import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {detectBuild,downloadOptions,downloadURLs} from '../web/downloads.js';

const mac={
  platform:'MacIntel',maxTouchPoints:0,
  userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15'
};
const hints=(platform,architecture,bitness='64')=>({
  platform,mobile:false,getHighEntropyValues:async()=>({architecture,bitness})
});

test('the common Mac user agent is ambiguous, explicit CPU hints take priority',async()=>{
  assert.equal(await detectBuild(mac),'mac-universal');
  assert.equal(await detectBuild({platform:'MacIntel'}),'mac-universal');
  assert.equal(await detectBuild({userAgent:mac.userAgent}),'mac-universal');
  for(const [architecture,expected] of [['arm','mac-arm64'],['arm64','mac-arm64'],
    ['x86','mac-x64'],['x86_64','mac-x64'],['','mac-universal']]){
    const fields=[];
    const data={platform:'macOS',getHighEntropyValues:async keys=>{
      fields.push(...keys);
      return {architecture,bitness:'64'};
    }};
    assert.equal(await detectBuild({...mac,userAgentData:data}),expected);
    assert.deepEqual(fields,['architecture','bitness']);
  }
});

test('unavailable, blocked and stalled hints still yield a Mac download',async()=>{
  for(const getHighEntropyValues of [
    ()=>{throw new Error('blocked');},
    async()=>{throw new Error('denied');},
    ()=>new Promise(()=>{})
  ]){
    assert.equal(await detectBuild({...mac,userAgentData:{getHighEntropyValues}}),'mac-universal');
  }
});

test('mobile, iPad desktop mode, ChromeOS and unknown platforms get a manual selection',async()=>{
  for(const nav of [null,{}, {...mac,maxTouchPoints:5},{...mac,userAgentData:{mobile:true}},
    {platform:'iPad'}, {userAgent:'iPhone; CPU iPhone OS like Mac OS X'},
    {platform:'Linux x86_64',userAgent:'Linux; Android 14'},
    {platform:'Linux x86_64',userAgent:'X11; CrOS x86_64'},
    {userAgentData:hints('Chrome OS','x86')},{platform:'FreeBSD amd64'},
    {platform:'Linux i686'}, {userAgentData:hints('Linux','arm','32')}]) {
    assert.equal(await detectBuild(nav),null);
  }
});

test('Windows and Linux recommendations distinguish supported desktop architectures',async()=>{
  assert.equal(await detectBuild({platform:'Win32',userAgent:'Windows NT 10.0; Win64; x64'}),'win-x64');
  assert.equal(await detectBuild({userAgentData:hints('Windows','x86')}),'win-x64');
  assert.equal(await detectBuild({platform:'Linux x86_64'}),'linux-x64');
  assert.equal(await detectBuild({userAgent:'X11; Linux aarch64'}),'linux-arm64');
  assert.equal(await detectBuild({platform:'Linux x86_64',userAgentData:hints('Linux','arm')}),'linux-arm64');
  assert.equal(await detectBuild({userAgentData:hints('Windows','arm')}),null);
});

test('every dialog offers each release file once and only promotes a known build',()=>{
  const manifest=file=>JSON.parse(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
  const {version}=manifest('desktop/package.json');
  const lock=manifest('desktop/package-lock.json');
  assert.equal(lock.version,version);
  assert.equal(lock.packages[''].version,version);
  assert.equal(manifest('package.json').version,version);
  const base=`https://github.com/whimsyman/capflare/releases/download/v${version}/`;
  const files=['Capflare-macOS-arm64.dmg','Capflare-macOS-x64.dmg','Capflare-macOS-universal.dmg',
    'Capflare-Linux-arm64.AppImage','Capflare-Linux-x86_64.AppImage','Capflare-Windows-x64.exe','SHA256SUMS.txt'];
  for(const id of [...Object.keys(downloadURLs),null,'__proto__','<script>alert(1)</script>']){
    const html=downloadOptions(id);
    const links=[...html.matchAll(/href="([^"]+)"/g)].map(m=>m[1]);
    assert.deepEqual([...links].sort(),files.map(file=>base+file).sort());
    assert.doesNotMatch(html,/<script|__proto__/);
    assert.match(html,/not been notarized/);
    assert.ok(html.includes(`Version ${version} · SHA-256 checksums`));
    assert.equal((html.match(/rel="noopener noreferrer"/g)||[]).length,files.length);
    const known=Object.hasOwn(downloadURLs,id);
    assert.equal((html.match(/btn primary/g)||[]).length,known?1:0);
    if(known)assert.equal(links[0],downloadURLs[id]);
  }
});
