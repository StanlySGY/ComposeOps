import { describe, expect, it } from 'vitest';
import { projectReturnLocation, projectToolLocation, projectServiceLocation, resolveProjectService } from '../src/lib/project-navigation.js';
const project = { id: 'p', containers: [{ id: 'one' }] };
describe('项目工具间的上下文', () => {
  it('配置也携带容器身份，返回列表保留查询和排序', () => {
    const location = projectToolLocation('compose', project, 'one', { from: 'dashboard', returnTo: '/services?q=redis&filter=managed&sort=name' });
    expect(location.query).toEqual({ projectId: 'p', containerId: 'one', from: 'dashboard', returnTo: '/services?q=redis&filter=managed&sort=name' });
    expect(projectReturnLocation(location.query.returnTo, 'p')).toEqual({ path: '/services', query: { q: 'redis', filter: 'managed', sort: 'name', focus: 'p' } });
  });
  it.each(['https://example.com', '//example.com', '/services-evil?q=x', '/settings?tab=mounts', '/services#evil', null])('返回入口不能跳转到任意地址 %s', value => {
    expect(projectReturnLocation(value, 'p')).toEqual({ path: '/services', query: { focus: 'p' } });
  });
  it('不会携带上一个项目的容器或可触发任务/弹窗的参数', () => {
    expect(projectToolLocation('logs', project, 'foreign', { from: 'evil' }).query).toEqual({ projectId: 'p', from: 'services' });
    expect(projectReturnLocation('/services?env=other&job=old&focus=old', 'p').query).toEqual({ focus: 'p' });
  });
});

it('preserves verified node and Compose service in both directions', () => {
  const p = {id:'p',hostId:'remote',containers:[{id:'one',service:'api'}]};
  expect(projectToolLocation('compose',p,'one').query).toMatchObject({hostId:'remote',service:'api',containerId:'one'});
  expect(projectReturnLocation('/services?hostId=wrong&service=evil','p',p,'one').query).toEqual({focus:'p',hostId:'remote',containerId:'one',service:'api'});
  const route = projectServiceLocation(p,'api','one');
  const service = {id:'native',hostId:'remote',projectId:'p',runtime:'docker',category:'compose',name:'api',metadata:{containerIds:['recreated']}};
  expect(resolveProjectService([service],route.query,'remote')).toBe(service);
  expect(resolveProjectService([service],route.query,'local')).toBeNull();
  expect(resolveProjectService([service, {...service,id:'ambiguous'}],route.query,'remote')).toBeNull();
  expect(resolveProjectService([service],{...route.query,projectId:'other'},'remote')).toBeNull();
});

it('explicit host switches remove stale native, Compose and storage targets', async () => {
 const {hostSwitchLocation}=await import('../src/lib/deep-links.js');
 const route={path:'/service-platform',query:{hostId:'old',service:'old-id',composeService:'api',projectId:'p',containerId:'c',returnTo:'/services?hostId=old',sort:'cpu'}};
 expect(hostSwitchLocation(route,'new')).toEqual({path:'/service-platform',query:{hostId:'new',sort:'cpu'}});
 expect(hostSwitchLocation({path:'/resources',query:{project:'old',tab:'images'}},'new').query).toEqual({hostId:'new',tab:'images'});
 expect(hostSwitchLocation({path:'/maintenance',query:{hostId:'old',tab:'backups'}},'new')).toEqual({path:'/maintenance',query:{hostId:'new',tab:'backups'}});
});
