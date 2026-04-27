const mongoose = require('../helper/db');
const Schema = mongoose.Schema;

//variant 字段格式:字母/数字/点/下划线/中划线/斜杠 (兼容 'feature/login' 这类),长度 1-64
const VARIANT_REGEX = /^[A-Za-z0-9._\-\/]{1,64}$/;

const versionSchema = new Schema({
    appId: String, //该版本的应用的id
    bundleId: {
        type: String,
        index: true
    },
    icon: String,
    versionStr: String,
    versionCode: String,
    //同 versionCode 下"这一路包是干嘛的"语义化标签,例: main / feature/login / qa
    //必填且无默认值,逼上传者主动想清楚;UI 上提供"该 App 历史 variant"下拉建议
    variant: {
        type: String,
        required: true,
        trim: true,
        maxlength: 64,
        validate: {
            validator: v => typeof v === 'string' && VARIANT_REGEX.test(v),
            message: 'variant 仅允许字母数字与 . _ - / 字符,长度 1-64'
        }
    },
    //旧字段:迁移期保留作为兼容/回滚锚点,新代码不再读写;一个发版周期后删除
    buildName: {
        type: String,
        trim: true,
        maxlength: 64
    },
    released: { //该 build 是否对外生效,可多个版本同时 true
        type: Boolean,
        default: false,
        index: true
    },
    uploadAt: {
        type: Date,
        default: Date.now
    },
    uploader: String,
    uploaderId: String,
    size: Number,
    active: Boolean,
    downloadUrl: String,
    downloadCount: { type: Number, default: 0 },
    fileDownloadUrl: String, //源文件下载地址
    installUrl: String, //应用包安装地址
    //variant 级独立短链(/s/:shortUrl 或 /api/version/short/:shortUrl)
    //sparse:首次落库可能尚未生成,允许 null;unique 保证全局不重复
    shortUrl: {
        type: String,
        unique: true,
        sparse: true
    },
    showOnDownloadPage: { type: Boolean, default: false },
    appLevel: String,
    changelog: String,
    md5: String,
    hidden: { type: Boolean, default: false },
    updateMode: { type: String, default: 'normal', enum: ['silent', 'normal', 'force'] },
    //OSS 启用时记录该 Version 在 OSS 上的 key,覆盖上传时用于精确定位旧文件并删除;
    //OSS 关闭时为空字符串,deleteOldVersion 走本地路径兜底.
    ossPkgKey: { type: String, default: '' },
    ossPlistKey: { type: String, default: '' },
});

//业务唯一:同应用同 versionCode 下,variant 不能重复
versionSchema.index({ appId: 1, versionCode: 1, variant: 1 }, { unique: true });

//防误传:同应用同 versionCode 下,md5 不能重复 (md5 非空时才校验,partial index)
//注意:旧索引 {appId, versionCode, buildName} 仍存在于线上 MongoDB 中,
//必须由迁移脚本显式 dropIndex 后,本处的新索引才能彻底接管.
versionSchema.index(
    { appId: 1, versionCode: 1, md5: 1 },
    { unique: true, partialFilterExpression: { md5: { $type: 'string' } } }
);

module.exports = mongoose.model('Version', versionSchema);
