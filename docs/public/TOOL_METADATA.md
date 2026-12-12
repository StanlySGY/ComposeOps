# Tool Metadata Registry（工具元数据注册表）

## 概述

为每个 Agent 工具附加丰富的结构化元数据：分类、标签、图标、示例用法、关键性等级、相关工具链接。支持搜索、分组浏览和关联推荐。

## 元数据结构

```js
{
  name: 'compose.up',           // 工具名
  category: 'compose',          // 分类 (compose/monitor/gitops/maintenance/...)
  tags: ['部署', '启动'],        // 搜索标签
  icon: '🚀',                   // 显示图标
  exampleUsage: '启动 web 和 db 服务',  // 示例
  criticality: 'high',          // 关键性 (low/medium/high/critical)
  docUrl: '/docs/compose-ops',  // 文档链接
  relatedTools: ['compose.down', 'compose.restart']  // 相关工具
}
```

## API

| 端点 | 方法 | 说明 |
|------|------|------|
| `/ai/agent/tools/metadata` | GET | 列出全部工具元数据 + 分组视图 |
| `/ai/agent/tools/metadata/:toolName` | GET | 单个工具详情 + 相关工具 |

## 前端集成

`AgentToolMetadataBrowser.vue` 提供：
- 搜索框（按名称和标签过滤）
- 按分类分组的卡片网格
- 点击展开详情抽屉（图标、标签、关键性、示例、相关工具）
- 相关工具可点击跳转

## 注册方式

```js
import { ToolMetadataRegistry } from './tool-metadata.js';

ToolMetadataRegistry.register('compose.up', {
  category: 'compose',
  tags: ['部署', '启动'],
  icon: '🚀',
  criticality: 'high',
});
```

## 设计原则

- **附加而非替代**：元数据是现有工具注册的补充，不改变工具行为
- **渐进填充**：未注册元数据的工具使用默认值
- **搜索友好**：支持名称和标签的模糊匹配
