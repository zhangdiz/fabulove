import {
  request,
  summary,
  body,
  tags,
  middlewares,
  description,
  formData,
  responses,
  query,
  path as rpath
} from '../swagger';
import config from '../config';

const Team = require('../model/team');
const Version = require('../model/version');
const App = require('../model/app_model');
const multer = require('koa-multer');
const fs = require('fs');
const crypto = require('crypto')
const path = require('path');
const os = require('os');
const { v4: uuidV4 } = require('uuid');
const apkParser3 = require('../library/apkparser/apkparser');
const unzip = require('unzipper');
const etl = require('etl');
const AppInfoParser = require('app-info-parser');
const { compose, maxBy, filter, get } = require('lodash/fp');
const text2png = require('text2png');
const ApkReader = require('adbkit-apkreader');
const mustache = require('mustache');

const { writeFile, readFile, responseWrapper, exec } = require('../helper/util');
const oss = require('../helper/oss');

const tempDir = path.join(config.fileDir, 'temp');
const uploadDir = path.join(config.fileDir, 'upload');
const plistTemplatePath = path.join(__dirname, '..', 'templates', 'template.plist');

createFolderIfNeeded(tempDir);

const uploadPrefix = 'upload';

//variant 字段格式: 字母数字 / . _ - / 长度 1-64,与 model 端保持一致
const VARIANT_REGEX = /^[A-Za-z0-9._\-\/]{1,64}$/;

//流式计算 md5,避免大文件 readFileSync 撑爆内存
function md5OfFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

//静默删除本地文件,仅供清理临时文件用
function safeUnlink(p) {
  if ( !p ) return;
  try { fs.unlinkSync(p); } catch (_) { /* ignore */ }
}

//递归创建目录(Node 原生支持 recursive,无需 mkdirp,避免 mkdirp v3 的导出变更兼容问题)
function createFolderIfNeeded(p) {
  if ( !fs.existsSync(p) ) {
    fs.mkdirSync(p, { recursive: true });
  }
  return Promise.resolve();
}

//业务异常: 让 helper/rest.js 在响应里透传 code/detail/httpStatus
function throwBiz(httpStatus, code, message, detail) {
  const e = new Error(message);
  e.httpStatus = httpStatus;
  e.code = code;
  if ( detail !== undefined ) e.detail = detail;
  throw e;
}

const storage = multer.diskStorage({
  destination: tempDir,
  filename: (req, file, cb) => cb(null, `${ Date.now() }-${ file.originalname }`)
});

const tag = tags([ '上传' ]);
const upload = multer({ storage });

module.exports = class UploadRouter {
  @request('post', '/api/apps/{teamId}/upload')
  @summary('上传apk或者ipa文件到服务器')
  @tag
  @formData({
    file: {
      type: 'file',
      required: 'true',
      description: 'upload file, get url'
    },
    variant: {
      type: 'string',
      required: true,
      description: '同 versionCode 下"这一路包是干嘛的"语义化标签 (例: main / feature/login / qa);仅允许字母数字与 . _ - / ,长度 1-64'
    },
    overwrite: {
      type: 'string',
      required: false,
      description: '当 (versionCode, variant) 已存在时是否覆盖,值为 "true" 时硬删除旧版本+OSS 文件后新建;否则返回 409 VARIANT_EXISTS'
    },
    buildName: {
      type: 'string',
      required: false,
      description: '兼容老客户端,等同 variant;若同时给了 variant 以 variant 为准。一个发版周期后将下线'
    }
  })
  @rpath({ teamId: { type: 'string', required: true } })
  @middlewares([ upload.single('file') ])
  static async upload(ctx, next) {
    const file = ctx.req.file;
    const { teamId } = ctx.validatedParams;
    const reqBody = ( ctx.req.body || {} );
    //兼容期: 老客户端可能仍在传 buildName,把它兜底当 variant
    const rawVariant = reqBody.variant || reqBody.buildName || '';
    const overwrite = reqBody.overwrite === 'true' || reqBody.overwrite === true;
    const variant = normalizeVariant(rawVariant);//空/非法直接抛 400

    const team = await Team.findById(teamId);
    if ( !team ) {
      //文件已经被 multer 落到 tempDir,这里抛错前清理掉
      if ( file && file.path ) safeUnlink(file.path);
      throwBiz(404, 'TEAM_NOT_FOUND', '没有找到该团队');
    }

    const result = await parseAppAndInsertToDB(file, ctx.state.user.data, team, variant, overwrite);

    if ( result.app.autoPublish ) {
      //自动发布: 把当前 variant 标记为 released;
      //App 级 release 快照仅在该 App 当前没有任何 released Version 时才更新,
      //避免某个非 main variant 误把 App 列表卡片的"当前版本"踢走
      await Version.updateOne({ _id: result.version._id }, { released: true });
      result.version.released = true;
      const releasedCount = await Version.countDocuments({ appId: result.app._id, released: true });
      if ( releasedCount <= 1 ) {
        //旧版 babel-preset-env (v1.x) 不支持对象 spread,
        //只能预先组装好对象再 updateOne
        const appUpdate = {
          releaseVersionId: result.version._id,
          releaseVersionCode: result.version.versionCode,
        };
        if ( !result.app.defaultVariant ) {
          appUpdate.defaultVariant = variant;
        }
        await App.updateOne({ _id: result.app._id }, appUpdate);
      }
    }
    ctx.body = responseWrapper(result);
  }
};

