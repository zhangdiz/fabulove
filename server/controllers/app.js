import {
    request,
    summary,
    body,
    tags,
    middlewares,
    path,
    query,
    description
} from '../swagger';
import fs from 'fs';
import config from '../config'
import { APIError } from "../helper/rest";
import { getIp, responseWrapper } from "../helper/util";
import fpath from 'path';
import mustache from 'mustache';
import _ from 'lodash'

const App = require('../model/app_model')
const Version = require('../model/version')
const Team = require('../model/team')

const tag = tags(['AppResource']);

//更新策略

// {
//     updateMode:{type:String,enum:['slient','normal','force']},
//     ipType:{type:String,default:'black',enum:['black','white']},
//     ipList:[String],
//     downloadCountLimit:Number
// }

var grayRelease = {
    strategy: {
        'updateMode': { type: 'string' }, //更新模式  force / silent / normal/ 强制或者静默或者普通升级
        'ipType': { type: 'string' }, //IP地址限制类型 {type:String,default:'black',enum:['black','white']},
        'ipList': { type: 'string' }, //ip地址列表
        'downloadCountLimit': { type: 'number' } //default 0 表示不现在下载次数
    },
    version: {
        versionId: { type: 'string', require: true },
        versionCode: { type: 'string', require: true },
        release: { type: 'bool', require: true }
    }
}

var versionProfile = {
    'installUrl': 'string', //更新文件的安装地址
    'showOnDownloadPage': 'boolean', //是否显示到下载页
    'changelog': 'string', //修改日志
    'updateMode': { type: 'string' }, //更新模式  force / silent / normal/ 强制或者静默或者普通升级
    'variant': 'string' //同 versionCode 下"这一路包是干嘛的"语义化标签 (例: main / feature/login)
}

var appProfile = {
    'shortUrl': 'string', //应用短连接
    'installWithPwd': 'boolean', //应用安装是否需要密码
    'installPwd': 'string', //应用安装的密码
    'autoPublish': 'boolean' //新版本自动发布
}

