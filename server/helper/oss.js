/**
 * OSS helper:封装 hobbit-oss-sdk(VVOS).
 *
 * 核心契约:
 * - isEnabled(): 当且仅当配置齐全(enabled=true 且 access/secret key 存在)时返回 true
 * - buildKey(...segments): 拼接出最终的 OSS key,自动剔除多余的 / 并加上全局前缀
 * - buildPublicUrl(key): 给 key 加上对外可访问的 URL 前缀
 * - putFile(key, fullname): 把本地文件上传到 OSS,返回 { key, url, exists }
 *   exists=true 表示同 key 已存在且未覆盖(对齐 hobbit-oss-client 的 skip 语义)
 *
 * 默认对齐 hobbit-oss-client 的 STATIC 通道(域名 https://s.vipkidstatic.com).
 *
 * hobbit-oss-sdk 是 vipkid 内部 git 仓库,通过 git+ssh 在内网环境(CI / 内网机器)
 * 由 npm install 拉取;懒加载是为了让早期模块初始化错误能定位到第一次真正调用处.
 */

const fs = require('fs');
const config = require('../config').default;

const oss = config.oss || {};

let _hobbit = null;
function getSdk() {
  if (_hobbit) return _hobbit;
  _hobbit = require('hobbit-oss-sdk');
  return _hobbit;
}

function isEnabled() {
  return Boolean(oss.enabled && oss.accessKey && oss.secretKey);
}

//标准化:剔除每段首尾 / 与空段,拼成不带首 / 的 key
function buildKey(...segments) {
  return [oss.keyPrefix, ...segments]
    .filter(s => s != null && s !== '')
    .map(s => String(s).replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');
}

function buildPublicUrl(key) {
  if (!key) return '';
  return `${oss.urlPrefix}/${key}`;
}

/**
 * 上传一个本地文件到 OSS.大文件由 SDK 内部按 4MB 自动分片.
 *
 * 注意 hobbit-oss-sdk 内部 vendorSDK/aliyun/entry.js 的 put 实现里调用 async 函数
 * (directUpFile/sliceUpFile)时既没 await 也没 .catch,一旦 ali-oss 抛错(403/网络等)
 * 异常就会变成 unhandledRejection 冒泡到进程级,callback 永远不会被触发.
 * 这里通过两道防线把异常关联回本次调用:
 *  1) 超时强制 reject,避免 SDK 失败时 Promise 永远 pending
 *  2) 作用域内监听 unhandledRejection,捕获到就转发 reject 并移除监听
 * @param {string} key  OSS 上的 key(不含 bucket/host),例如 fe-static/fabu/xxx.apk
 * @param {string} fullname  本地完整路径
 * @returns {Promise<{key:string,url:string,exists:boolean}>}
 */
function putFile(key, fullname) {
  const sdk = getSdk();
  const stat = fs.statSync(fullname);
  const timeoutMs = oss.timeout || 600000;

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      process.removeListener('unhandledRejection', onUnhandled);
    };
    const safeResolve = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const safeReject = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err && err.message || err)));
    };
    //SDK 内部 async 抛错时由 unhandledRejection 兜回来,转成本次调用的 reject
    const onUnhandled = (reason) => {
      safeReject(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    timer = setTimeout(() => {
      safeReject(new Error(`OSS upload timeout after ${timeoutMs}ms (key=${key})`));
    }, timeoutMs);

    try {
      sdk(
        {
          cover: oss.cover,
          hostname: oss.vvosHostname,
          port: oss.vvosPort,
          accessKey: oss.accessKey,
          secretKey: oss.secretKey,
          storage: oss.storage,
          timeout: oss.timeout,
          files: {
            [key]: { fullname, fileSize: stat.size },
          },
        },
        (err, data) => {
          if (err) {
            return safeReject(err);
          }
          if (data && data.success === false) {
            return safeReject(new Error(data.message || 'OSS upload failed'));
          }
          //对齐 hobbit-oss-client:success && exists 表示同名跳过,未真正覆盖
          safeResolve({ key, url: buildPublicUrl(key), exists: Boolean(data && data.exists) });
        }
      );
    } catch (e) {
      safeReject(e);
    }
  });
}