//规范化 variant: trim + 必填 + 字符规范
function normalizeVariant(name) {
  const v = ( name == null ? '' : String(name) ).trim();
  if ( !v ) {
    throwBiz(400, 'MISSING_VARIANT', 'variant 必填,请填写该包的用途/功能标签 (例: main / feature/login)');
  }
  if ( !VARIANT_REGEX.test(v) ) {
    throwBiz(400, 'INVALID_VARIANT_FORMAT', 'variant 仅允许字母数字与 . _ - / 字符,长度 1-64');
  }
  return v;
}

//把 variant 转成可用于文件名/OSS key 的安全字符串
function variantSlug(name) {
  return String(name).replace(/[^a-zA-Z0-9._-]/g, '_');
}

//从一条已存在的 Version 里挑出"摘要字段"返回给前端弹窗展示
function pickExisting(v) {
  if ( !v ) return null;
  return {
    _id: v._id,
    md5: v.md5,
    variant: v.variant || v.buildName || '',
    versionCode: v.versionCode,
    versionStr: v.versionStr,
    uploader: v.uploader,
    uploadAt: v.uploadAt,
    downloadUrl: v.downloadUrl,
    size: v.size,
  };
}

function randomShortToken() {
  return Math.random().toString(36).substring(2, 5) + Math.random().toString(36).substring(2, 5);
}

//为 Version 生成全局唯一 shortUrl;最多重试 5 次,极端情况降级到时间戳保底
async function uniqueVersionShortUrl() {
  for (let i = 0; i < 5; i++) {
    const candidate = randomShortToken();
    const exists = await Version.findOne({ shortUrl: candidate }).select('_id').lean();
    if ( !exists ) return candidate;
  }
  return Date.now().toString(36);
}

//覆盖场景下的"硬删除": DB + OSS + 本地文件,失败仅 warn 不阻塞主流程
async function deleteOldVersion(oldVersion) {
  if ( !oldVersion ) return;
  if ( oss.isEnabled() ) {
    try {
      //ossPkgKey/ossPlistKey 是新代码补的字段,老数据可能没有 -> 退化为只删 DB+本地
      if ( oldVersion.ossPkgKey ) {
        const r = await oss.deleteKey(oldVersion.ossPkgKey);
        if ( !r.ok ) console.warn('[upload] delete OSS pkg key:', r.error);
      }
      if ( oldVersion.ossPlistKey ) {
        const r = await oss.deleteKey(oldVersion.ossPlistKey);
        if ( !r.ok ) console.warn('[upload] delete OSS plist key:', r.error);
      }
    } catch (e) {
      console.warn('[upload] delete OSS old key threw:', e && e.message);
    }
  }
  //本地相对路径 'upload/<teamId>/<platform>/<file>' 兜底删除
  if ( oldVersion.downloadUrl && !/^https?:\/\//i.test(oldVersion.downloadUrl) ) {
    const local = path.join(config.fileDir, oldVersion.downloadUrl.replace(/^upload[\/\\]/, ''));
    safeUnlink(local);
  }
  await Version.deleteOne({ _id: oldVersion._id });
}

