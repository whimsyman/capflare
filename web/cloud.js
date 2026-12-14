// The public endpoint only exposes market-derived data. No device settings or
// personally followed addresses leave the client for the collector.
export const endpoint = 'https://ktxtutnhtgagjdiuooed.supabase.co/functions/v1/capflare-scan';
export async function getReport() {
  const r=await fetch(endpoint,{cache:'no-store',signal:AbortSignal.timeout(6500),credentials:'omit',referrerPolicy:'no-referrer'});
  if(!r.ok) throw new Error('Collector unavailable');
  const report=await r.json();
  if(report.version!==2||!report.asOf||!Array.isArray(report.signals)) throw new Error('Invalid report');
  return report;
}
export async function archive(id) {
  try {
    const r=await fetch(endpoint+'?asset='+encodeURIComponent(id),{cache:'no-store',signal:AbortSignal.timeout(6500),credentials:'omit',referrerPolicy:'no-referrer'});
    if (!r.ok) return [];
    const data=await r.json();
    if(data.asset!==id||!Array.isArray(data.points)) return [];
    return data.points.flatMap(row=>{
      if(!Array.isArray(row))return [];
      const [time,price,cap,pairAddress,source]=row;
      if(!Number.isSafeInteger(time)||!Number.isFinite(price)||price<=0)return [];
      const point={id,time,price,cap:Number.isFinite(cap)&&cap>0?cap:null};
      if(pairAddress==null && source==null)return [point];
      if(!['DEX Screener','GeckoTerminal','Jupiter'].includes(source))return [];
      if(pairAddress!==null && !/^[\w-]{12,128}$/.test(pairAddress))return [];
      return [{...point,pairAddress,source}];
    });
  } catch {return [];}
}
