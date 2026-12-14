// Run once before publishing web/. No build step or network is needed on Pages.
import {createHash} from 'node:crypto';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const sha256=bytes=>createHash('sha256').update(bytes);
const cspHash=map=>'sha256-'+sha256(map).digest('base64');
const stamp=/<span id="build-stamp">[^<]*<\/span>/;
const generated=/<!-- capflare-assets -->[\s\S]*?<!-- \/capflare-assets -->\n  /;
const asset=/\b(src|href)=(["'])\.\/([\w.-]+)(?:\?v=[\w.-]+)?\2/g;
const font=/\.\/inter\.woff2(?:\?v=[\w.-]+)?/g;

// Canonicalize only the generated parts, so repeating a build is a no-op.
// Module imports stay unchanged on disk for Node tests and the cloud worker.
function sourceHTML(html) {
  const block=html.match(generated)?.[0];
  if(block) {
    const prior=block.match(/<script type="importmap">([^<]+)<\/script>/)?.[1];
    if(!prior)throw Error('Malformed generated import map');
    html=html.replace(block,'').replace(" '"+cspHash(prior)+"'",'');
  }
  if(!stamp.test(html))html=html.replace('</footer>','<span id="build-stamp"></span></footer>');
  return html.replace(stamp,'<span id="build-stamp"></span>').replace(asset,'$1=$2./$3$2');
}

export async function preparePages(dir=join(root,'web'),now=Date.now()) {
  const {version}=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
  if(!/^\d+\.\d+\.\d+$/.test(version))throw Error('Invalid release version');
  const files=(await readdir(dir)).filter(name=>/^[\w.-]+\.(js|css|html|svg|woff2)$/.test(name)).sort();
  const contents=new Map(await Promise.all(files.map(async name=>[name,await readFile(join(dir,name))])));
  if(!contents.has('update.js') || !contents.has('app.js'))throw Error('Missing entry module');
  const template=sourceHTML(contents.get('index.html').toString());
  const css=contents.get('style.css').toString().replace(font,'./inter.woff2');
  const hash=sha256(version);
  for(const [name,bytes] of contents) {
    const data=name==='index.html'?template:name==='style.css'?css:bytes;
    hash.update(JSON.stringify([name,Buffer.byteLength(data)])).update(data);
  }
  // A single key invalidates every importer, even when only a leaf changed.
  const build=hash.digest('hex').slice(0,16);
  const url=name=>'./'+name+'?v='+build;
  const imports=Object.fromEntries(files.filter(f=>f.endsWith('.js')).map(f=>['./'+f,url(f)]));
  const map=JSON.stringify({imports});
  const importMapHash=cspHash(map);
  const previous=await readFile(join(dir,'release.json'),'utf8').catch(err=>{
    if(err.code!=='ENOENT')throw err;
    return '{}';
  });
  const old=JSON.parse(previous);
  // Keep releases ordered even when the publishing machines' clocks differ.
  const priorTime=Number.isSafeInteger(old.createdAt)?old.createdAt:0;
  const createdAt=old.build===build && priorTime?priorTime:Math.max(now,priorTime+1);
  const manifest={version,build,createdAt,importMapHash};
  const block=[
    '<!-- capflare-assets -->',
    '<meta name="capflare-build" content="'+build+'" data-created="'+createdAt+'">',
    '<script type="importmap">'+map+'</script>',
    '<script type="module" src="'+url('update.js')+'"></script>',
    '<!-- /capflare-assets -->'
  ].join('\n  ');
  const html=template.replace(asset,(_,attr,q,name)=>{
    if(!contents.has(name))throw Error('Missing web asset: '+name);
    return attr+'='+q+url(name)+q;
  }).replace("script-src 'self'","script-src 'self' '"+importMapHash+"'")
    .replace('<title>',block+'\n  <title>')
    .replace(stamp,'<span id="build-stamp">v'+version+' · '+build.slice(0,8)+'</span>');
  if(!html.includes(importMapHash) || !html.includes(block) || html.indexOf(block)>html.indexOf(url('app.js'))) {
    throw Error('Could not install import map before the app module with the existing CSP');
  }
  return {manifest,files:{'index.html':html,'style.css':css.replace(font,url('inter.woff2')),
    'release.json':JSON.stringify(manifest,null,2)+'\n'}};
}

export async function buildPages(dir=join(root,'web'),check=false) {
  const {manifest,files}=await preparePages(dir);
  for(const [name,data] of Object.entries(files)) {
    const path=join(dir,name);
    if(check) {
      if(await readFile(path,'utf8')!==data)throw Error('Outdated '+name+'. Run node scripts/build-pages.mjs');
    } else await writeFile(path,data);
  }
  return manifest;
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const {version,build}=await buildPages(undefined,process.argv.includes('--check'));
  console.log('Capflare web v'+version+' · '+build);
}
