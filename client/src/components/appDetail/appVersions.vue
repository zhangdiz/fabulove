<template>
  <div class="appVersion-wrapper">
    <div class="detail-header-bottom">
      <ul>
        <li v-for="(item, index) in this.headerOperationData" :key="index" class="itemwrapper">
          <div class="top">
            <p class="title">{{item}}</p>
          </div>
          <div class="subWrapper" v-if="appInfo._id">
            <p class="subtitle">{{subTitleArr[index]}}</p>
          </div>
        </li>
      </ul>
    </div>
    <div v-if="this.dataArr.length>0">
      <!--头部-->
      <div class="detail-content-top">
        <span style="margin-right: 6px" class="el-icon-tickets"></span>版本信息
        <div class="top-right" @click="setGrayVersion">
          <span class="icon-ic_greyfb" style="margin-right: 8px"></span>设置灰度版本
        </div>
        <!-- variant 过滤: 留空=全部;选中后只显示该 variant 的版本 -->
        <div class="top-right variant-filter">
          <el-select
            v-model="selectedVariant"
            placeholder="按 variant 筛选"
            size="small"
            clearable
            style="width: 180px"
            @change="onVariantFilterChange">
            <el-option label="全部 variant" value="" />
            <el-option
              v-for="v in variantList"
              :key="v"
              :label="v"
              :value="v" />
          </el-select>
        </div>
      </div>
      <!--内容-->
      <el-table
        :data="dataArr"
        style="width: 100%;box-sizing: border-box"
        stripe
        class="version-table"
      >
        <el-table-column
          width="60"
          label=""
          class="version-table-one"
        >
          <template #default="scope">
            <span :class="getIconClass(scope.row)"></span>
          </template>
        </el-table-column>
        <el-table-column
          label="版本"
        >
          <template #default="scope">
            <p v-html="getVersion(scope.row)"></p>
          </template>
        </el-table-column>
        <el-table-column
          label="variant"
          width="160"
        >
          <template #default="scope">
            <!-- variant 是新字段,旧数据可能仍只有 buildName,这里做兜底 -->
            <span style="color: #6477F2" v-if="scope.row.variant || scope.row.buildName">{{ scope.row.variant || scope.row.buildName }}</span>
            <span style="color: #9B9B9B" v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column
          label="短链"
          width="120"
        >
          <template #default="scope">
            <span class="version-shorturl" v-if="scope.row.shortUrl" @click="copyVersionShortUrl(scope.row)" :title="'点击复制: ' + getVersionShareUrl(scope.row)">
              <i class="icon-ic_overview" style="margin-right: 4px"></i>{{ scope.row.shortUrl }}
            </span>
            <span style="color: #9B9B9B" v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column
          label="发布"
          width="80"
        >
          <template #default="scope">
            <el-switch v-model="scope.row.released" @change="(v) => onToggleReleased(scope.row, v)" />
          </template>
        </el-table-column>
        <el-table-column
          label="更新时间"
          width="150"
        >
          <template #default="scope">
            <p v-html="getCreatTime(scope.row.uploadAt)"></p>
          </template>
        </el-table-column>
        <el-table-column
          label="文件大小"
          width="120"
        >
          <template #default="scope">
            <p v-html="getAppSize(scope.row.size)"></p>
          </template>
        </el-table-column>
        <el-table-column
          label="下载次数"
          width="120"
        >
          <template #default="scope">
            <span style="color: #9B9B9B;display: inline-block" v-html="getAllowDownLoadCount(scope.row)"></span>
          </template>
        </el-table-column>
        <el-table-column
          prop="changelog"
          label="更新日志">
        </el-table-column>
        <el-table-column
          label="操作"
          width="220"
        >
          <template #default="scope">
            <button class="appversion-elButton" :title="'按 variant 预览: ' + (scope.row.variant || scope.row.buildName || '默认')" @click="clickPreview(scope.row)"><i class="icon-ic_overview"></i></button>
            <button class="appversion-elButton" @click="clickDownLoad(scope.row)"><i class="icon-ic_download"></i></button>
            <button class="appversion-elButton" @click="clickEditor(scope.row)"><i class="icon-ic_edit"></i></button>
            <button class="appversion-elButton" @click="clickDelect(scope.row)"><i class="icon-ic_delete"></i></button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <div class="appversion-footerwrapper">
      <div class="totalwrapper">
        <div class="downloadwrapper">
          <i class="icon-ic_download_s"></i>
        </div>
        <p>总下载次数  {{this.appInfo.totalDownloadCount || 0}}</p>
        <div class="downloadCount"></div>
      </div>
      <div class="todaywrapper">
        <div class="downloadwrapper">
          <i class="icon-ic_download_s"></i>
        </div>
        <p v-html="getTodayCount()"></p>
        <div class="downloadCount"></div>
      </div>
    </div>

    <editorVersion
      v-if="this.showEditorVersion"
      @cancel="cancel"
      :versionInfo="this.versionInfo"
      :appInfo="this.appInfo"
      @updateSuccess="updateSuccess"
    ></editorVersion>
    <graySetting v-if="this.showGraySetting" @cancel="cancelGraySetting" @graySettingSuccess="graySettingSuccess" :versionList="this.dataArr" :appInfo="this.appInfo"></graySetting>
  </div>