async function parseAppAndInsertToDB(file, user, team, variant, overwrite) {
  let version;
  const filePath = file.path;
  let parser, extractor;
  if ( path.extname(filePath) === '.ipa' ) {
    parser = parseIpa;
    extractor = extractIpaIcon;
  } else if ( path.extname(filePath) === '.apk' ) {
    parser = parseApk;
    extractor = extractAPKIconV2;
  } else {
    safeUnlink(filePath);
    throwBiz(400, 'INVALID_FILE_TYPE', '文件类型有误,仅支持IPA或者APK文件的上传.');
  }

  //解析包基础信息 + 提前算 md5 用于查重 (流式,大包不会撑爆内存)
  const info = await parser(filePath);
  const fileMd5 = await md5OfFile(filePath);

  //--- 去重: 在做 OSS 上传/icon 提取/文件移动之前先挡住,避免无谓 IO ---
  const existingApp = await App.findOne({
    platform: info.platform, bundleId: info.bundleId, ownerId: team._id
  });

  let oldVersionToReplace = null;
  if ( existingApp ) {
    //1) md5 防同内容重传 (任何 variant 下都拒绝)
    const dupByMd5 = await Version.findOne({
      appId: existingApp.id, versionCode: info.versionCode, md5: fileMd5,
    });
    if ( dupByMd5 ) {
      safeUnlink(filePath);
      throwBiz(409, 'DUPLICATE_CONTENT',
        `同内容包已存在 (versionCode=${ info.versionCode }, variant=${ dupByMd5.variant || dupByMd5.buildName || '' })`,
        { existing: pickExisting(dupByMd5) });
    }
    //2) variant 唯一性: overwrite=true 走硬删除分支,否则 409 让前端弹窗
    const dupByVariant = await Version.findOne({
      appId: existingApp.id, versionCode: info.versionCode, variant,
    });
    if ( dupByVariant ) {
      if ( !overwrite ) {
        safeUnlink(filePath);
        throwBiz(409, 'VARIANT_EXISTS',
          `当前 variant 已存在 (versionCode=${ info.versionCode }, variant=${ variant })`,
          { existing: pickExisting(dupByVariant) });
      }
      oldVersionToReplace = dupByVariant;
    }
  }

  //包文件名带 variantSlug 后缀,避免同 versionCode 多 variant 互相覆盖
  const slug = variantSlug(variant);
  const fileName = info.bundleId + '_' + info.versionStr + '_' + info.versionCode + '__' + slug;

  //解析icon图标(写到本地 uploadDir/<team>/icon/...,后续按需上传 OSS)
  /**
   * @type {{success: boolean, fileName: string}}
   */
  const icon = await extractor(filePath, fileName, team);

  //本地落盘:无论 OSS 是否开启,都先落到本地,便于上传/失败兜底
  const fileRelatePath = path.join(team.id, info.platform);
  await createFolderIfNeeded(path.join(uploadDir, fileRelatePath));
  const fileRealPath = path.join(uploadDir, fileRelatePath, fileName + path.extname(filePath));
  fs.renameSync(filePath, fileRealPath);

  const fileSize = fs.statSync(fileRealPath).size;

  const localPkgPath = path.join(uploadPrefix, fileRelatePath, fileName + path.extname(filePath));
  const localIconPath = path.join(uploadPrefix, icon.fileName);
  const absoluteIconPath = path.join(uploadDir, icon.fileName);

  //默认走本地相对路径(老逻辑)
  info.downloadUrl = localPkgPath;
  info.variant = variant;
  info.buildName = variant; //兼容期 alias,迁移完后可在 model 删
  let resolvedIconUrl = localIconPath;
  let ossPkgKey = null;
  let ossPlistKey = null;

  //开启 OSS 时:把包 + icon 推到 OSS,DB 里存完整 URL,本地文件清理
  if ( oss.isEnabled() ) {
    let tmpPlistPath = null;
    try {
      const pkgKey = oss.buildKey(team.id, info.platform, fileName + path.extname(filePath));
      const pkgRes = await oss.putFile(pkgKey, fileRealPath);
      info.downloadUrl = pkgRes.url;
      ossPkgKey = pkgKey;

      if ( fs.existsSync(absoluteIconPath) ) {
        const iconKey = oss.buildKey(team.id, 'icon', path.basename(icon.fileName));
        const iconRes = await oss.putFile(iconKey, absoluteIconPath);
        resolvedIconUrl = iconRes.url;
      }

      //iOS 专属:同步把 plist 也丢到 OSS,这样 OTA 安装链路 (itms-services -> plist -> ipa) 全程都在 OSS,
      //fabu 服务器无需公网 HTTPS,iPhone 直接从 s.vipkidstatic.com 拉一切.
      if ( info.platform === 'ios' ) {
        const plistTemplate = fs.readFileSync(plistTemplatePath, 'utf8');
        const plistContent = mustache.render(plistTemplate, {
          appName: info.appName || info.bundleName || info.bundleId,
          bundleID: info.bundleId,
          versionStr: info.versionStr,
          downloadUrl: pkgRes.url,
          iconUrl: resolvedIconUrl,
        });
        tmpPlistPath = path.join(tempDir, `${ Date.now() }_${ fileName }.plist`);
        fs.writeFileSync(tmpPlistPath, plistContent, 'utf8');
        const plistKey = oss.buildKey(team.id, info.platform, fileName + '.plist');
        const plistRes = await oss.putFile(plistKey, tmpPlistPath);
        //installUrl 直接指向 OSS plist; appDetail 的 plist 路由仍保留作为兜底/调试入口
        info.installUrl = `itms-services://?action=download-manifest&url=${ plistRes.url }`;
        ossPlistKey = plistKey;
      }

      //OSS 上传成功后清理本地文件,避免占用磁盘
      safeUnlink(fileRealPath);
      safeUnlink(absoluteIconPath);
      safeUnlink(tmpPlistPath);
    } catch (e) {
      //OSS 失败时清理本地包,抛错让用户重试,避免残留脏数据
      safeUnlink(fileRealPath);
      safeUnlink(absoluteIconPath);
      safeUnlink(tmpPlistPath);
      throwBiz(500, 'OSS_UPLOAD_FAILED', `上传到 OSS 失败: ${ e.message || e }`);
    }
  }

  //--- 覆盖时硬删除旧 Version (仅在新文件已就位之后,确保中间不会出现"两个都没"窗口) ---
  if ( oldVersionToReplace ) {
    await deleteOldVersion(oldVersionToReplace);
  }

  let app = existingApp;
  if ( !app ) {
    info.creator = user.username;
    info.creatorId = user._id;
    info.icon = resolvedIconUrl;
    info.shortUrl = randomShortToken();
    info.defaultVariant = variant;//首次上传的 variant 作为该 App 默认入口
    app = new App(info);
    app.ownerId = team._id;
    app.currentVersion = info.versionCode;
    await app.save();
  }

  info.uploader = user.username;
  info.uploaderId = user._id;
  info.size = fileSize;
  info.icon = resolvedIconUrl;
  if ( ossPkgKey ) info.ossPkgKey = ossPkgKey;
  if ( ossPlistKey ) info.ossPlistKey = ossPlistKey;
  version = new Version(info);
  version.md5 = fileMd5;
  version.appId = app._id;
  //per-variant 独立短链,UI/分享链都按 Version 维度走
  version.shortUrl = await uniqueVersionShortUrl();
  if ( app.platform === 'ios' ) {
    //优先使用 OSS 上的 plist (info.installUrl 已是 itms-services://...&url=<OSS plist>);
    //OSS 未启用或非 OSS 路径回退到服务端 plist 路由
    version.installUrl = info.installUrl || mapInstallUrl(app.id, version.id)
  } else {
    //Android 直接给浏览器一个可下载链接(本地相对/OSS 完整 URL 都行)
    version.installUrl = info.downloadUrl
  }

  try {
    await version.save();
  } catch (e) {
    //并发上传同一 (versionCode, variant) 时可能命中 unique 约束;
    //也可能命中 (versionCode, md5) partial unique
    if ( e && e.code === 11000 ) {
      const keyPattern = e.keyPattern || {};
      if ( keyPattern.md5 ) {
        throwBiz(409, 'DUPLICATE_CONTENT',
          `同内容包已存在 (versionCode=${ info.versionCode })`,
          { existing: null });
      }
      throwBiz(409, 'VARIANT_EXISTS',
        `当前版本已存在 (versionCode=${ info.versionCode }, variant=${ variant })`,
        { existing: null });
    }
    throw e;
  }
  return { 'app': app, 'version': version }
}

