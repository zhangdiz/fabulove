const mongoose = require('../helper/db')
const Schema = mongoose.Schema
const Version = require('./version');

var appSchema = new Schema({
    platform: {
        type: String
    },
    bundleId: {
        type: String,
        index: true
    },
    bundleName: {
        type: String
    },
    appName: String,
    currentVersion: {
        type: String
    },
    creatorId: String,
    creator: String,
    createAt: {
        type: Date,
        default: Date.now
    },
    icon: {
        type: String
    },
    describe: {
        type: String
    },
    updateAt: {
        type: Date
    },
    shortUrl: {
        type: String,
        unique: true
    },
    autoPublish: { //是否自动发布
        type: Boolean,
        default: false
    },
    installWithPwd: {
        type: Boolean,
        default: false
    },
    installPwd: {
        type: String
    },
    appLevel: String,
    ownerId: String,
    changelog: String,
    updateMode: {
        type: String,
        default: 'silent',
        enum: ['silent', 'normal', 'force']
    },
    //per-variant 改造后:这两个字段语义弱化为"最近一次任意 variant 的发布快照",
    //仅供 App 列表卡片做轻量展示;真正的"该 variant 当前发布版本"由 Version.released 自身决定.
    releaseVersionCode: String, //最近一次发布的 versionCode (任意 variant)
    releaseVersionId: String, //最近一次发布的 Version._id (任意 variant)
    //App 详情/卡片首屏要展示哪条 variant 的最新版,主要影响列表页摘要与对外短链跳转默认值.
    //上传时若该 App 还没有 defaultVariant,则取本次上传的 variant.
    defaultVariant: { type: String, default: '' },
    grayReleaseVersionId: String,
    totalDownloadCount: { type: Number, default: 0 },
    todayDownloadCount: {
        date: { type: Date, default: Date.now },
        count: { type: Number, default: 0 }
    },
    grayStrategy: {
        ipType: {
            type: String,
            enum: ['black', 'white'],
            default: 'black'
        },
        ipList: [String],
        downloadCountLimit: Number,
        updateMode: {
            type: String,
            default: 'silent',
            enum: ['silent', 'normal', 'force']
        }
    },
    showHistory: { //是否展示历史版本
        type: Boolean,
        default: true
    },
})

// appSchema.virtual('versions').get(function () {     return Version.find })

module.exports = mongoose.model('App', appSchema)