</template>

<script type="text/ecmascript-6">
  import { useRouter } from "vue-router";
  import * as AppResourceApi from '../../api/moudle/appResourceApi'
  import {getUserTeam} from '../../mgr/userMgr'
  import EditorVersion from './editorVersion.vue'
  import GraySetting from './graySetting.vue'
  import { resolveUrl } from '../../common/js/url'

  export default {
    props: {
      appInfo: {
        type: Object
      },
      subTitleArr: {
        type: Array
      },
      // 由父组件(appDetail.vue) 解析路由 query.variant 后传入,作为初始过滤值;
      // 留空表示展示该 App 全部 variant 的版本
      initialVariant: {
        type: String,
        default: ''
      }
    },
    components: {
      EditorVersion, GraySetting
    },
    data() {
      return {
        headerOperationData: ['Bundle ID', '下载地址', 'App Key'],
        dataArr: [],
        userteam: {},
        showEditorVersion: false,
        showGraySetting: false,
        versionInfo: {},
        // variant 维度数据: 历史 variant 列表 + 当前筛选值
        variantList: [],
        selectedVariant: ''
      }
    },
    computed: {
    },
    created() {
      // 用 prop 初始化筛选值,避免在 data() 里直接读 props (initial 阶段顺序不稳)
      this.selectedVariant = this.initialVariant || ''
      this.$nextTick(() => {
        this.userteam = getUserTeam()
        this.getAppVersionListData()
        this.loadVariants()
      })

      this.bus.on('uploadSuccess', () => {
        this.getAppVersionListData()
        this.loadVariants()
      })

      this.router = useRouter()
    },
    watch: {
      // 路由 query.variant 在 SPA 内变化时,同步刷新当前过滤
      initialVariant(newVal) {
        if (newVal !== this.selectedVariant) {
          this.selectedVariant = newVal || ''
          this.getAppVersionListData()
        }
      }
    },
    destroyed() {
      this.bus.off('uploadSuccess')
    },
    methods: {
      getAppVersionListData() {
        // selectedVariant 留空 -> 不传(走"全部 variant"分支);否则按 variant 精确过滤
        AppResourceApi.getAppVersionList(
          this.userteam._id, this.appInfo._id, this.currentPage,
          this.selectedVariant || undefined
        ).then((res) => {
          this.dataArr = res.data
        }, reject => {

        })
      },
      loadVariants() {
        AppResourceApi.getAppVariants(this.userteam._id, this.appInfo._id).then((res) => {
          const data = (res && res.data) || {}
          this.variantList = Array.isArray(data.variants) ? data.variants : []
        }, () => {
          this.variantList = []
        })
      },
      onVariantFilterChange() {
        this.getAppVersionListData()
      },
      // 拼出该 Version 的对外分享链接(详情/二维码页都用这个)
      // 注意路径取自当前 origin + 路由,保证开发/线上自动适配
      getVersionShareUrl(item) {
        const base = (window.location && window.location.origin) || ''
        // App 短链页路径: /:shortUrl;在 query 上带 variant + versionCode 让预览页精准定位 Version
        const appShort = (this.appInfo && this.appInfo.shortUrl) || ''
        const variant = encodeURIComponent(item.variant || item.buildName || '')
        const versionCode = encodeURIComponent(item.versionCode || '')
        return `${base}/${appShort}?variant=${variant}&versionCode=${versionCode}`
      },
      copyVersionShortUrl(item) {
        const url = this.getVersionShareUrl(item)
        // 优先 clipboard API,降级到老版 execCommand
        if (navigator && navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).then(() => {
            this.$message.success('已复制分享链接')
          }, () => {
            this.$message.error('复制失败,请手动选取链接')
          })
        } else {
          this.$message.info(url)
        }
      },
      // 下载应用
      clickDownLoad(item) {
        const a = document.createElement('a')
        let url = resolveUrl(item.downloadUrl)
        a.setAttribute('href', url)
        a.click()
        fetch(url).then(response => {
          var reader = response.body.getReader()
          var headers = response.headers
          var totalLength = headers.get('Content-Length')
          var bytesReceived = 0
          var _this = this
          reader.read().then(function processResult(result) {
            if (result.done) {
              console.log('下载完成')
              AppResourceApi.downloadedCount(_this.appInfo._id, item._id).then(() => {
              }, reject => {
              })
              return
            }
            bytesReceived += result.value.length
            console.log(`progress: ${bytesReceived / totalLength * 100}%`)
            return reader.read().then(processResult)
          })
        })
      },
      clickEditor(item) {
        this.showEditorVersion = true
        item.appName = this.appInfo.appName
        this.versionInfo = item
      },
      // 预览跳转:把 variant + versionCode 带过去,详情/预览页按 Version 维度精准取
      clickPreview(item) {
        const {href} = this.router.resolve({
          name: 'AppPreView',
          path: '/',
          params: { 'id': this.appInfo.shortUrl },
          query: {
            variant: item.variant || item.buildName || '',
            versionCode: item.versionCode || ''
          }
        })
        window.open(href, '_blank')
      },
      clickDelect(item) {
        this.$confirm('确认删除？')
          .then(() => {
            AppResourceApi.delectAppVersion(this.userteam._id, this.appInfo._id, item._id).then((res) => {
              this.$message.success('删除成功')
              var index = this.dataArr.indexOf(item)
              this.dataArr.splice(index, 1)
              console.log(this.dataArr)
            }, reject => {
              this.$message.error(reject)
            })
          }).catch(() => {})
      },
      // 发布应用(图标按钮:点击切换 released 状态)
      releaseApp(item) {
        const next = !item.released
        AppResourceApi.releaseApp(this.userteam._id, this.appInfo._id, item._id, item.versionCode, next).then((res) => {
          this.$message.success(res.message)
          this.getAppVersionListData()
        }, reject => {
          this.$message.error(reject)
        })
      },
      // 表格中的发布开关
      onToggleReleased(item, val) {
        AppResourceApi.releaseApp(this.userteam._id, this.appInfo._id, item._id, item.versionCode, !!val).then((res) => {
          this.$message.success(res.message)
          this.getAppVersionListData()
        }, reject => {
          item.released = !val
          this.$message.error(reject)
        })
      },
      getCreatTime(date) {
        return new Date(date).toFormat()
      },
      getAppSize(size) {
        return `${(size / 1024 / 1024).toFixed(2)}M`
      },
      getDownLoadCount(count) {
        if (count) {
          return count
        } else {
          return 0
        }
      },
      getAllowDownLoadCount(item) {
        // 灰度版本
        if (this.appInfo.grayReleaseVersionId && this.appInfo.grayReleaseVersionId === item._id) {
          if (this.appInfo.grayStrategy && this.appInfo.grayStrategy.downloadCountLimit) {
            return `${item.downloadCount}/${this.appInfo.grayStrategy.downloadCountLimit}`
          } else {
            return `${item.downloadCount}/不限`
          }
        } else {
          return `${item.downloadCount}`
        }
      },
      cancel() {
        this.showEditorVersion = false
      },
      setGrayVersion() {
        this.showGraySetting = true
      },
      cancelGraySetting() {
        this.showGraySetting = false
      },
      updateSuccess() {
        this.$emit('updateAppInfoSuccess')
        this.getAppVersionListData()
      },
      // 灰度版本设置成功
      graySettingSuccess() {
        this.$emit('updateAppInfoSuccess')
        this.getAppVersionListData()
      },
      getIconClass(item) {
        // 灰度版本
        if (this.appInfo.grayReleaseVersionId && this.appInfo.grayReleaseVersionId === item._id) {
            return 'version-table-one-gray'
        } else if (item.released) {
          // 任何已发布(released=true)的 build 都显示发光图标
          return 'version-table-one-lighting'
        }
      },
      getTodayCount() {
        if (this.appInfo.todayDownloadCount && new Date(this.appInfo.todayDownloadCount.date).toDateString() === new Date().toDateString()) {
          return `今日下载次数  ${this.appInfo.todayDownloadCount.count}`
        } else {
          return '今日下载次数  0'
        }
      },
      getVersion(item) {
        return `${item.versionStr}(${item.versionCode})`
      }
    }
  }
