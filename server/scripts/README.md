# 迁移与上线手册 — buildName ➜ variant 改造

本文档配套 `server/scripts/migrate_buildname_to_variant.js`,记录"同版本多包按 variant 区分"
方案的部署节奏与回滚边界,确保在线 fabu.love 服务可平滑切换。

## 目标

- 把 `Version.buildName` 字段语义统一到 `Version.variant`
- 强制 `variant` 必填,并新增 `(appId, versionCode, md5)` 部分唯一索引防止误传
- 删除老的 `(appId, versionCode, buildName)` 唯一索引

## 迁移脚本 — 一次性执行

入口:`server/scripts/migrate_buildname_to_variant.js`

```bash
# 仅打印计划,不写库
cd server && npm run migrate:variant:dry

# 实际执行 (默认行为: drop 旧索引 -> 写 variant -> 补 md5 -> 建新索引)
cd server && npm run migrate:variant

# 跳过本地 md5 补算 (例如全部包都在 OSS 上,本地无文件)
node scripts/migrate_buildname_to_variant.js --skip-md5
```

环境变量与 `server/helper/db.js` 一致: `FABU_DB_HOST` / `FABU_DB_PORT` /
`FABU_DB_NAME` / `FABU_DBUSER` / `FABU_DBPWD`。本地包目录默认是 `docker/upload`,
若部署不同请设置 `FABU_UPLOAD_DIR`。

## 上线节奏 (强烈建议按顺序)

1. **模型 + 迁移 dry-run 验证**
   - 上线前先合代码,但不切流量
   - 在线上库执行 `npm run migrate:variant:dry`,确认 plan 行数与冲突清单符合预期
   - 如冲突清单非空 (出现 `variant "..." already taken in group`),手动修复后再跑

2. **后端上线 + 兼容期**
   - 部署服务: 此版本 upload controller 仍接受老客户端的 `buildName` 字段作为 `variant` alias
   - 这一步即可让前后端"灰度共存": 老前端继续工作,新前端可以无差别上传
   - 同时执行迁移脚本(非 dry-run)补齐历史 `variant`/`md5` 数据

3. **前端上线**
   - 部署 `client/src/components/appList/appList.vue` 等,自定义 variant 弹窗 + 冲突三选一生效
   - 上传时强制 variant,409 弹窗提示用户做"覆盖/另存/取消"

4. **灰度观察 ~1 周**
   - 监控 `MISSING_VARIANT` 错误率(应为 0,非 0 = 还有老客户端在传)
   - 监控 `VARIANT_EXISTS` / `DUPLICATE_CONTENT` 触发频率,验证防呆是否符合预期

5. **清理 alias (可选,1 周后再做)**
   - 在 `server/model/version.js` 删除兼容字段 `buildName`(已迁移完毕,不再读写)
   - 在 `server/controllers/upload.js` 删除 `reqBody.buildName` 兜底分支
   - swagger 中下线 `buildName` 字段

## 索引现状

迁移完成后,Version 集合上的索引应为:

- `appId_1_versionCode_1_variant_1` — `unique`,业务唯一键
- `appId_1_versionCode_1_md5_1_partial` — `unique` + `partialFilterExpression: { md5: { $type: "string" } }`,防误传
- `shortUrl_1` — `unique`,`sparse`,Version 级独立短链
- `appId_1_versionCode_1_buildName_1` — **应已被迁移脚本删除**

如果 `appId_1_versionCode_1_buildName_1` 仍存在,说明迁移脚本被中断;
重新执行 `npm run migrate:variant` 即可。

## 回滚

- **代码回滚**: 直接回退到上个 tag。新代码同时写 `variant` 与 `buildName` (alias),
  老代码读 `buildName` 不会丢字段。
- **数据回滚**: 不需要。`buildName` 字段并未被脚本删除,只是不再写入。
  如确需还原 `variant -> buildName`,可写一行 update:
  `db.versions.updateMany({ buildName: '' }, [{ $set: { buildName: '$variant' } }])`
- **索引回滚**: 重新创建老索引并删新索引:
  ```js
  db.versions.createIndex({ appId: 1, versionCode: 1, buildName: 1 }, { unique: true })
  db.versions.dropIndex('appId_1_versionCode_1_variant_1')
  db.versions.dropIndex('appId_1_versionCode_1_md5_1_partial')
  ```

## 风险点

- 迁移脚本 `bulkWrite` 默认按 500 条/批,极大库可能耗时分钟级别;不锁主表但写盘有压力,
  建议低峰期执行
- "覆盖上传"会硬删旧 Version `_id`,如外部链接收藏过 `/api/.../versions/<oldId>` 会 404,
  这是 plan 已经接受的代价
- `hobbit-oss-sdk` 删除接口属于 best-effort,失败仅 warn,旧 OSS 对象可能短期残留;
  若发现 OSS 浪费明显,需要单独的清理任务定期扫