///映射可安装的app下载地址
function mapInstallUrl(appId, versionId) {
  return `itms-services://?action=download-manifest&url=${ config.baseUrl }/api/plist/${ appId }/${ versionId }`;
}

///移动相关信息到指定目录
function storeInfo(filename, guid) {
  let new_path;
  if ( path.extname(filename) === '.ipa' ) {
    new_path = path.join(ipasDir, guid + '.ipa');
  } else if ( path.extname(filename) === '.apk' ) {
    new_path = path.join(apksDir, guid + '.apk');
  }
  fs.rename(filename, new_path);
}

///解析ipa
function parseIpa(filename) {
  const parser = new AppInfoParser(filename);

  return new Promise((resolve, reject) => {
    parser.parse().then(result => {
      const info = {};
      info.platform = 'ios'
      info.bundleId = result.CFBundleIdentifier
      info.bundleName = result.CFBundleName
      info.appName = result.CFBundleDisplayName
      if ( typeof ( info.appName ) == 'undefined' || info.appName == null || info.appName === '' ) {
        info.appName = info.bundleName
      }
      info.versionStr = result.CFBundleShortVersionString
      info.versionCode = result.CFBundleVersion
      info.iconName = result.CFBundleIcons ? result.CFBundleIcons.CFBundlePrimaryIcon.CFBundleIconName : '';
      try {
        const environment = result.mobileProvision.Entitlements['aps-environment']
        const active = result.mobileProvision.Entitlements['beta-reports-active']
        if ( environment === 'production' ) {
          info.appLevel = active ? 'appstore' : 'enterprise'
        } else {
          info.appLevel = 'develop'
        }
      } catch (err) {
        info.appLevel = 'develop'
      }
      resolve(info)
    })

  })
}

