const paths = {
  compass:'<circle cx="12" cy="12" r="9.5"/><path d="m16.5 7.5-2.9 6.1-6.1 2.9 2.9-6.1z"/>',
  fit:'<path d="M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5"/>',
  candles:'<path d="M7 2v5m0 9v5M17 3v2m0 8v9"/><rect x="4" y="7" width="6" height="9" rx="1"/><rect x="14" y="5" width="6" height="8" rx="1"/>',
  chart:'<path d="M4 3v17h17M7 14l4-5 4 3 6-8"/>',
  eye:'<path d="M2 12Q12 -4 22 12Q12 28 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  monitor:'<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',

  wallet:'<path d="M20 7H5a2 2 0 0 1-.5-4H18v4M3 5v14a2 2 0 0 0 2 2h15V7M21 12h-5a2 2 0 0 0 0 4h5z"/>',
  shield:'<path d="m12 2 8 3v6q0 7-8 11-8-4-8-11V5zM12 7v5m0 3v.1"/>',
  search:'<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  radar:'<path d="M21.7 10a10 10 0 1 1-7.6-7.8M18 12a6 6 0 1 1-6-6m0 6L21 3"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/>',
  star:'<path d="m12 2.6 3 6.1 6.7 1-4.85 4.7L18 21.1l-6-3.2-6 3.2 1.15-6.7L2.3 9.7l6.7-1Z"/>',
  history:'<path d="M3 4v5h5M3.6 8.7a9 9 0 1 1-.3 6M12 7v5l3.5 2"/>',
  bell:'<path d="M18.5 9a6.5 6.5 0 1 0-13 0c0 4-1.5 6-2.4 7.5-.3.6 0 1.5 1 1.5H20c1 0 1.3-.9 1-1.5C20 15 18.5 13 18.5 9ZM10 21q2 2 4 0"/>',
  download:'<path d="M12 3v12m-5-5 5 5 5-5M4 14v5a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5"/>',
  refresh:'<path d="M21 4v6h-6M3 20v-6h6M20.6 9A9 9 0 0 0 4 8M3.4 15A9 9 0 0 0 20 16"/>',
  info:'<circle cx="12" cy="12" r="9.4"/><path d="M12 11v5m0-9v.25"/>',
  bolt:'<path fill="currentColor" d="m13.6 2-10 12H11l-.7 8 10-12.3H13z"/>',
  volume:'<path d="M3 14v3m4-8v10m5-15v16m5-10v7m4-10v8" stroke-width="2.5"/>',
  trend:'<path d="m2 17 7-7 4 4 9-9m-7 0h7v7" stroke-width="2.3"/>',
  outward:'<path d="M5 19 19 5M6 5h13v13"/>',
  arrow:'<path d="M5 12h14m-7-7 7 7-7 7"/>',
  drop:'<path d="m6 9 6 6 6-6"/>',right:'<path d="m9 6 6 6-6 6"/>',
  down:'<path d="M12 4v16M6 14l6 6 6-6"/>',sort:'<path d="m8 8 4-4 4 4m-8 8 4 4 4-4"/>',
  sliders:'<path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>',
  grid:'<rect x="3" y="3" width="7" height="7" rx="1.2"/><rect x="14" y="3" width="7" height="7" rx="1.2"/><rect x="3" y="14" width="7" height="7" rx="1.2"/><rect x="14" y="14" width="7" height="7" rx="1.2"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l3 2"/>',
  copy:'<rect x="8.5" y="8.5" width="12" height="12" rx="2.5"/><path d="M14.5 5V4.5A1.5 1.5 0 0 0 13 3H5a2 2 0 0 0-2 2v8a1.5 1.5 0 0 0 1.5 1.5H5"/>',
  check:'<path d="m4 13 5 5L20 6"/>',close:'<path d="m5 5 14 14M5 19 19 5"/>',
  warning:'<path d="M10.4 4a1.8 1.8 0 0 1 3.2 0L22 18a1.8 1.8 0 0 1-1.6 2.7H3.6A1.8 1.8 0 0 1 2 18ZM12 9v4m0 3v.2"/>',
  layers:'<path d="m12 2 10 5-10 5L2 7 12 2zm-10 10 10 5 10-5M2 17l10 5 10-5"/>',
  flame:'<path d="M12 22c8.5 0 11.6-9.1 5-16 0 4-2.5 4.7-2.5 4.7S16 5 9 2c1.5 7-5.5 7-5.5 13 0 3.8 3.5 7 8.5 7Z"/>',
  pulse:'<path d="M2 12h5l3-9 4 18 3-9h5"/>'
};
export const icon = (key, size=18) => '<svg class="i '+key+'" aria-hidden="true" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none">'+paths[key]+'</svg>';
export const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const chainName = x => ({solana:'Solana',bsc:'BNB Chain',base:'Base',ethereum:'Ethereum',polygon:'Polygon',arbitrum:'Arbitrum'}[x] || x[0].toUpperCase()+x.slice(1));
export const network = chain => '<span title="'+esc(chainName(chain))+'" class="chain '+esc(chain)+'">'+({
  solana:'<svg viewBox="0 0 24 24"><path fill="#5af6cc" d="M6 4h16l-4 4H2z"/><path fill="#7f94fc" d="M2 10h16l4 4H6z"/><path fill="#c859ff" d="M6 16h16l-4 4H2z"/></svg>',
  ethereum:'<svg viewBox="0 0 24 24" fill="white"><path d="M12 1 5 13l7 4 7-4zM5 14l7 9 7-9-7 4z"/></svg>',
  bsc:'<svg viewBox="0 0 24 24" fill="#ffc52e"><path d="m12 1 7 7-3 3-4-4-4 4-3-3zM1 12l3-3 3 3-3 3zm8 0 3-3 3 3-3 3zm8 0 3-3 3 3-3 3zM5 16l3-3 4 4 4-4 3 3-7 7z"/></svg>',
  base:'<svg viewBox="0 0 24 24" fill="white"><path d="M2 11a10 10 0 1 1 0 2h12v-2z"/></svg>'
}[chain] || esc(chain.slice(0,1).toUpperCase()))+'</span>';
export function avatar(t) {
  const image = t.image ? '<img src="'+esc(t.image)+'" alt="" referrerpolicy="no-referrer" loading="lazy">' : '';
  return '<span class="avatar"><span>'+esc(Array.from(t.symbol)[0]?.toUpperCase())+'</span>'+image+network(t.chain)+'</span>';
}
export const fmt = (n, digits=1) => n.toLocaleString('en-US', {maximumFractionDigits:digits});
export function money(n) {
  if (n == null) return '—';
  const [unit,suffix] = n >= 1e9 ? [1e9,'B'] : n >= 1e6 ? [1e6,'M'] : n >= 1e3 ? [1e3,'K'] : [1,''];
  return '$'+fmt(n/unit, unit===1e6 ? 2 : unit===1 ? (n<10?2:0) : 1)+suffix;
}
export const price = n => n == null ? '—' : '$'+n.toLocaleString('en-US',{maximumSignificantDigits:5});
export const factor = n => n == null ? '—' : fmt(n)+'×';
export const pct = n => n == null ? '—' : (n>0?'+':'') + fmt(n, Math.abs(n)<1?2:1) + '%';
export const percent = n => '<span class="'+(n>0?'up':n<0?'negative':'muted')+'">'+pct(n)+'</span>';
export const ageText = ms => ms==null?'—':ms<60_000?'<1m':ms<3600_000?Math.floor(ms/60_000)+'m':ms<86400_000?Math.floor(ms/3600_000)+'h':Math.floor(ms/86400_000)+'d';
export const short = address => esc(address.slice(0,6))+'…'+esc(address.slice(-7));
export const dateTime = time => new Date(time).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
export const copy = t => '<button class="copybtn" title="Copy token address" aria-label="Copy address for '+esc(t.symbol)+'" data-copy="'+esc(t.address)+'">'+icon('copy',14)+'</button>';
export const scoreBadge = n => '<span class="score '+(n>=70?'high':n>=45?'mid':'')+'"><strong>'+n+'</strong><span class="gauge"><span style="width:'+n+'%"></span></span></span>';