module.exports = class AppRouter {
    @request('get', '/api/apps/{teamId}')
    @summary("获取团队下App列表")
        // @query(
        //     {
        //     page:{type:'number',default:0,description:'分页页码(可选)'},
        //     size:{type:'number',default:10,description:'每页条数(可选)'}
        // })
    @path({ teamId: { type: 'string', description: '团队id' } })
    @tag
    static async getApps(ctx, next) {
        // var page = ctx.query.page || 0
        // var size = ctx.query.size || 10
        var user = ctx.state.user.data;
        var { teamId } = ctx.validatedParams;

        var result = await App.find({ 'ownerId': teamId || user.id })
            // .limit(size).skip(page * size)
        ctx.body = responseWrapper(result)
    }

    @request('get', '/api/apps/{teamId}/{id}')
    @summary("获取某个应用详情")
    @tag
    @path({
        teamId: { type: 'string' },
        id: { type: 'string', description: '应用id' }
    })
    static async getAppDetail(ctx, next) {
        var user = ctx.state.user.data
        var { teamId, id } = ctx.validatedParams;
        //todo: 这里其实还要判断该用户在不在team中
        //且该应用也在team中,才有权限查看
        var app = await App.findById(id)
        ctx.body = responseWrapper(app)
    }

    @request('delete', '/api/apps/{teamId}/{id}')
    @summary("删除某个应用")
    @tag
    @path({
        teamId: { type: 'string' },
        id: { type: 'string', description: '应用id' }
    })
    static async deleteApp(ctx, next) {
        var user = ctx.state.user.data
        var { teamId, id } = ctx.validatedParams;
        var team = await Team.findOne({
            _id: teamId,
            members: {
                $elemMatch: {
                    username: user.username,
                    $or: [
                        { role: 'owner' },
                        { role: 'manager' }
                    ]
                }
            }
        })
        var app = await App.findOne({ _id: id, ownerId: team._id })
        if (!app) {
            throw new Error("应用不存在或您没有权限查询该应用")
        }
        await Version.deleteMany({ appId: app.id })
        await App.deleteOne({ _id: app.id })
        ctx.body = responseWrapper(true, "应用已删除")
    }

    @request('get', '/api/apps/{teamId}/{id}/versions')
    @summary("获取某个应用的版本列表(分页)")
    @path({
        teamId: { type: 'string' },
        id: { type: 'string', description: '应用id' }
    })
    @query({
        page: { type: 'number', default: 0, description: '分页页码(可选)' },
        size: { type: 'number', default: 10, description: '每页条数(可选)' },
        variant: { type: 'string', required: false, description: '按 variant 精确过滤(可选);留空返回该 App 全部 variant 的版本列表' }
    })
    @tag
    static async getAppVersions(ctx, next) {
        var user = ctx.state.user.data
        var { teamId, id } = ctx.validatedParams
        var { page, size, variant } = ctx.query
        var team = await Team.find({
            _id: teamId,
            members: {
                $elemMatch: { username: user.username }
            }
        })
        var app = await App.find({ _id: id, ownerId: team._id })
        if (!app) {
            throw new Error("应用不存在或您没有权限查询该应用")
        }
        //variant 过滤: 没传或为空字符串 -> 不加条件;传了 -> 精确匹配
        const cond = { appId: id }
        if (typeof variant === 'string' && variant.trim()) {
            cond.variant = variant.trim()
        }
        var versions = await Version.find(cond).sort({uploadAt:-1})
            .limit(size).skip(page * size)
        ctx.body = responseWrapper(versions)
    }

    @request('get', '/api/apps/{teamId}/{id}/variants')
    @summary("获取该应用历史使用过的 variant 列表(用于上传弹窗下拉建议与版本筛选)")
    @path({
        teamId: { type: 'string' },
        id: { type: 'string', description: '应用id' }
    })
    @tag
    static async getAppVariants(ctx, next) {
        var user = ctx.state.user.data
        var { teamId, id } = ctx.validatedParams
        var team = await Team.find({
            _id: teamId,
            members: { $elemMatch: { username: user.username } }
        })
        var app = await App.findOne({ _id: id, ownerId: teamId })
        if (!app) {
            throw new Error("应用不存在或您没有权限查询该应用")
        }
        //取 (variant, 最新 uploadAt, 出现次数) 聚合: 优先按"最近用过的"排序,
        //频次相同则按字母序,前端下拉直接拿来填.
        const rows = await Version.aggregate([
            { $match: { appId: String(app._id), variant: { $exists: true, $ne: null, $ne: '' } } },
            { $group: {
                _id: '$variant',
                count: { $sum: 1 },
                lastUploadAt: { $max: '$uploadAt' }
            } },
            { $sort: { lastUploadAt: -1, count: -1, _id: 1 } }
        ])
        ctx.body = responseWrapper({
            variants: rows.map(r => r._id),
            detail: rows.map(r => ({
                variant: r._id,
                count: r.count,
                lastUploadAt: r.lastUploadAt
            })),
            defaultVariant: app.defaultVariant || ''
        })
    }

    @request('get', '/api/apps/{teamId}/{id}/versions/{versionId}')
    @summary("获取某个应用的某个版本详情")
    @tag
    @path({
        teamId: { type: 'string' },
        id: { type: 'string', description: '应用id' },
        versionId: { type: 'string', description: '版本id' }
    })
    static async getAppVersionDetail(ctx, next) {
        //todo: 好像暂时用不上

        var user = ctx.state.user.data
        var { teamId, id, versionId } = ctx.validatedParams
        var team = await Team.find({
            _id: teamId,
            members: {
                $elemMatch: { username: user.username }
            }
        })
        if (!team) {
            throw new Error("没有权限查看该应用")
        }
        var version = await Version.findById(versionId)
        if (!version) {
            throw new Error("应用不存在")
        }
        ctx.body = responseWrapper(version)
    }

    @request('delete', '/api/apps/{teamId}/{id}/versions/{versionId}')
    @summary("删除某个版本")
    @tag
    @path({
        teamId: { type: 'string', description: '团队id' },
        id: { type: 'string', description: '应用id' },
        versionId: { type: 'string', description: '版本id' }
    })
    static async deleteAppVersion(ctx, next) {
        var user = ctx.state.user.data
        var { teamId, id, versionId } = ctx.validatedParams;
        var app = await appInTeamAndUserIsManager(id, teamId, user._id)
        var findOne = await Version.findById(versionId)
        var result = await Version.deleteOne({ _id: versionId })
        if (versionId == app.releaseVersionId) {
            await App.updateOne({ _id: app._id }, {
                releaseVersionId: null
            })
        }

        if (versionId == app.grayReleaseVersionId) {
            await App.updateOne({ _id: app._id }, {
                grayReleaseVersionId: null,
                grayStrategy: null
            })
        }
        try {
            //downloadUrl 已是完整 URL(http(s)://...) 表示文件在 OSS 上,
            //hobbit-oss-sdk 没有暴露 delete API,这里仅记录日志,不强删,留待后续清理任务处理.
            //仍是相对路径表示文件在本地磁盘,继续按老逻辑物理删除.
            if (findOne && findOne.downloadUrl) {
                if (/^https?:\/\//i.test(findOne.downloadUrl)) {
                    console.log('[deleteAppVersion] OSS 对象不做物理删除:', findOne.downloadUrl)
                } else {
                    fs.unlinkSync(fpath.join(config.fileDir, findOne.downloadUrl))
                }
            }
        } catch(err) {
            console.error(err)
        }
        //如果该版本被 released 列表包含,删除后需要修复 App.releaseVersionId 兼容指针
        var latest = await Version.findOne({ appId: app._id, released: true })
            .sort({ versionCode: -1, uploadAt: -1 })
        await App.updateOne({ _id: app._id }, latest ? {
            releaseVersionId: latest._id,
            releaseVersionCode: latest.versionCode
        } : {
            releaseVersionId: '',
            releaseVersionCode: ''
        })
        ctx.body = responseWrapper(true, "版本已删除")
    }

    @request('post', '/api/apps/{teamId}/{id}/updateMode')
    @summary("设置应用或版发布更新方式/静默/强制/普通")
    @tag
    @body({
        updateMode: { type: 'string', require: true },
        versionId: { type: 'string', description: "如果传入了versionId则表示设置某个版本的更新方式" }
    })
    @path({ teamId: { type: 'string', require: true }, id: { type: 'string', require: true } })
    static async setUpdateMode(ctx, next) {
        var user = ctx.state.user.data;
        var body = ctx.body;
        var { teamId, id } = ctx.validatedParams;
        var app = await appInTeamAndUserIsManager(id, teamId, user._id)
        if (body.versionId) {
            //更新版本策略
            await Version.findByIdAndUpdate(versionId, {
                updateMode: body.updateMode
            })
        } else {
            await App.findByIdAndUpdate(id, {
                updateMode: body.updateMode
            })
        }
        ctx.body = responseWrapper(true, "版本发布策略设置成功")
    }

    @request('post', '/api/apps/{teamId}/{id}/profile')
    @summary("更新应用设置")
    @tag
    @body(appProfile)
    @path({ teamId: { type: 'string', required: true }, id: { type: 'string', required: true } })
    static async setAppProfile(ctx, next) {
        var user = ctx.state.user.data;
        var body = ctx.request.body;
        var { teamId, id } = ctx.validatedParams;

        var app = await appInTeamAndUserIsManager(id, teamId, user._id)
        if (!app) {
            throw new Error("应用不存在或您没有权限执行该操作")
        }
        await App.findByIdAndUpdate(id, body)
        ctx.body = responseWrapper(true, "应用设置已更新")
    }

    @request('post', '/api/apps/{teamId}/{id}/{versionId}/profile')
    @summary("更新版本设置设置")
    @tag
    @body(versionProfile)
    @path({ teamId: { type: 'string', required: true }, id: { type: 'string', required: true }, versionId: { type: 'string', required: true } })
    static async setVersionProfile(ctx, next) {
        var user = ctx.state.user.data;
        var body = ctx.request.body;
        var { teamId, id, versionId } = ctx.validatedParams;
        var app = await appInTeamAndUserIsManager(id, teamId, user._id)
        if (!app) {
            throw new Error("应用不存在或您没有权限执行该操作")
        }
        if (body.buildName != null) {
            body.buildName = String(body.buildName).trim().slice(0, 64)
        }
        try {
            await Version.findByIdAndUpdate(versionId, body)
        } catch (e) {
            if (e && e.code === 11000) {
                throw new Error("同一 versionCode 下已存在相同 buildName")
            }
            throw e
        }
        ctx.body = responseWrapper(true, "版本设置已更新")
    }

    @request('post', '/api/apps/{teamId}/{id}/grayPublish')
    @summary("灰度发布一个版本")
    @tag
    @path({ teamId: { type: 'string', require: true }, id: { type: 'string', require: true } })
    @body(grayRelease)
    static async grayReleaseAppVersion(ctx, next) {
        var user = ctx.state.user.data
        var { body } = ctx.request
        var { teamId, id } = ctx.validatedParams;

        var app = await appInTeamAndUserIsManager(id, teamId, user._id)
        if (!app) {
            throw new Error("应用不存在或您没有权限执行该操作")
        }
        var version = await Version.findById(body.version.versionId, "versionStr")

        await App.updateOne({ _id: app.id }, {
            grayReleaseVersionId: version.id,
            grayStrategy: body.strategy
        })
        ctx.body = responseWrapper(true, "版本已灰度发布")
    }

    @request('post', '/api/apps/{teamId}/{id}/release')
    @summary("发布或者取消发布某个版本")
    @tag
    @path({ teamId: { type: 'string', require: true }, id: { type: 'string', require: true } })
    @body({
        versionId: { type: 'string', require: true },
        versionCode: { type: 'string', require: true },
        release: { type: 'bool', require: true }
    })
    static async releaseVersion(ctx, next) {
        var user = ctx.state.user.data
        var { body } = ctx.request
        var { teamId, id } = ctx.validatedParams;

        var app = await appInTeamAndUserIsManager(id, teamId, user._id)
        if (!app) {
            throw new Error("应用不存在或您没有权限执行该操作")
        }
        var version = await Version.findById(body.versionId)
        if (!version) {
            throw new Error("版本不存在")
        }
        //每个 Version 自己的 released 开关,允许同一 App 多个 Version 同时 released=true
        await Version.updateOne({ _id: version._id }, { released: !!body.release })
        //兼容字段: App.releaseVersionId 指向"最近一次 released=true 且 versionCode 最大"的 version,
        //供 checkUpdate / 移动端 SDK 这类只取单个版本的接口使用
        var latest = await Version.findOne({ appId: app._id, released: true })
            .sort({ versionCode: -1, uploadAt: -1 })
        if (latest) {
            await App.updateOne({ _id: app._id }, {
                releaseVersionId: latest._id,
                releaseVersionCode: latest.versionCode
            })
        } else {
            await App.updateOne({ _id: app._id }, {
                releaseVersionId: '',
                releaseVersionCode: ''
            })
        }
        ctx.body = responseWrapper(true, body.release ? "版本已发布" : "版本已关闭")
    }

    @request('get', '/api/app/checkupdate/{teamID}/{platform}/{bundleID}/{currentVersionCode}')
    @summary("检查版本更新")
    @tag
    @path({
        teamID: String,
        bundleID: String,
        currentVersionCode: String,
        platform: String
    })
    static async checkUpdate(ctx, next) {
            var { teamID, bundleID, currentVersionCode, platform } = ctx.validatedParams;
            var app = await App.findOne({ bundleId: bundleID, ownerId: teamID, platform: platform })
            if (!app) {
                throw new Error("应用不存在或您没有权限执行该操作")
            }

            // 当前版本(可能多个 build,这里仅取一个用作展示)
            var currentVersion = await Version.findOne({ versionCode: currentVersionCode, appId: app._id })

            // 最新的灰度版本
            var lastestGrayVersion = await Version.findOne({ _id: app.grayReleaseVersionId })

            // 移动端 SDK 仅取单个版本: 优先 App.releaseVersionId(向后兼容);
            // 该字段不存在/对应 Version 已下架时,降级为按 versionCode 取最新一个 released=true 的 build
            var normalVersion = null
            if (app.releaseVersionId) {
                normalVersion = await Version.findOne({ _id: app.releaseVersionId })
            }
            if (!normalVersion || normalVersion.released === false) {
                normalVersion = await Version.findOne({ appId: app._id, released: true })
                    .sort({ versionCode: -1, uploadAt: -1 })
            }

            var version = normalVersion

            var lastestGrayVersionCode = 0
            var normalVersionCode = 0
            if (version && version.versionCode) {
                normalVersionCode = version.versionCode
            }
            if (lastestGrayVersion && lastestGrayVersion.versionCode) {
                lastestGrayVersionCode = lastestGrayVersion.versionCode
            }

            if (app.grayReleaseVersionId && lastestGrayVersionCode > normalVersionCode) {
                var ipType = app.grayStrategy.ipType
                var ipList = app.grayStrategy.ipList
                var clientIp = await getIp(ctx.request)
                console.log(clientIp)
                if (ipType == 'white' && _.includes(ipList, clientIp)) { //如果是white 则允许获得灰度版本
                    if (!app.grayStrategy.downloadCountLimit || app.grayStrategy.downloadCountLimit > lastestGrayVersion.downloadCount) {
                        version = lastestGrayVersion
                    }
                }
            }

            if (!version || version.versionCode <= currentVersionCode) {
                ctx.body = responseWrapper(false, "您已经是最新版本了")
            } else {
                ctx.body = responseWrapper({
                    app: app,
                    version: version,
                    currentVersion // 应用当前的版本信息
                })
            }

        }
        // }

    @request('get', '/api/app/{appShortUrl}')
    @summary("通过短链接获取应用最新版本")
    @tag
    @path({ appShortUrl: { type: 'string', require: true } })
    static async getAppByShort(ctx, next) {
        var { appShortUrl } = ctx.validatedParams
        var app = await App.findOne({ shortUrl: appShortUrl })
        if (!app) {
            throw new Error("应用不存在")
        }

        //支持同时多个 build 生效: 列出所有 released=true 的 Version
        var releasedVersions = await Version.find({ appId: app._id, released: true })
            .sort({ versionCode: -1, uploadAt: -1 })
        var lastestGrayVersion = await Version.findOne({ _id: app.grayReleaseVersionId })

        //取一个"主推版本"用于兼容老前端: 优先 release pointer,否则 released[0],否则灰度
        var version = null
        if (app.releaseVersionId) {
            version = releasedVersions.find(v => String(v._id) === String(app.releaseVersionId)) || releasedVersions[0]
        } else {
            version = releasedVersions[0] || null
        }

        var lastestGrayVersionCode = 0
        var normalVersionCode = 0
        if (version && version.versionCode) {
            normalVersionCode = version.versionCode
        }
        if (lastestGrayVersion && lastestGrayVersion.versionCode) {
            lastestGrayVersionCode = lastestGrayVersion.versionCode
        }
        if (app.grayReleaseVersionId && lastestGrayVersionCode > normalVersionCode) {
            var ipType = app.grayStrategy.ipType
            var ipList = app.grayStrategy.ipList
            var clientIp = await getIp(ctx.request)
            if (ipType == 'white' && _.includes(ipList, clientIp)) { //如果是white 则允许获得灰度版本
                if (!app.grayStrategy.downloadCountLimit || app.grayStrategy.downloadCountLimit > lastestGrayVersion.downloadCount) {
                    version = lastestGrayVersion
                }
            }
        }

        // 查出历史版本,前50条
        let history = []
        if (app.showHistory === true && version) {
            history = await Version.find({ appId: version.appId }).sort({ uploadAt: -1 }).limit(50)
        }

        if (!version && releasedVersions.length === 0) {
            ctx.body = responseWrapper(false, "当前没有可用版本可供下载")
            return
        }

        ctx.body = responseWrapper({
            app,
            version,                     //兼容字段:主推版本
            releasedVersions,            //新增:所有"已发布"且并存的多 build 列表
            grayVersion: lastestGrayVersion || null,
            history
        })
    }

    @request('post', '/api/app/{appId}/{versionId}')
    @summary('取消发布版本')
    @tag
    @path({ appid: { type: 'string', require: true }, versionId: { type: 'string', require: true } })
    static async cancelReleaseByVersionId(ctx, next) {
        var { appId, versionId } = ctx.validatedParams
        var app = await App.findOne({ _id: appId })
        var version = await Version.findOne({ _id: versionId })

        if (!app) {
            throw new Error("应用不存在")
        }
        if (!version) {
            throw new Error("版本不存在")
        }

        if (versionId == app.releaseVersionId) {
            await App.updateOne({ _id: appId }, {
                releaseVersionId: null
            })
        }

        if (versionId == app.grayReleaseVersionId) {
            await App.updateOne({ _id: appId }, {
                grayReleaseVersionId: null,
                grayStrategy: null
            })
        }

        ctx.body = responseWrapper('取消版本的发布成功')

    }


    @request('get', '/api/plist/{appid}/{versionId}')
    @summary("获取应用的plist文件")
    @tag
    @path({ appid: { type: 'string', require: true }, versionId: { type: 'string', require: true } })
    static async getAppPlist(ctx, next) {
        var { appid, versionId } = ctx.validatedParams
        var app = await App.findOne({ _id: appid })
        var version = await Version.findOne({ _id: versionId })

        if (!app) {
            throw new Error("应用不存在")
        }
        if (!version) {
            throw new Error("版本不存在")
        }

        //downloadUrl 与 icon 可能是完整 OSS URL 或本地相对路径,统一兜底拼接
        var url = /^https?:\/\//i.test(version.downloadUrl)
            ? version.downloadUrl
            : `${config.baseUrl}/${version.downloadUrl}`
        var iconUrl = /^https?:\/\//i.test(app.icon || '')
            ? app.icon
            : `${config.baseUrl}/${app.icon}`

        var result = fs.readFileSync(fpath.join(__dirname, "..", 'templates') + '/template.plist')
        var template = result.toString();
        var appName = app.appName
        if (typeof(appName) == 'undefined' || appName == null || appName == '') {
            appName = app.bundleName
        }
        var rendered = mustache.render(template, {
            appName: appName,
            bundleID: app.bundleId,
            versionStr: version.versionStr,
            downloadUrl: url,
            iconUrl: iconUrl
        });
        ctx.set('Content-Type', 'text/xml; charset=utf-8');
        ctx.set('Access-Control-Allow-Origin', '*');
        ctx.body = rendered
    }

    @request('get', '/api/count/{appid}/{versionId}')
    @summary("增加一次下载次数")
    @tag
    @path({ appid: { type: 'string', require: true }, versionId: { type: 'string', require: true } })
    static async addDownloadCount(ctx, next) {
        var { appid, versionId } = ctx.validatedParams
        var app = await App.findOne({ _id: appid }, "totalDownloadCount todayDownloadCount")
        var version = await Version.findOne({ _id: versionId }, "downloadCount ")

        if (!app) {
            throw new Error("应用不存在")
        }
        if (!version) {
            throw new Error("版本不存在")
        }

        var todayCount = 1;
        var nowDate = new Date()
        if (app.todayDownloadCount.date.toDateString() == nowDate.toDateString()) {
            todayCount = app.todayDownloadCount + 1
        }
        var appTotalCount = 1;
        if (app.totalDownloadCount) {
            appTotalCount = app.totalDownloadCount + 1
        }
        await App.updateOne({ _id: appid }, {
            totalDownloadCount: appTotalCount,
            todayDownloadCount: {
                count: app.totalDownloadCount + 1,
                date: nowDate
            }
        })
        var versionCount = 1;
        if (version.downloadCount) {
            versionCount = version.downloadCount + 1
        }
        await Version.updateOne({ _id: versionId }, {
            downloadCount: versionCount
        })
        ctx.body = responseWrapper(true, '下载次数已更新')
    }


}