async function generatePngWithText(iconPath, name) {
  return new Promise((resolve, reject) => {
    fs.writeFileSync(
      iconPath,
      text2png(name, {
        backgroundColor: 'black',
        color: 'white',
        font: '80px Futura',
        lineSpacing: 10,
        padding: 200,
      }),
      { encoding: 'utf8', flag: 'w' });
    resolve()
  })
}

///解析ipa icon
async function extractIpaIcon(filename, guid, team) {
  let ipaInfo = await parseIpa(filename)
  let iconName = ipaInfo.iconName || 'AppIcon';
  let tmpOut = tempDir + '/{0}.png'.format(guid)
  let found = false
  let buffer = fs.readFileSync(filename)
  let data = await unzip.Open.buffer(buffer)
  await new Promise(async (resolve, reject) => {
    data.files.forEach(file => {
      if ( file.path.indexOf(iconName + '60x60@2x.png') !== -1 ) {
        found = true;
        file.stream()
          .pipe(fs.createWriteStream(tmpOut))
          .on('error', reject)
          .on('finish', resolve);
      }
    });
    if ( !found ) {
      found = true
      await generatePngWithText(tmpOut, ipaInfo.bundleName || ipaInfo.appName)
      resolve()
    }
  }).catch(() => {
    return Promise.reject('upload failure');
  });

  if ( !found ) {
    throw ( new Error('can not find icon') );
  }

  let pngdefryDir = path.join(__dirname, '..', 'library/pngdefry');
  //写入成功判断icon是否是被苹果破坏过的图片
  let exeName = '';
  if ( os.type() === 'Darwin' ) {
    exeName = 'pngfy-osx';
  } else if ( os.type() === 'Linux' ) {
    exeName = 'pngfy-linux';
  } else {
    throw new Error('Unknown OS!');
  }

  let { stderr, stdout } = await exec(path.join(pngdefryDir, exeName + ' -s _tmp ', tmpOut));
  if ( stderr ) {
    throw stderr;
  }
  //执行pngdefry -s xxxx.png 如果结果显示"not an -iphone crushed PNG file"表示改png不需要修复
  let iconRelatePath = path.join(team.id, '/icon');
  let iconSuffix = '/' + guid + '_i.png';
  await createFolderIfNeeded(path.join(uploadDir, iconRelatePath));
  if ( stdout.indexOf('not an -iphone crushed PNG file') !== -1 ) {
    await fs.renameSync(tmpOut, path.join(uploadDir, iconRelatePath, iconSuffix));
    return { 'success': true, 'fileName': iconRelatePath + iconSuffix };
  }
  await fs.unlinkSync(tmpOut);
  fs.renameSync(tempDir + '/{0}_tmp.png'.format(guid), path.join(uploadDir, iconRelatePath, iconSuffix));
  return { 'success': true, 'fileName': iconRelatePath + iconSuffix };

}

