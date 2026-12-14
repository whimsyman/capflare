import {icon} from './ui.js';

const version='3.0.0';
const release=`https://github.com/whimsyman/capflare/releases/download/v${version}/`;
const builds=[
  ['mac-arm64','Mac · Apple silicon','Capflare-macOS-arm64.dmg'],
  ['mac-x64','Mac · Intel','Capflare-macOS-x64.dmg'],
  ['mac-universal','Mac · Universal','Capflare-macOS-universal.dmg'],
  ['win-x64','Windows · x64','Capflare-Windows-x64.exe'],
  ['linux-x64','Linux · x64','Capflare-Linux-x86_64.AppImage'],
  ['linux-arm64','Linux · ARM64','Capflare-Linux-arm64.AppImage']
];
export const downloadURLs=Object.freeze(Object.fromEntries(builds.map(([id,,file])=>[id,release+file])));
export const downloadLabels=Object.freeze(Object.fromEntries(builds.map(([id,label])=>[id,label])));

// Request only the two client hints needed to select a binary. A browser can
// omit them, reject the request, or leave it pending. Always offer all builds.
async function architectureHints(data) {
  if(typeof data?.getHighEntropyValues!=='function')return {};
  let timeout;
  try {
    return await Promise.race([
      data.getHighEntropyValues(['architecture','bitness']),
      new Promise(resolve=>{timeout=setTimeout(()=>resolve({}),180);})
    ]) || {};
  } catch {
    return {};
  } finally {
    clearTimeout(timeout);
  }
}

export async function detectBuild(nav=globalThis.navigator) {
  const data=nav?.userAgentData;
  const platform=String(data?.platform || nav?.platform || '');
  const ua=String(nav?.userAgent || '');
  const device=platform+' '+ua;
  if(data?.mobile || /Android|iPhone|iPad|iPod|\biOS\b|Mobile|Windows Phone|webOS|BlackBerry|Kindle|Silk\/|CrOS|Chrome\s*OS/i.test(device))return null;
  const mac=/^Mac/i.test(platform) || /Macintosh|Mac OS X/i.test(ua);
  // iPadOS in desktop mode identifies itself as a touch-capable Mac.
  if(mac && nav.maxTouchPoints>1)return null;
  const windows=/^Win/i.test(platform) || /Windows/i.test(ua);
  const linux=/Linux/i.test(device);
  if(!mac && !windows && !linux)return null;

  const {architecture,bitness}=await architectureHints(data);
  const hint=String(architecture || '').toLowerCase();
  if(String(bitness)==='32')return null;
  const arm=/^(arm|arm64|aarch64)$/.test(hint);
  const intel=/^(x86|x86_64|x64|amd64)$/.test(hint);
  if(mac) {
    // Both Intel and Apple silicon Macs can report MacIntel and Intel Mac OS X.
    if(arm)return 'mac-arm64';
    if(intel)return 'mac-x64';
    return 'mac-universal';
  }
  if(hint && !arm && !intel)return null;
  const cpu=String(nav?.platform || '')+' '+ua;
  const arm64=arm || (!hint && /\b(arm64|aarch64)\b/i.test(cpu));
  if(!hint && /\b(i[3-6]86|armv[5-8]l|riscv\w*|ppc\w*)\b/i.test(cpu))return null;
  if(windows)return arm64 ? null : 'win-x64';
  if(arm64)return 'linux-arm64';
  return intel || /\b(x86_64|amd64|x64)\b/i.test(cpu) ? 'linux-x64' : null;
}

export function downloadOptions(recommended) {
  // No browser-provided strings enter the DOM or the release URLs.
  const pick=builds.find(([id])=>id===recommended);
  const link=([id,label],primary=false)=>
    `<a class="btn${primary?' primary full':''}" href="${downloadURLs[id]}" target="_blank" rel="noopener noreferrer">${icon('download',16)}${primary?'Download for ':''}${label}</a>`;
  return `${pick?`<div class="download-pick"><h3>Recommended for this computer</h3>${link(pick,true)}</div>`:''}
    <h3>${pick?'Other downloads':'Choose a desktop download'}</h3>
    <div class="download-list">${builds.filter(row=>row!==pick).map(row=>link(row)).join('')}</div>
    <p>On a Mac, check Apple menu → About This Mac. Universal works on both Apple silicon and Intel. Open the DMG and drag Capflare to Applications.</p>
    <p>Mac builds are ad hoc signed and have not been notarized by Apple. Windows builds are unsigned. Linux builds use AppImage.</p>
    <a class="btn full" href="${release}SHA256SUMS.txt" target="_blank" rel="noopener noreferrer">Version ${version} · SHA-256 checksums ${icon('outward',15)}</a>`;
}
