import { afterEach, expect, it, vi } from 'vitest';
import { createRoutePreloader } from '../src/lib/route-preload.js';
const make = () => {
  const tasks = new Map(); let id=0;
  const env={requestIdleCallback:vi.fn(fn=>{tasks.set(++id,fn);return id;}),cancelIdleCallback:vi.fn(n=>tasks.delete(n))};
  const routes=['service-platform','services','resources','compose','shell','monitor'].map(name=>({name,component:vi.fn().mockResolvedValue({})}));
  let page='dashboard';const p=createRoutePreloader({routes,current:()=>page,env});
  return {p,routes,env,tasks,page:name=>page=name,async tick(){const [key,fn]=tasks.entries().next().value || [];if(fn){tasks.delete(key);await fn();}}};
};
afterEach(()=>vi.restoreAllMocks());
it('does no immediate downloads, deduplicates calls and leaves heavy routes lazy',async()=>{
 const f=make();f.p.start();f.p.start();expect(f.env.requestIdleCallback).toHaveBeenCalledTimes(1);expect(f.routes.every(x=>!x.component.mock.calls.length)).toBe(true);
 await f.tick();await f.tick();await f.tick();f.p.start();expect(f.tasks.size).toBe(0);
 expect(f.routes.map(x=>x.component.mock.calls.length)).toEqual([1,1,1,0,0,0]);
});
it('cancel during an in-flight import stops continuation; reentry skips already loaded routes',async()=>{
 const f=make();let done;f.routes[0].component.mockReturnValue(new Promise(r=>done=r));f.p.start();const tick=f.tick();await Promise.resolve();f.p.cancel();done({});await tick;
 expect(f.tasks.size).toBe(0);f.p.start();await f.tick();expect(f.routes[0].component).toHaveBeenCalledTimes(1);expect(f.routes[1].component).toHaveBeenCalledTimes(1);
});
it('checks visibility again at each idle turn and skips the new current route',async()=>{
 const f=make();f.p.start();f.page('service-platform');await f.tick();expect(f.routes[0].component).not.toHaveBeenCalled();
 vi.spyOn(document,'hidden','get').mockReturnValue(true);await f.tick();expect(f.routes[1].component).not.toHaveBeenCalled();
});

it('resumes a new authorization queue when an earlier canceled import settles',async()=>{
 const f=make();let done;f.routes[0].component.mockReturnValue(new Promise(r=>done=r));f.p.start();const tick=f.tick();await Promise.resolve();f.p.cancel();f.p.start();done({});await tick;
 await f.tick();await f.tick();await f.tick();
 expect(f.routes.map(x=>x.component.mock.calls.length)).toEqual([1,1,1,0,0,0]);
});