///解析apk
function parseApk(filename) {

  const parser = new AppInfoParser(filename);

  return new Promise((resolve, reject) => {
    parser.parse().then(result => {
      let label = undefined;

      if ( result.application && result.application.label && result.application.label.length > 0 ) {
        label = result.application.label[0];
      }

      if ( label ) {
        label = label.replace(/'/g, '');
      }
      let appName = ( result['application-label'] || result['application-label-zh-CN'] || result['application-label-es-US'] ||
        result['application-label-zh_CN'] || result['application-label-es_US'] || label || 'unknown' );

      let info = {
        'appName': appName.replace(/'/g, ''),
        'versionCode': Number(result.versionCode),
        'bundleId': result.package,
        'versionStr': result.versionName,
        'platform': 'android'
      };
      resolve(info);
    }).catch(err => {
      console.log('err ----> ', err);
    });
  });
}

function extractAPKIconV2(filepath, guid, team) {
  let iconDir = path.join(uploadDir, team.id, 'icon');
  let realPath = path.join(team.id, 'icon', '/{0}_a.png'.format(guid));

  return new Promise(async (resolve, reject) => {
    const parser = new AppInfoParser(filepath) // or xxx.ipa
    const parserResult = await parser.parse()
    if ( parserResult.icon ) {
      // 可能会包含 xml 文件
      let largestIcon = parserResult.application.icon.filter(name => name.endsWith('.png') || name.endsWith('.webp')).pop()

      const reader = await ApkReader.open(filepath)
      const png = await reader.readContent(largestIcon)

      await createFolderIfNeeded(iconDir);
      let tempOut = path.join(uploadDir, realPath);

      fs.writeFile(tempOut, png, (err) => {
        resolve({ 'success': true, fileName: realPath });
      })
    } else {
      generatePngWithText(realPath, parserResult.application.label.pop()).then(() => {
        resolve({ 'success': true, fileName: realPath });
      })
    }
  })
}

/**
 * 解析apk icon
 * @param filepath
 * @param guid
 * @param team
 * @returns {Promise<{success:boolean, fileName:string}>}
 */
function extractApkIcon(filepath, guid, team) {
  return new Promise((resolve, reject) => {
    apkParser3(filepath, async (err, data) => {
      let iconPath = false;
      const iconSize = [ 640, 320, 240, 160 ];
      for (const i in iconSize) {
        if ( typeof data['application-icon-' + iconSize[i]] !== 'undefined' ) {
          iconPath = data['application-icon-' + iconSize[i]];
          break;
        }
      }
      if ( !iconPath ) {
        throw ( 'can not find app icon' );
      }
      // res/mipmap-anydpi-v26/ic_launcher.xml 解析不行
      //TODO:[answer] png 或者 webp, 需要判断下
      iconPath = 'res/mipmap-xxxhdpi-v4/ic_launcher.png';

      iconPath = iconPath.replace(/'/g, '');
      let iconDir = path.join(uploadDir, team.id, 'icon');
      let realPath = path.join(team.id, 'icon', '/{0}_a.png'.format(guid));
      await createFolderIfNeeded(iconDir);
      let tempOut = path.join(uploadDir, realPath);
      let { ext, dir } = path.parse(iconPath);
      // 获取到最大的png的路径
      let maxSizePath;

      const initialPromise = ext === '.xml' ?
        unzip.Open.file(filepath).then(directory => {
          const getMaxSizeImagePath = compose(
            get('path'),
            maxBy('compressedSize'),
            filter(entry => entry.path.indexOf(dir) >= 0 && entry.path.indexOf('.png') >= 0),
            get('files')
          );
          maxSizePath = getMaxSizeImagePath(directory);
        })
        :
        new Promise((resolve) => resolve());

      initialPromise.then(() => {
        try {
          fs.createReadStream(filepath)
            // TODO: [answer] apk parse 报错, 换新的 apk 解析方式
            .pipe(unzip.Parse())
            .pipe(etl.map(entry => {
              // 适配iconPath为ic_launcher.xml的情况
              const entryPath = entry.path;
              const isXml = entryPath.indexOf('.xml') >= 0;
              if ( ( !isXml && entryPath.indexOf(iconPath) !== -1 ) || ( isXml && entry.path.indexOf(maxSizePath) !== -1 ) ) {
                console.log('entry if:', entry.path)
                entry.pipe(etl.toFile(tempOut));
                resolve({ 'success': true, fileName: realPath });
              } else {
                resolve({ 'success': true, fileName: realPath });
                entry.autodrain().on('error', (err) => {
                  console.log('entry error:', err);
                });
              }
            }));
        } catch (e) {
          console.log('create read stream error:', e);
          reject(e);
        }
      }).catch((err) => {
        console.log('initialPromise err:', err)
      });
    });
  });
}

///格式化输入字符串 /用法: "node{0}".format('.js'), 返回'node.js'
String.prototype.format = function () {
  let args = arguments;
  return this.replace(/\{(\d+)\}/g, function (s, i) {
    return args[i];
  });
};
