/**
 * 模板市场路由
 * 提供社区模板、自定义模板、收藏管理
 */
import {
  discoverTemplateWithAI,
  getAllTemplates,
  searchTemplates,
  getMarketplaceStats,
  createCustomTemplate,
  updateCustomTemplate,
  deleteCustomTemplate,
  addFavorite,
  removeFavorite,
  syncCommunityTemplates,
  setCommunitySource,
  getCommunitySourceConfig,
} from '../services/marketplace.js';
import { addOperation } from '../lib/db.js';

// An empty object schema serializes the created/updated template as {}. Keep
// the public template fields so clients can immediately edit or deploy it.
const templateResponse = {
  type: 'object',
  properties: {
    id: { type: 'string' }, name: { type: 'string' }, category: { type: 'string' },
    description: { type: 'string' }, author: { type: 'string' },
    createdAt: { type: 'string' }, updatedAt: { type: 'string' },
    defaultCompose: { type: 'string' },
    envSchema: { type: 'array', items: { type: 'object', additionalProperties: true } },
  },
};

export default async function marketplaceRoutes(fastify) {
  // 获取所有模板
  fastify.get('/templates', {
    schema: {
      description: '获取所有模板（内置+社区+自定义）',
      response: {
        200: {
          type: 'object',
          properties: {
            builtin: { type: 'array' },
            community: { type: 'array' },
            custom: { type: 'array' },
            communityStatus: {
              type: 'object',
              properties: {
                available: { type: 'boolean' },
                configured: { type: 'boolean' },
                message: { type: 'string' },
              },
            },
          }
        }
      }
    }
  }, async () => {
    const templates = await getAllTemplates();
    return templates;
  });

  // 搜索模板
  fastify.get('/templates/search', {
    schema: {
      description: '搜索模板',
      querystring: {
        type: 'object',
        properties: {
          q: { type: 'string' },
          category: { type: 'string' },
          source: { type: 'string', enum: ['all', 'builtin', 'community', 'custom'] },
          onlyFavorites: { type: 'string', enum: ['true', 'false'] }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            results: { type: 'array' }
          }
        }
      }
    }
  }, async (req) => {
    const { q, category, source, onlyFavorites } = req.query;
    const results = await searchTemplates(q, {
      category,
      source,
      onlyFavorites: onlyFavorites === 'true'
    });
    return { results };
  });

  // 获取统计信息
  fastify.get('/stats', {
    schema: {
      description: '获取模板市场统计',
      response: {
        200: {
          type: 'object',
          properties: {
            totalBuiltin: { type: 'number' },
            totalCommunity: { type: 'number' },
            totalCustom: { type: 'number' },
            totalFavorites: { type: 'number' },
            communityAvailable: { type: 'boolean' },
            communityMessage: { type: 'string' },
            categories: { type: 'array', items: { type: 'string' } }
          }
        }
      }
    }
  }, async () => {
    const stats = await getMarketplaceStats();
    return stats;
  });

  // 创建自定义模板
  // AI 发现:按应用名生成可一键部署的模板草稿(仅返回草稿,入库走 custom 创建)
  fastify.post('/templates/ai-discover', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['query'],
        properties: { query: { type: 'string', minLength: 1, maxLength: 120 } },
      },
    },
  }, async (req, reply) => {
    try {
      const template = await discoverTemplateWithAI(req.body?.query);
      return { template };
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: 'ai_discover_failed', message: error.message });
    }
  });

  fastify.post('/templates/custom', {
    schema: {
      description: '创建自定义模板',
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'defaultCompose'],
        properties: {
          name: { type: 'string', maxLength: 200 },
          category: { type: 'string', maxLength: 50 },
          description: { type: 'string', maxLength: 500 },
          defaultCompose: { type: 'string' },
          envSchema: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                key: { type: 'string' },
                label: { type: 'string' },
                default: { type: 'string' },
                type: { type: 'string' },
                secret: { type: 'boolean' }
              }
            }
          }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            template: templateResponse
          }
        }
      }
    }
  }, async (req, reply) => {
    try {
      const template = await createCustomTemplate(req.body);
      addOperation({ action: 'marketplace.template.create', status: 'success', detail: template.name });
      return { template };
    } catch (error) {
      return reply.code(error.statusCode || 422).send({ error: 'template_invalid', message: error.message, issues: error.issues || [] });
    }
  });

  // 更新自定义模板
  fastify.patch('/templates/custom/:id', {
    schema: {
      description: '更新自定义模板',
      params: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string' }
        }
      },
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', maxLength: 200 },
          category: { type: 'string', maxLength: 50 },
          description: { type: 'string', maxLength: 500 },
          defaultCompose: { type: 'string' },
          envSchema: { type: 'array' }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            template: templateResponse
          }
        }
      }
    }
  }, async (req, reply) => {
    try {
      const template = await updateCustomTemplate(req.params.id, req.body);
      addOperation({ action: 'marketplace.template.update', status: 'success', detail: template.name });
      return { template };
    } catch (error) {
      return reply.code(error.statusCode || 422).send({ error: 'template_invalid', message: error.message, issues: error.issues || [] });
    }
  });

  // 删除自定义模板
  fastify.delete('/templates/custom/:id', {
    schema: {
      description: '删除自定义模板',
      params: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string' }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            message: { type: 'string' }
          }
        }
      }
    }
  }, async (req, reply) => {
    try {
      await deleteCustomTemplate(req.params.id);
      addOperation({ action: 'marketplace.template.delete', status: 'success', detail: req.params.id });
      return { message: '模板已删除' };
    } catch (error) {
      return reply.code(error.statusCode || 422).send({ error: 'template_delete_failed', message: error.message });
    }
  });

  // 添加收藏
  fastify.post('/favorites/:templateId', {
    schema: {
      description: '添加模板收藏',
      params: {
        type: 'object',
        required: ['templateId'],
        properties: {
          templateId: { type: 'string' }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            favorites: { type: 'array', items: { type: 'string' } }
          }
        }
      }
    }
  }, async (req) => {
    const favorites = addFavorite(req.params.templateId);
    return { favorites };
  });

  // 移除收藏
  fastify.delete('/favorites/:templateId', {
    schema: {
      description: '移除模板收藏',
      params: {
        type: 'object',
        required: ['templateId'],
        properties: {
          templateId: { type: 'string' }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            favorites: { type: 'array', items: { type: 'string' } }
          }
        }
      }
    }
  }, async (req) => {
    const favorites = removeFavorite(req.params.templateId);
    return { favorites };
  });

  // ---- 社区模板源(管理员配置 + 显式同步)----
  // 读取配置永不回显 token 明文,只告知是否已设置。
  fastify.get('/community/source', {
    schema: {
      description: '获取社区源配置(不含凭据)',
      response: {
        200: {
          type: 'object',
          properties: {
            url: { type: 'string' },
            hasToken: { type: 'boolean' },
            syncedAt: { type: 'string' },
            cachedCount: { type: 'number' },
          },
        },
      },
    },
  }, async () => getCommunitySourceConfig());

  fastify.put('/community/source', {
    schema: {
      description: '配置社区模板源(传空 url 解除配置)',
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          url: { type: 'string', maxLength: 2000 },
          // 省略表示保留原凭据;空串表示清除。
          token: { type: ['string', 'null'], maxLength: 500 },
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            status: {
              type: 'object',
              properties: {
                available: { type: 'boolean' },
                configured: { type: 'boolean' },
                syncedAt: { type: 'string' },
                message: { type: 'string' },
              },
            },
          },
        },
      },
    },
  }, async (req, reply) => {
    try {
      const body = req.body || {};
      const status = setCommunitySource({ url: body.url, token: body.token ?? undefined });
      addOperation({ action: 'marketplace.community.source', status: 'success', detail: body.url ? String(body.url).slice(0, 200) : '(已清除)' });
      return { status };
    } catch (error) {
      return reply.code(error.statusCode || 400).send({ error: 'community_source_invalid', message: error.message });
    }
  });

  fastify.post('/community/sync', {
    schema: {
      description: '从已配置的社区源同步模板',
      response: {
        200: {
          type: 'object',
          properties: {
            synced: { type: 'number' },
            skipped: { type: 'number' },
            syncedAt: { type: 'string' },
            warnings: { type: 'array', items: { type: 'string' } },
            status: { type: 'object', additionalProperties: true },
          },
        },
      },
    },
  }, async (req, reply) => {
    try {
      const result = await syncCommunityTemplates();
      addOperation({ action: 'marketplace.community.sync', status: 'success', detail: `同步 ${result.synced} 个,跳过 ${result.skipped} 个` });
      return result;
    } catch (error) {
      addOperation({ action: 'marketplace.community.sync', status: 'failed', detail: String(error.message || '').slice(0, 200) });
      return reply.code(error.statusCode || 502).send({ error: 'community_sync_failed', message: error.message, code: error.code || undefined });
    }
  });
}
