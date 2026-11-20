import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type DesktopApi } from '../shared/contracts';

const api: DesktopApi = Object.freeze({
  cashDesk:(input:Parameters<DesktopApi['cashDesk']>[0])=>ipcRenderer.invoke(IPC.cashDesk,input),
  checkout:(id:string)=>ipcRenderer.invoke(IPC.checkout,id),
  cashWrite:(input:Parameters<DesktopApi['cashWrite']>[0])=>ipcRenderer.invoke(IPC.cashWrite,input),
  posCatalog: (input:Parameters<DesktopApi['posCatalog']>[0])=>ipcRenderer.invoke(IPC.posCatalog,input),
  orderHistory: (input:Parameters<DesktopApi['orderHistory']>[0])=>ipcRenderer.invoke(IPC.orderHistory,input),
  getOrder: (input:Parameters<DesktopApi['getOrder']>[0])=>ipcRenderer.invoke(IPC.getOrder,input),
  changeOrder: (input:Parameters<DesktopApi['changeOrder']>[0])=>ipcRenderer.invoke(IPC.changeOrder,input),
  catalog: (input: Parameters<DesktopApi['catalog']>[0]) => ipcRenderer.invoke(IPC.catalog, input),
  saveCategory: (input: Parameters<DesktopApi['saveCategory']>[0]) => ipcRenderer.invoke(IPC.saveCategory, input),
  saveProduct: (input: Parameters<DesktopApi['saveProduct']>[0]) => ipcRenderer.invoke(IPC.saveProduct, input),
  getStatus: () => ipcRenderer.invoke(IPC.status),
  saveRestaurant: (input: Parameters<DesktopApi['saveRestaurant']>[0]) => ipcRenderer.invoke(IPC.saveRestaurant, input),
  authState: () => ipcRenderer.invoke(IPC.authState),
  bootstrap: (input: Parameters<DesktopApi['bootstrap']>[0]) => ipcRenderer.invoke(IPC.bootstrap, input),
  login: (input: Parameters<DesktopApi['login']>[0]) => ipcRenderer.invoke(IPC.login, input),
  logout: () => ipcRenderer.invoke(IPC.logout),
  listUsers: () => ipcRenderer.invoke(IPC.listUsers),
  saveUser: (input: Parameters<DesktopApi['saveUser']>[0]) => ipcRenderer.invoke(IPC.saveUser, input),
  changePassword: (input: Parameters<DesktopApi['changePassword']>[0]) => ipcRenderer.invoke(IPC.changePassword, input),
  recoverOwner: (input: Parameters<DesktopApi['recoverOwner']>[0]) => ipcRenderer.invoke(IPC.recoverOwner, input),
  rotateRecovery: (input: Parameters<DesktopApi['rotateRecovery']>[0]) => ipcRenderer.invoke(IPC.rotateRecovery, input),
  listAudit: (cursor?: Parameters<DesktopApi['listAudit']>[0]) => ipcRenderer.invoke(IPC.listAudit, cursor),
  updateStatus: () => ipcRenderer.invoke(IPC.updateStatus),
  checkUpdates: () => ipcRenderer.invoke(IPC.checkUpdates),
  downloadUpdate: () => ipcRenderer.invoke(IPC.downloadUpdate),
  installUpdate: (input: Parameters<DesktopApi['installUpdate']>[0]) => ipcRenderer.invoke(IPC.installUpdate, input),
  setUpdateChannel: (input: Parameters<DesktopApi['setUpdateChannel']>[0]) => ipcRenderer.invoke(IPC.setUpdateChannel, input),
});
ipcRenderer.on('session:revoked', () => window.dispatchEvent(new Event('mesacloud-session')));
contextBridge.exposeInMainWorld('mesaCloud', api);