/**
 * 尝试从 OSS 删除一个 key.
 *
 * 背景:
 * - hobbit-oss-sdk 是公司内部 SDK,主入口是函数式调用 sdk(opts, cb),
 *   opts.files 提供则上传;它对外文档化的删除接口未在仓库内沉淀,
 *   不同版本可能暴露 sdk.delete / sdk.remove / opts.action='delete' 之一.
 * - 这里采用 best-effort:
 *   1) 优先尝试 sdk(opts, cb) 形式 (action='delete' 或 files 为空但 deleteKeys 提供)
 *   2) 退化到 sdk.delete?.(opts, cb) 这种命名空间方法
 *   3) 都不可用时仅打 warn,返回 { ok: false, skipped: true },不抛错
 * - 套了与 putFile 一致的两道防线 (timeout + unhandledRejection),避免 SDK
 *   内部 async 抛错导致进程级 unhandledRejection.
 *
 * 调用方期望:覆盖上传时即使删除失败也不该回滚整个流程 (DB 已经走完,新文件也已上传).
 * 因此调用方应 catch 并降级为 warn,不要 rethrow.
 *
 * @param {string} key
 * @returns {Promise<{ok:boolean, key:string, skipped?:boolean, error?:string}>}
 */
function deleteKey(key) {
  if ( !key ) return Promise.resolve({ ok: false, key, skipped: true, error: 'empty key' });
  const sdk = getSdk();
  const timeoutMs = oss.timeout || 600000;

  return new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if ( timer ) clearTimeout(timer);
      process.removeListener('unhandledRejection', onUnhandled);
    };
    const safeResolve = (value) => {
      if ( settled ) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const onUnhandled = (reason) => {
      safeResolve({ ok: false, key, error: String(reason && reason.message || reason) });
    };
    process.on('unhandledRejection', onUnhandled);

    timer = setTimeout(() => {
      safeResolve({ ok: false, key, error: `OSS delete timeout after ${ timeoutMs }ms (key=${ key })` });
    }, timeoutMs);

    const cb = (err, data) => {
      if ( err ) return safeResolve({ ok: false, key, error: String(err.message || err) });
      if ( data && data.success === false ) {
        return safeResolve({ ok: false, key, error: data.message || 'OSS delete failed' });
      }
      safeResolve({ ok: true, key });
    };

    const baseOpts = {
      hostname: oss.vvosHostname,
      port: oss.vvosPort,
      accessKey: oss.accessKey,
      secretKey: oss.secretKey,
      storage: oss.storage,
      timeout: oss.timeout,
    };

    try {
      //旧版 babel-preset-env 不支持对象 spread,这里用 Object.assign 显式合并 baseOpts
      //尝试一: 命名空间方法 sdk.delete(opts, cb)
      if ( typeof sdk.delete === 'function' ) {
        return sdk.delete(Object.assign({}, baseOpts, { keys: [ key ] }), cb);
      }
      //尝试二: action='delete' 形式
      sdk(
        Object.assign({}, baseOpts, { action: 'delete', keys: [ key ] }),
        (err, data) => {
          if ( err ) {
            //SDK 不识别 action=delete 时通常会回错,这里降级为 skipped 而非真错,
            //避免 controller 因为"覆盖时旧文件没删掉"就把整个上传判定为失败.
            return safeResolve({ ok: false, key, skipped: true, error: String(err.message || err) });
          }
          cb(null, data);
        }
      );
    } catch (e) {
      safeResolve({ ok: false, key, skipped: true, error: String(e.message || e) });
    }
  });
}

module.exports = {
  isEnabled,
  buildKey,
  buildPublicUrl,
  putFile,
  deleteKey,
};
