import { ipcRenderer, contextBridge, webUtils } from 'electron'

// --------- Expose some API to the Renderer process ---------
contextBridge.exposeInMainWorld('api', {
  openDirectory: () => ipcRenderer.invoke('dialog:openDirectory'),
  pickDirectory: () => ipcRenderer.invoke('dialog:pickDirectory'),
  getAutoOpen: () => ipcRenderer.invoke('app:getAutoOpen'),
  getLaunchDir: () => ipcRenderer.invoke('app:getLaunchDir'),
  folderStates: (dirs: string[]) => ipcRenderer.invoke('dir:state', dirs),
  scanPath: (path: string) => ipcRenderer.invoke('dir:scan', path),
  watchDirs: (dirs: string[]) => ipcRenderer.invoke('dir:watch', dirs),
  // Dropped File objects no longer carry .path; this resolves it
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  getDates: (paths: string[]) => ipcRenderer.invoke('files:getDates', paths),
  readPlace: (path: string) => ipcRenderer.invoke('file:readPlace', path),
  deleteFile: (path: string) => ipcRenderer.invoke('file:delete', path),
  checkTrash: (paths: string[]) => ipcRenderer.invoke('file:checkTrash', paths),
  unlockFile: (path: string) => ipcRenderer.invoke('file:unlock', path),
  getStore: (key: string) => ipcRenderer.invoke('store:get', key),
  setStore: (key: string, value: any) => ipcRenderer.invoke('store:set', key, value),
  on: (channel: string, listener: (event: any, ...args: any[]) => void) => {
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  moveFile: (path: string, destDir: string) => ipcRenderer.invoke('file:move', path, destDir),
  libraryLoad: (roots: string[]) => ipcRenderer.invoke('library:load', roots),
  librarySave: (roots: string[], meta: unknown) => ipcRenderer.invoke('library:save', roots, meta),
  scanLibraryHealth: (roots: string[], options?: { deep?: boolean }) => ipcRenderer.invoke('library:health', roots, options),
  cancelLibraryHealth: () => ipcRenderer.invoke('library:health:cancel'),
  onHealthProgress: (cb: (p: { done: number; total: number }) => void) => {
    const listener = (_e: unknown, p: { done: number; total: number }) => cb(p);
    ipcRenderer.on('library:health:progress', listener);
    return () => { ipcRenderer.removeListener('library:health:progress', listener); };
  },
  repairLibraryHealth: (roots: string[], action: 'remove-orphans' | 'quarantine-corrupt', paths?: string[]) => ipcRenderer.invoke('library:health:repair', roots, action, paths),
  exportLibraryHealth: (report: unknown) => ipcRenderer.invoke('library:health:export', report),
  listQuarantine: (roots: string[]) => ipcRenderer.invoke('quarantine:list', roots),
  restoreQuarantine: (roots: string[], paths: string[]) => ipcRenderer.invoke('quarantine:restore', roots, paths),
  deleteQuarantine: (roots: string[], paths: string[]) => ipcRenderer.invoke('quarantine:delete', roots, paths),
  exportQuarantine: (roots: string[]) => ipcRenderer.invoke('quarantine:export', roots),
  setRemoteEnabled: (enabled: boolean) => ipcRenderer.invoke('remote:setEnabled', enabled),
  sendRemoteStatus: (status: unknown) => ipcRenderer.send('remote:status', status),
  sendRemoteLibrary: (files: unknown) => ipcRenderer.send('remote:library', files),
  logSlideTrace: (payload: unknown) => ipcRenderer.send('log:slide-trace', payload),
  setPowerBlocked: (blocked: boolean) => ipcRenderer.invoke('power:setBlocked', blocked),
  // Dedupe
  scanDedupeExact: (dirs: string[], includeVideos: boolean) => ipcRenderer.invoke('dedupe:scan:exact', dirs, includeVideos),
  scanDedupeFiles: (dirs: string[], kind: 'images' | 'videos') => ipcRenderer.invoke('dedupe:scan:files', dirs, kind),
  getCachedHashes: (paths: string[]) => ipcRenderer.invoke('dedupe:hashes:get', paths),
  getPhotoNotes: (kind: string, paths: string[]) => ipcRenderer.invoke('notes:get', kind, paths),
  putPhotoNotes: (kind: string, entries: { path: string; stamp: string; value: unknown }[]) => ipcRenderer.invoke('notes:put', kind, entries),
  putCachedHashes: (entries: { path: string; stamp: string; hash: string }[]) => ipcRenderer.invoke('dedupe:hashes:put', entries),
  ensureModel: (name: string) => ipcRenderer.invoke('model:ensure', name),
  onModelProgress: (cb: (p: { name: string; share: number }) => void) => {
    const listener = (_e: unknown, p: { name: string; share: number }) => cb(p);
    ipcRenderer.on('model:progress', listener);
    return () => { ipcRenderer.removeListener('model:progress', listener); };
  },
  getPeople: () => ipcRenderer.invoke('people:get'),
  putPeople: (people: unknown) => ipcRenderer.invoke('people:put', people),
  forgetPeople: () => ipcRenderer.invoke('people:forget'),
  getPlayedSearch: () => ipcRenderer.invoke('played-search:get'),
  putPlayedSearch: (search: unknown) => ipcRenderer.invoke('played-search:put', search),
  getDedupeSession: () => ipcRenderer.invoke('dedupe:session:get'),
  openDedupeSession: () => ipcRenderer.invoke('dedupe:session:open'),
  putDedupeSession: (session: unknown) => ipcRenderer.invoke('dedupe:session:put', session),
  getFileInfo: (paths: string[]) => ipcRenderer.invoke('files:getInfo', paths),
  getFileDimensions: (paths: string[]) => ipcRenderer.invoke('files:getDimensions', paths),
  platform: process.platform,
  mediateStatus: () => ipcRenderer.invoke('mediate:status'),
  cleanUpWithMediate: (roots: string[], options: unknown) => ipcRenderer.invoke('mediate:cleanup', roots, options),
  spaceReport: (roots: string[]) => ipcRenderer.invoke('library:space', roots),
  showInFolder: (path: string) => ipcRenderer.invoke('file:showInFolder', path),
  fileAvailability: (path: string) => ipcRenderer.invoke('file:availability', path),
  getExif: (path: string) => ipcRenderer.invoke('file:getExif', path),
  getAmbientColor: (path: string) => ipcRenderer.invoke('file:getAmbientColor', path),
  planUpscale: (path: string, box: { w: number; h: number }) => ipcRenderer.invoke('upscale:plan', path, box),
  saveUpscaled: (path: string, key: string, dim: number, jpeg: Uint8Array) => ipcRenderer.invoke('upscale:save', path, key, dim, jpeg),
})