async function appInTeamAndUserIsManager(appId, teamId, userId) {
    var team = await Team.findOne({
        _id: teamId,
        members: {
            $elemMatch: {
                _id: userId,
                $or: [
                    { role: 'owner' },
                    { role: 'manager' }
                ]
            }
        },
    }, "_id")
    if (!team) {
        throw new Error("应用不存在或您没有权限执行该操作")
    }
    var app = await App.findOne({ _id: appId, ownerId: team._id })
    if (!app) {
        throw new Error("应用不存在或您没有权限执行该操作")
    } else {
        return app
    }
}

async function appAndUserInTeam(appId, teamId, userId) {
    var team = await Team.findOne({
        _id: teamId,
        members: {
            $elemMatch: {
                _id: userId
            }
        },
    }, "_id")
    var app = await App.find({ _id: appId, ownerId: team._id })
    if (!app) {
        throw new Error("应用不存在或您不在该团队中")
    } else {
        return app
    }
}

async function userInTeam(appId, teamId, userId) {
    var team = await Team.findOne({
        _id: teamId,
        members: {
            $elemMatch: {
                _id: userId
            }
        },
    }, "_id")
    var app = await App.findOne({ _id: id, ownerId: team._id })
    if (!app) {
        throw new Error("应用不存在或您不在该团队中")
    } else {
        return app
    }
}

//设置模糊查询
function modifyFilter(filter) {
    let result = {}
    for (var key in filter) {
        result[key] = { $regex: filter[key] }
    }
    return result
}
