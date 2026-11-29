import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import SparklineChart from '../src/components/common/SparklineChart.vue';

describe('迷你趋势图数据缺口', () => {
  it('全缺失或只有孤立点时不绘制趋势', () => {
    const wrapper = mount(SparklineChart, { props: { cpu: [null, undefined, NaN], mem: [null, 0, null] } });
    expect(wrapper.findAll('path')).toHaveLength(0); wrapper.unmount();
  });
  it('缺失两侧分别绘制，面积也独立闭合，不将缺口补零连接', () => {
    const wrapper = mount(SparklineChart, { props: { cpu: [10, 20, null, 50, 60], mem: [0, 0, 0, 0, 0] } });
    expect(wrapper.findAll('path[fill="none"]')).toHaveLength(3);
    expect(wrapper.findAll('.spark-area')).toHaveLength(3);
    for (const path of wrapper.findAll('path')) expect(path.attributes('d')).not.toMatch(/NaN|Infinity/);
    wrapper.unmount();
  });
  it('非法字符串和布尔值不当成数值，明确零值仍有平线', () => {
    const wrapper = mount(SparklineChart, { props: { cpu: [true, '2', false], mem: [0, 0] } });
    expect(wrapper.findAll('path[fill="none"]')).toHaveLength(1); wrapper.unmount();
  });
});
