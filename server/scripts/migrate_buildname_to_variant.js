#!/usr/bin/env node
/**
 * 迁移脚本: Version.buildName -> Version.variant
 *
 * 用法:
 *   node server/scripts/migrate_buildname_to_variant.js --dry-run
 *   node server/scripts/migrate_buildname_to_variant.js
 *   node server/scripts/migrate_buildname_to_variant.js --skip-md5
 *
 * 流程:
 *   1) 连库 (复用 FABU_DB_* 环境变量)
 *   2) 检测并 drop 旧联合唯一索引 {appId,versionCode,buildName}
 *      理由:线上索引一直把 (appId,versionCode,buildName) 当唯一键,
 *      迁移完成前如果还在,会跟新写入的 variant 视角发生冲突.
 *   3) 计算迁移计划:
 *      - buildName.trim() 非空 -> variant = buildName.trim()
 *      - buildName 空: 同 (appId,versionCode) 分组,按 uploadAt 升序填
 *        'legacy', 'legacy-2', 'legacy-3', ... (避开本组内已被占用的 variant)
 *      - 已有 variant 的 Version 跳过 (重复执行幂等)
 *   4) dry-run 仅打印; 否则按 500 条/批 bulkWrite 写入
 *   5) (可选,默认开) 给缺失 md5 的本地包流式补算 md5;
 *      对 OSS 完整 URL (http/https) 不补,需运维另行处理.
 *   6) 建立新索引:
 *      - {appId, versionCode, variant} unique
 *      - {appId, versionCode, md5}    partial unique (md5 非空时)
 *
 * 设计要点:
 *   - 直接操作 collection,绕开 mongoose schema 校验 (variant required)
 *     避免迁移期 buildName 空但 variant 还没填好导致 save 抛错.
 *   - 不依赖 babel-node;脚本本身是纯 CommonJS,生产容器里也能直接跑.
 *   - 失败可重入: 已经填了 variant 的记录会被跳过.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');

const args = process.argv.slice(2);
const isDryRun = args.includes('--dry-run');
const skipMd5 = args.includes('--skip-md5');

//db 连接信息: 完全跟 server/helper/db.js 对齐,但不直接 require (避免 babel)
const dbHost = process.env.FABU_DB_HOST || '0.0.0.0';
const dbPort = process.env.FABU_DB_PORT || '27017';
const dbName = process.env.FABU_DB_NAME || 'fabulove';
const dbUser = process.env.FABU_DBUSER;
const dbPass = process.env.FABU_DBPWD;
const auth = dbUser ? `${ dbUser }:${ dbPass }@` : '';
const dbUrl = `mongodb://${ auth }${ dbHost }:${ dbPort }/${ dbName }?replicaSet=rs0&directConnection=false`;

//本地包路径: 跟 config.js 的 fileDir 默认值对齐 (docker 部署时落到 docker/upload)
const fileDir = process.env.FABU_UPLOAD_DIR || path.join(__dirname, '..', '..', 'docker', 'upload');

function log(...rest) { console.log('[migrate]', ...rest); }

async function main() {
  log('starting; dryRun =', isDryRun, '; skipMd5 =', skipMd5);
  log('db =', dbUrl);
  await mongoose.connect(dbUrl);
  const Version = mongoose.connection.collection('versions');

  //--- step 1: drop 旧联合唯一索引 ---
  const indexes = await Version.indexes();
  const oldIdx = indexes.find(i =>
    i.key && i.key.appId === 1 && i.key.versionCode === 1 && i.key.buildName === 1
  );
  if ( oldIdx ) {
    log(`old index "${ oldIdx.name }" found`);
    if ( !isDryRun ) {
      await Version.dropIndex(oldIdx.name);
      log(`  dropped`);
    } else {
      log('  (dry-run) would drop');
    }
  } else {
    log('old index {appId,versionCode,buildName} not present, skip');
  }

  //--- step 2: 生成迁移计划 ---
  log('scanning versions...');
  const all = await Version.find(
    {},
    { projection: { _id: 1, appId: 1, versionCode: 1, buildName: 1, variant: 1, uploadAt: 1 } }
  ).toArray();
  log(`total ${ all.length } versions`);

  //按 (appId, versionCode) 分组
  const groups = new Map();
  for (const v of all) {
    const key = `${ v.appId }::${ v.versionCode }`;
    if ( !groups.has(key) ) groups.set(key, []);
    groups.get(key).push(v);
  }

  const plan = [];//[{ _id, variant }]
  const conflicts = [];//迁移后仍命中已用值的,跳过让人工处理
  for (const [ key, list ] of groups.entries()) {
    //本组内已经被占用的 variant 集合 (含他人已存在的 variant 与本次将要填入的)
    const taken = new Set(
      list
        .map(v => ( v.variant && String(v.variant).trim() ) || null)
        .filter(Boolean)
    );

    //优先处理 buildName 非空的
    for (const v of list) {
      if ( v.variant ) continue;//已迁移过,幂等跳过
      const bn = ( v.buildName == null ? '' : String(v.buildName) ).trim();
      if ( !bn ) continue;
      if ( taken.has(bn) ) {
        conflicts.push({ _id: v._id, key, reason: `variant "${ bn }" already taken in group` });
        continue;
      }
      taken.add(bn);
      plan.push({ _id: v._id, variant: bn });
    }

    //再处理 buildName 空的: 按 uploadAt 升序填 legacy/legacy-2/...
    const empties = list
      .filter(v => !v.variant && !( ( v.buildName == null ? '' : String(v.buildName) ).trim() ))
      .sort((a, b) => new Date(a.uploadAt || 0) - new Date(b.uploadAt || 0));
    let n = 0;
    for (const v of empties) {
      let candidate;
      do {
        n += 1;
        candidate = n === 1 ? 'legacy' : `legacy-${ n }`;
      } while ( taken.has(candidate) );
      taken.add(candidate);
      plan.push({ _id: v._id, variant: candidate });
    }
  }

  log(`plan: ${ plan.length } updates; conflicts: ${ conflicts.length }`);
  if ( conflicts.length ) {
    log('conflicts (skipped, please fix manually):');
    for (const c of conflicts) log('  ', c);
  }
  const preview = plan.slice(0, 20);
  for (const p of preview) log('  plan:', String(p._id), '=>', JSON.stringify(p.variant));
  if ( plan.length > preview.length ) log(`  ... (${ plan.length - preview.length } more)`);

  if ( plan.length && !isDryRun ) {
    log('writing variant updates in batches of 500...');
    const batchSize = 500;
    for (let i = 0; i < plan.length; i += batchSize) {
      const batch = plan.slice(i, i + batchSize);
      const ops = batch.map(p => ( {
        updateOne: { filter: { _id: p._id }, update: { $set: { variant: p.variant } } },
      } ));
      const res = await Version.bulkWrite(ops, { ordered: false });
      log(`  batch ${ Math.floor(i / batchSize) + 1 }: matched=${ res.matchedCount } modified=${ res.modifiedCount }`);
    }
  }

  //--- step 3: 补 md5 (仅本地包) ---
  if ( !skipMd5 ) {
    log('scanning md5 backfill candidates...');
    const cands = await Version.find(
      { $or: [ { md5: null }, { md5: '' }, { md5: { $exists: false } } ] },
      { projection: { _id: 1, downloadUrl: 1 } }
    ).toArray();
    log(`md5 missing: ${ cands.length }`);
    let done = 0, skipRemote = 0, skipMissing = 0;
    for (const v of cands) {
      const dl = v.downloadUrl || '';
      if ( !dl ) { skipMissing += 1; continue; }
      if ( /^https?:\/\//i.test(dl) ) { skipRemote += 1; continue; }
      //downloadUrl 形如 'upload/<teamId>/<platform>/<file>'
      const localPath = path.join(fileDir, dl.replace(/^upload[\/\\]/, ''));
      if ( !fs.existsSync(localPath) ) { skipMissing += 1; continue; }
      const md5 = await md5OfFile(localPath);
      if ( !isDryRun ) {
        await Version.updateOne({ _id: v._id }, { $set: { md5 } });
      }
      done += 1;
      if ( done <= 10 ) log(`  md5 ${ String(v._id) } -> ${ md5 }${ isDryRun ? ' (dry-run)' : '' }`);
    }
    log(`md5 backfill: updated=${ done }, skipRemote=${ skipRemote }, skipMissing=${ skipMissing }`);
  }

  //--- step 4: 建新索引 ---
  log('ensuring new indexes...');
  if ( !isDryRun ) {
    try {
      await Version.createIndex(
        { appId: 1, versionCode: 1, variant: 1 },
        { unique: true, name: 'appId_1_versionCode_1_variant_1' }
      );
      log('  ok: appId_1_versionCode_1_variant_1');
    } catch (e) {
      log('  FAIL: appId_1_versionCode_1_variant_1 ->', e.message);
    }
    try {
      await Version.createIndex(
        { appId: 1, versionCode: 1, md5: 1 },
        {
          unique: true,
          partialFilterExpression: { md5: { $type: 'string' } },
          name: 'appId_1_versionCode_1_md5_1_partial',
        }
      );
      log('  ok: appId_1_versionCode_1_md5_1_partial');
    } catch (e) {
      log('  FAIL: md5 partial unique ->', e.message);
    }
  } else {
    log('  (dry-run) would create indexes');
  }

  await mongoose.disconnect();
  log('done');
}

//流式 md5,避免大包 OOM
function md5OfFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

main().catch(err => {
  console.error('migration failed:', err);
  process.exit(1);
});