</script>

<style lang="scss">
  @use "../../common/scss/base" as *;

  .appVersion-wrapper .detail-header-bottom {
    background-color: white;
  }
  .appVersion-wrapper .detail-header-bottom .itemwrapper {
    display: inline-block;
    width: 33%;
    height: 108px;
    vertical-align: top;
  }
  .appVersion-wrapper .detail-header-bottom .itemwrapper .top {
    border-left: solid 4px $mainColor;
    width: 100%;
    height: 24px;
    margin-left: 24px;
    margin-top: 24px;
  }
  .appVersion-wrapper .detail-header-bottom .itemwrapper .top .title {
    font-size: 18px;
    line-height: 24px;
    margin-left: 8px;
    font-family: "PingFang SC";
    color: $mainTitleColor;
  }
  .appVersion-wrapper .detail-header-bottom .itemwrapper .subWrapper {
    margin-left: 36px;
    margin-top: 12px;
    height: 48px;
    width: calc(100% - 36px);
  }
  .appVersion-wrapper .detail-header-bottom .itemwrapper .subWrapper .subtitle {
    font-size: 14px;
    color: $subTitleColor;
    line-height: 16px;
    word-wrap: break-word;
    word-break: normal;
    user-select: text;
  }
  .detail-content-top {
    width: 100%;
    height: 48px;
    background-color: white;
    color: $mainTitleColor;
    font-size: 16px;
    line-height: 48px;
    margin-top: 10px;
    padding-left: 24px;
    box-sizing: border-box;
    border-bottom: solid 1px #eee;
  }
  .detail-content-top .top-right {
    float: right;
    margin-right: 36px;
    font-size: 12px;
    color: $mainColor;
  }
  .detail-content-top .variant-filter {
    margin-right: 16px;
    line-height: 48px;
  }
  .version-shorturl {
    cursor: pointer;
    color: $mainColor;
    font-size: 12px;
  }
  .version-shorturl:hover {
    text-decoration: underline;
  }
  .appVersion-wrapper .tabletitle {
    font-size: 12px;
    color: $subTitleColor;
    line-height: 16px;
  }
  .appVersion-wrapper .tablecontent {
    font-size: 12px;
    color: $mainTitleColor;
    line-height: 16px;
  }
  .appversion-elButton {
    width: 24px;
    height: 24px;
    font-size: 12px;
    border: solid 1px #aaa;
    color: #D5DFED;
    border-radius: 12px;
    margin-right: 6px;
    padding: 0;
    background-color: transparent;
  }
  .appversion-elButton:hover {
    border-color: $mainColor;
  }
  .appversion-elButton:hover i:before {
    color: $mainColor;
  }
  .appversion-elButton i {
    width: 24px;
    height: 24px;
    line-height: 24px;
  }
  .appversion-elButton i:before {
    color: #aaa;
  }
  .appVersion-wrapper .version-table {
  }
  .version-table-one-gray {
    display: inline-block;
    width: 18px;
    height: 16px;
    background-size: 18px 18px;
    background-image: url("../../common/assets/sign_grey.png");
  }
  .version-table-one-lighting {
    display: inline-block;
    width: 18px;
    height: 16px;
    background-size: 18px 18px;
    background-image: url("../../common/assets/sign_now.png");
  }
  .appVersion-wrapper .version-table .cell {
    text-align: center;
  }
  .appversion-footerwrapper {
    width: 100%;
    padding: 24px;
    background-color: white;
    font-size: 0px;
    display: flex;
    flex-direction: row;
    box-sizing: border-box;
    margin-top: 12px;
  }
  .appversion-footerwrapper .totalwrapper {
    width: 50%;
    height: 48px;
  }
  .appversion-footerwrapper .totalwrapper:after {
    content: '';
    display: inline-block;
    width: 1px;
    height: 72px;
    background-color: #eee;
    float: right;
    margin-top: -13px;
  }
  .appversion-footerwrapper .downloadwrapper {
    width: 48px;
    height: 48px;
    text-align: center;
    display: inline-block;
    background-color: #97DFF9;
  }
  .appversion-footerwrapper .downloadwrapper i {
    font-size: 15px;
    line-height: 48px;
  }
  .appversion-footerwrapper  p {
    display: inline-block;
    font-size: 16px;
    color: $mainTitleColor;
    margin-left: 24px;
    line-height: 48px;
  }
  .appversion-footerwrapper .downloadCount {
    font-size: 16px;
    color: $mainTitleColor;
    display: inline-block;
    margin-left: 80px;
  }
  .appversion-footerwrapper .todaywrapper {
    display: inline-block;
    width: 50%;
    height: 48px;
    padding-left: 24px;
  }
  .appversion-footerwrapper .todaywrapper .downloadwrapper {
    background-color: #D5DFED;
  }
</style>
