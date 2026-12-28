'use strict';
const { contextBridge, ipcRenderer } = require('electron');

/**
 * Narrow, named bridge. Renderers never see ipcRenderer, Node, tokens or
 * proxy passwords; the main process validates every payload and sender.
 */
async function invoke(channel, payload) {
  const result = await ipcRenderer.invoke(channel, payload || {});
  if (!result || result.ok !== true) {
    throw new Error((result && result.error) || 'حدث خطأ غير متوقع.');
  }
  return result.data;
}

contextBridge.exposeInMainWorld('kun', {
  portal: {
    getState: () => invoke('portal:get-state'),
    login: (email, password) => invoke('portal:login', { email, password }),
    register: (name, email, password, referralCode) => invoke('portal:register', { name, email, password, referralCode }),
    loadReferrals: () => invoke('portal:referrals'),
    withdraw: (request) => invoke('portal:withdraw', request),
    logout: () => invoke('portal:logout'),
    syncAll: () => invoke('portal:sync-all'),
    refreshProxies: () => invoke('portal:refresh-proxies'),
    saveProfile: (profile) => invoke('portal:save-profile', { profile }),
    deleteProfile: (id) => invoke('portal:delete-profile', { id }),
    checkProxy: (profile) => invoke('portal:check-proxy', { profile }),
    openProfile: (id) => invoke('portal:open-profile', { id }),
    closeProfile: (id) => invoke('portal:close-profile', { id }),
    duplicateProfile: (id) => invoke('portal:duplicate-profile', { id }),
    openProfiles: (ids) => invoke('portal:open-profiles', { ids }),
    closeProfiles: (ids) => invoke('portal:close-profiles', { ids }),
    syncProfile: (id) => invoke('portal:sync-profile', { id }),
    clearProfileData: (id) => invoke('portal:clear-profile-data', { id }),
    setTheme: (theme) => invoke('portal:set-theme', { theme }),
    checkUpdate: () => invoke('portal:check-update'),
    openUpdateUrl: () => invoke('portal:open-update-url'),
    refreshBilling: () => invoke('portal:billing-refresh'),
    purchasePlan: (planId) => invoke('portal:plan-purchase', { planId }),
    createTopup: (amount) => invoke('portal:topup-create', { amount }),
    verifyTopup: (txid) => invoke('portal:topup-verify', { txid }),
    cancelTopup: () => invoke('portal:topup-cancel'),
    onState: (callback) => {
      const listener = (event, state) => callback(state);
      ipcRenderer.on('portal:state', listener);
      return () => ipcRenderer.removeListener('portal:state', listener);
    },
  },
  browser: {
    getState: () => invoke('browser:get-state'),
    action: (action, data) => invoke('browser:action', { action, data: data || {} }),
    onState: (callback) => {
      const listener = (event, state) => callback(state);
      ipcRenderer.on('browser:state', listener);
      return () => ipcRenderer.removeListener('browser:state', listener);
    },
    onToast: (callback) => {
      const listener = (event, message) => callback(message);
      ipcRenderer.on('browser:toast', listener);
      return () => ipcRenderer.removeListener('browser:toast', listener);
    },
    onShortcut: (callback) => {
      const listener = (event, action) => callback(action);
      ipcRenderer.on('browser:shortcut', listener);
      return () => ipcRenderer.removeListener('browser:shortcut', listener);
    },
  },
});
