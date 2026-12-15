// Only handle clicks on locally generated alerts. Leave all network traffic
// and market polling to the open page. Keep wallet addresses out of URLs.
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const home=new URL('./',self.location.href);
    const tabs=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const tab of tabs){
      const page=new URL(tab.url);
      if(page.origin!==home.origin || ![home.pathname,home.pathname+'index.html'].includes(page.pathname))continue;
      try{
        await tab.focus();
        tab.postMessage({type:'capflare:activity'});
        return;
      }catch{ /* The page may have closed after the notification appeared. */ }
    }
    home.hash='notifications';
    await self.clients.openWindow(home.href);
  })());
});
