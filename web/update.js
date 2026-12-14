// The release generator injects this standalone module and a matching meta
// tag. Local previews and the desktop app never contact the release server.
const buildId=/^[a-f0-9]{16}$/;
const interval=10*60_000;

export function watchForUpdates(win=globalThis.window) {
  const doc=win?.document;
  const stamp=doc?.querySelector('meta[name="capflare-build"]');
  const current=stamp?.content,createdAt=Number(stamp?.dataset.created);
  if(win?.location?.protocol!=='https:' || ['localhost','127.0.0.1','[::1]'].includes(win.location.hostname) ||
      !buildId.test(current) || !Number.isSafeInteger(createdAt))return;
  let lastCheck=-Infinity,checking=false,newest=createdAt;

  function offer(build) {
    const banner=doc.createElement('div');
    banner.id='release-update';
    banner.setAttribute('role','status');
    const label=doc.createElement('span');
    label.textContent='A new version of Capflare is available.';
    const reload=doc.createElement('a');
    reload.className='btn primary';
    reload.textContent='Reload';
    // Keep the selected tab and search parameters, with a fresh HTML URL.
    function updateLink() {
      const url=new URL(win.location.href);
      url.searchParams.set('capflare-build',build);
      reload.href=url.href;
    }
    updateLink();
    reload.onclick=updateLink;
    const later=doc.createElement('button');
    later.type='button';
    later.textContent='Later';
    later.onclick=()=>banner.remove();
    banner.append(label,reload,later);
    doc.getElementById('release-update')?.remove();
    doc.querySelector('main').prepend(banner);
  }

  async function check() {
    const now=Date.now();
    if(doc.hidden || checking || now-lastCheck<60_000)return;
    checking=true;
    lastCheck=now;
    try {
      const url=new URL('./release.json',win.location.href);
      url.searchParams.set('check',String(now));
      const response=await win.fetch(url,{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',
        redirect:'error',signal:AbortSignal.timeout(5000)});
      if(!response.ok)return;
      const latest=await response.json();
      if(typeof latest?.build==='string' && buildId.test(latest.build) && latest.build!==current &&
          Number.isSafeInteger(latest.createdAt) && latest.createdAt>newest) {
        newest=latest.createdAt;
        offer(latest.build);
      }
    } catch {
      // A missing or unreachable release manifest must never stop scanning.
    } finally {
      checking=false;
    }
  }
  const timer=win.setInterval(check,interval);
  doc.addEventListener('visibilitychange',check);
  win.addEventListener('pageshow',check);
  check();
  return ()=>{
    win.clearInterval(timer);
    doc.removeEventListener('visibilitychange',check);
    win.removeEventListener('pageshow',check);
  };
}

if(typeof window!=='undefined')watchForUpdates();
