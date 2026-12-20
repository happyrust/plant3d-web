import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, ref } from 'vue';

import Favorites from './Favorites.vue';

const api = vi.hoisted(() => ({
  health: vi.fn(), verify: vi.fn(), read: vi.fn(), save: vi.fn(), token: vi.fn(),
}));
const user = ref('designer');
vi.mock('@/api/genModelV1Api', () => ({ genModelV1Health: api.health }));
vi.mock('@/api/reviewApi', () => ({
  authVerifyToken: api.verify, readClearanceFavorites: api.read,
  saveClearanceFavorites: api.save, getAuthToken: api.token,
}));
vi.mock('@/composables/useUserStore', () => ({useUserStore:()=>({currentUserId:user})}));
vi.mock('@/composables/useViewerContext', () => ({useViewerContext:()=>({viewerRef:ref()})}));
vi.mock('@/lib/currentProject', () => ({getOutputProjectFromUrl:()=> 'AMS',onCurrentProjectPathChange:()=>()=>{}}));
vi.mock('@/model-source/genModelV1/serviceLifecycle', () => ({subscribeGenModelV1GenerationChange:()=>()=>{}}));

let app: ReturnType<typeof createApp>;
let root: HTMLElement;
const favorite = (name:string) => ({revision:1,payload:JSON.stringify([{id:'one',kind:'preview',name,params:'{}'}])});
const online = (value:boolean) => vi.spyOn(window.navigator,'onLine','get').mockReturnValue(value);
function mount() {
  root=document.createElement('div');
  app=createApp(Favorites,{kind:'preview',params:'{}'});
  app.mount(root);
}
beforeEach(()=>{
  vi.resetAllMocks();
  localStorage.clear();
  user.value='designer';
  online(true);
  api.token.mockReturnValue('session-a');
  api.health.mockResolvedValue({project:'AMS',mdb:'/ALL',namespace:'model'});
  api.verify.mockImplementation(async()=>({data:{valid:true,claims:{projectId:'project',userId:user.value}}}));
  api.read.mockResolvedValue(favorite('设计收藏'));
});
afterEach(()=>{
  app?.unmount();
  localStorage.clear();
  vi.restoreAllMocks();
});
it('切换用户后迟到的收藏不会覆盖新账号',async()=>{
  let finish!: (v:ReturnType<typeof favorite>)=>void;
  api.read.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  mount();
  await vi.waitFor(()=>expect(api.read).toHaveBeenCalledOnce());
  api.token.mockReturnValue('session-b');
  api.read.mockResolvedValue(favorite('校核收藏'));
  user.value='checker';
  await vi.waitFor(()=>expect(root.textContent).toContain('校核收藏'));
  finish(favorite('迟到的设计收藏'));
  await nextTick();
  expect(root.textContent).not.toContain('迟到的设计收藏');
  expect(api.save).not.toHaveBeenCalled();
});
it('离线时只恢复上次验证过的同一会话，切换项目令牌不得读取旧缓存', async()=>{
  mount();
  await vi.waitFor(()=>expect(root.textContent).toContain('设计收藏'));
  app.unmount();
  online(false);
  mount();
  await vi.waitFor(()=>expect(root.textContent).toContain('离线模式'));
  expect(root.textContent).toContain('设计收藏');
  app.unmount();
  api.token.mockReturnValue('session-other-project');
  mount();
  await vi.waitFor(()=>expect(root.textContent).toContain('无法确认身份'));
  expect(root.textContent).not.toContain('设计收藏');
});
