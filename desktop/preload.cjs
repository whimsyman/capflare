const { contextBridge, ipcRenderer } = require('electron')

// No generic IPC channel, filesystem access or way to read the webhook back.
contextBridge.exposeInMainWorld('capflareDiscord', {
  configured: () => ipcRenderer.invoke('discord:configured'),
  save: url => ipcRenderer.invoke('discord:save', url),
  send: events => ipcRenderer.invoke('discord:send', events)
})

contextBridge.exposeInMainWorld('capflareDesktop', {
  showNotificationTarget: () => ipcRenderer.send('notification:open')
})
