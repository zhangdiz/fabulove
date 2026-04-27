<template>
  <div class="applist-wrapper">
    <!--内容头部-->
    <div class="applist-header">
      <div class="left" style="position: relative">
        <div
          style="width: 120px;height: 16px;background-color: #6477F2;position: absolute;top: 30px;left: 12px;border-radius: 10px;filter: blur(10px);z-index: -1"></div>
        <el-button class="uploadWrapper button-style-main"><i class="icon-ic_upload"></i>上传应用</el-button>
        <input
          alt=""
          title="上传应用"
          ref="referenceUpload"
          accept=".ipa, .apk"
          @change="referenceUpload"
          type="file"
          style="position: absolute;top: 0px;left: 0px;width: 144px;height: 48px;opacity: 0;cursor:pointer;">
      </div>

      <div class="applist-header-right">
        <div class="platform-wrapper">
          <div class="platform-ios" :class="getActiveClass('ios')" @click="clickIosPlatform">
            <span class="platformImg icon-ic_ios"></span>
          </div>
          <div class="platform-android" :class="getActiveClass('android')" @click="clickAndroidPlatform">
            <span class="platformImg icon-ic_andr"></span>
          </div>
        </div>
        <div class="search-wrapper">
          <i class="el-icon-search"></i>
          <input class="applist-header-search" v-model="queryText" type="text" placeholder="输入名称搜索">
        </div>
      </div>
    </div>
    <!--应用列表-->
    <collectionView
        :dataArr="this.dataList"
        @gotoAppDetail="gotoAppDetail"
    >
    </collectionView>

    <!-- 上传第一步: 让用户填必填的 variant -->
    <el-dialog
      v-model="showVariantDialog"
      title="上传应用 - 填写 variant"
      width="540px"
      :close-on-click-modal="false"
      @close="onVariantDialogClose">
      <div class="variant-help">
        <p>variant 用来区分"同一个 versionCode 下的多个包"。例如:</p>
        <ul>
          <li><code>main</code> — 主分支构建</li>
          <li><code>feature/login</code> — 验证登录功能的包</li>
          <li><code>qa</code> — QA 验证用</li>
        </ul>
        <p class="variant-help-rule">
          仅允许字母数字与 <code>. _ - /</code> 字符,长度 1-64。
        </p>
      </div>
      <el-form :model="variantForm" :rules="variantRules" ref="variantFormRef" label-width="80px">
        <el-form-item label="variant" prop="variant">
          <el-input
            v-model="variantForm.variant"
            placeholder="例: main / feature/login / qa"
            maxlength="64"
            show-word-limit
            clearable
            ref="variantInputRef" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="cancelVariant">取消</el-button>
        <el-button type="primary" @click="confirmVariant">继续上传</el-button>
      </template>
    </el-dialog>

    <!-- 上传第三步: 冲突弹窗
         - VARIANT_EXISTS: 同 variant 不同 md5 -> 三选一(覆盖/另存/取消)
         - DUPLICATE_CONTENT: 同内容包(md5 重复) -> 单按钮"我知道了",纯告知 -->
    <el-dialog
      v-model="showConflictDialog"
      :title="conflictCode === 'DUPLICATE_CONTENT' ? '同内容包已存在,无需重复上传' : '该 variant 已存在,请选择处理方式'"
      width="560px"
      :close-on-click-modal="false">
      <div class="conflict-summary" v-if="conflictExisting">
        <p v-if="conflictCode === 'DUPLICATE_CONTENT'" style="color:#666;margin-bottom:10px;">
          {{ conflictMessage || '后端检测到 md5 完全一致的旧包,如要重新上线请先在版本列表删除,或使用新文件后再传。' }}
        </p>
        <p><strong>versionCode</strong>: {{ conflictExisting.versionCode }}</p>
        <p><strong>variant</strong>: <code>{{ conflictExisting.variant || '(空,历史数据)' }}</code></p>
        <p v-if="conflictExisting.uploader"><strong>上次上传人</strong>: {{ conflictExisting.uploader }}</p>
        <p v-if="conflictExisting.uploadAt"><strong>上次上传时间</strong>: {{ formatTime(conflictExisting.uploadAt) }}</p>
        <p v-if="conflictExisting.md5"><strong>md5</strong>: <code>{{ conflictExisting.md5 }}</code></p>
      </div>
      <p v-else>{{ conflictMessage }}</p>
      <template #footer>
        <template v-if="conflictCode === 'DUPLICATE_CONTENT'">
          <el-button type="primary" @click="conflictCancel">我知道了</el-button>
        </template>
        <template v-else>
          <el-button @click="conflictCancel">取消上传</el-button>
          <el-button @click="conflictRename">另存为新 variant</el-button>
          <el-button type="danger" @click="conflictOverwrite">覆盖(硬删旧版本)</el-button>
        </template>
      </template>
    </el-dialog>

    <!-- 上传第二步: loading 蒙层 + 真正的 axios.post
         同时挂 emit 监听 + 函数 prop 双保险:
         - 这个项目里 @upload-conflict 监听器有时绑不到 vnode 上, emit 触发但父组件接不到
         - 用回调函数 prop (:cb-conflict="...") 直接被子组件用 this.cbConflict(body) 调
         - 注意 prop 名不能以 "on" 开头 (Vue 3 会把 onXxx 视为 listener),所以用 cbXxx 前缀 -->
    <uploadApp v-if="showUploadView"
               :teamId="currentTeam._id"
               :appFile="pendingFile"
               :variant="variantForm.variant"
               :overwrite="overwrite"
               :cb-close="closeUploadMethod"
               :cb-success="uploadSuccessMethod"
               :cb-failed="uploadFailedMethod"
               :cb-conflict="uploadConflictMethod"
               @close-upload="closeUploadMethod"
               @upload-success="uploadSuccessMethod"
               @upload-failed="uploadFailedMethod"
               @upload-conflict="uploadConflictMethod"></uploadApp>

    <emptyView v-if="this.showEmpty"></emptyView>

  </div>
</template>

<script type="text/ecmascript-6">
  import { useRouter } from "vue-router";
  import { ElMessage } from 'element-plus'
  import * as AppResourceApi from '../../api/moudle/appResourceApi'
  import UploadApp from './uploadApp.vue'
  import { getUserTeam } from '../../mgr/userMgr'
  import CollectionView from '../base/collectionView.vue'
  import EmptyView from './emptyView.vue'

  const VARIANT_REGEX = /^[A-Za-z0-9._\-\/]{1,64}$/

export default {
  name: 'Apps',
  data() {
    return {
      currentPlatform: '',
      dataList: [],
      originDataList: [],
      queryText: '',

      // 上传流: 三步走
      // 1) 选好文件 -> showVariantDialog
      // 2) 填好 variant -> showUploadView
      // 3) 后端返 conflict -> showConflictDialog
      showVariantDialog: false,
      showUploadView: false,
      showConflictDialog: false,

      pendingFile: null,
      variantForm: { variant: '' },
      variantRules: {
        variant: [
          { required: true, message: '请填写 variant', trigger: 'blur' },
          {
            pattern: VARIANT_REGEX,
            message: '仅允许字母数字与 . _ - / 字符,长度 1-64',
            trigger: 'blur'
          }
        ]
      },
      overwrite: false,
      conflictCode: '',
      conflictMessage: '',
      conflictExisting: null,

      currentPage: 0,
      currentTeam: {},
      showEmpty: false
    }
  },
  components: {
    UploadApp, CollectionView, EmptyView
  },
  computed: {},
    methods: {
      loadAppList() {
        AppResourceApi.getAppList(this.currentTeam._id)
          .then(response => {
            this.dataList = []
            this.dataList = response.data.reverse()
            this.originDataList = this.dataList
            if (this.dataList.length === 0) {
                this.showEmpty = true
            } else {
              this.showEmpty = false
            }
          }, reject => {
            this.$message.error(reject)
            this.showEmpty = true
          })
      },
      loadMore() {
      },

      // ----- 上传流 -----
      referenceUpload(e) {
        if (!e.target.files || e.target.files.length === 0) return
        this.pendingFile = e.target.files
        this.variantForm.variant = ''
        this.overwrite = false
        this.showVariantDialog = true
        this.$nextTick(() => {
          // el-dialog 渲染完后聚焦 variant 输入框
          if (this.$refs.variantInputRef && this.$refs.variantInputRef.focus) {
            this.$refs.variantInputRef.focus()
          }
        })
      },
      onVariantDialogClose() {
        // 用户从右上 X 或 ESC 关闭, 视为取消, 清空 file input 防止下次同名文件 change 不触发
        if (!this.showUploadView && !this.showConflictDialog) {
          this.resetUploadFlow()
        }
      },
      cancelVariant() {
        this.showVariantDialog = false
        this.resetUploadFlow()
      },
      confirmVariant() {
        if (!this.$refs.variantFormRef) return
        this.$refs.variantFormRef.validate((ok) => {
          if (!ok) return
          this.variantForm.variant = this.variantForm.variant.trim()
          this.showVariantDialog = false
          this.showUploadView = true
        })
      },

      uploadSuccessMethod() {
        this.showUploadView = false
        this.resetUploadFlow()
        this.loadAppList()
      },
      uploadFailedMethod() {
        // uploadApp 内已经 toast 过具体原因
        this.showUploadView = false
        this.resetUploadFlow()
      },
      uploadConflictMethod(body) {
        console.log('[appList] uploadConflictMethod called, body=', body)
        // 不管哪种冲突,先把 loading 蒙层关掉,再统一弹模态.
        // 用模态替代 toast 的原因:
        //  1) toast 3s 自动消失,容易被用户错过,看起来像"前端没处理"
        //  2) 模态可以把后端返回的 existing 摘要(versionCode/md5/上传人/上传时间)整张展示,
        //     用户能立刻判断这个旧包是不是自己刚上传的、要不要覆盖
        this.showUploadView = false
        const detail = (body && body.detail) || {}
        this.conflictCode = (body && body.code) || ''
        this.conflictMessage = (body && body.message) || ''
        this.conflictExisting = detail.existing || null
        this.showConflictDialog = true
        console.log('[appList] showConflictDialog set to true, conflictCode=', this.conflictCode)
      },

      conflictCancel() {
        this.showConflictDialog = false
        this.resetUploadFlow()
      },
      conflictRename() {
        // 回到 variant 弹窗,让用户改个新名再上传
        this.showConflictDialog = false
        this.overwrite = false
        // 保留旧 variant 让用户参考,但聚焦输入框
        this.showVariantDialog = true
        this.$nextTick(() => {
          if (this.$refs.variantInputRef && this.$refs.variantInputRef.focus) {
            this.$refs.variantInputRef.focus()
          }
        })
      },
      conflictOverwrite() {
        this.showConflictDialog = false
        this.overwrite = true
        // 重新触发 uploadApp 挂载即重发请求 (这次会带 overwrite=true)
        this.showUploadView = true
      },

      resetUploadFlow() {
        this.pendingFile = null
        this.variantForm.variant = ''
        this.overwrite = false
        this.conflictCode = ''
        this.conflictMessage = ''
        this.conflictExisting = null
        if (this.$refs.referenceUpload) this.$refs.referenceUpload.value = ''
      },
      closeUploadMethod() {
        this.showUploadView = false
        this.resetUploadFlow()
      },

      formatTime(t) {
        if (!t) return ''
        const d = new Date(t)
        if (isNaN(d.getTime())) return String(t)
        const pad = (n) => String(n).padStart(2, '0')
        return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
      },

      clickIosPlatform() {
          if (this.currentPlatform === 'ios') {
            this.currentPlatform = ''
          } else {
            this.currentPlatform = 'ios'
          }
      },
      clickAndroidPlatform() {
        if (this.currentPlatform === 'android') {
          this.currentPlatform = ''
        } else {
          this.currentPlatform = 'android'
        }
      },
      getActiveClass(flag) {
        if (flag === this.currentPlatform) {
          return 'platformActive'
        }
      },
      gotoAppDetail(item) {
        this.router.push({
          name: 'AppDetail',
          params: {appId: item._id}
        })
        this.bus.emit('appdetail')
      },
      appItemHovered() {
      },
      appItemUnhovered() {
      },
      clickEditorBtn() {
      },
      clickPreview() {
      },
      delectApp(item) {
        this.$confirm('确认删除？')
          .then(_ => {
            AppResourceApi.delectApp(this.currentTeam._id, item._id).then((res) => {
              this.loadAppList()
            }, reject => {
              this.$message.error(reject)
            })
          })
          .catch(_ => {})
      }
    },
    destroyed() {
      this.bus.off('refreshList')
    },
    mounted() {
      this.router = useRouter()
      this.currentTeam = getUserTeam()
      this.bus.emit('applist')
      this.bus.on('refreshList', () => {
        this.currentTeam = getUserTeam()
        this.loadAppList()
      })
      this.$watch('queryText', () => {
        let newArr = []
        this.dataList.forEach((item) => {
          if (item.appName.search(this.queryText) !== -1) {
            newArr.push(item)
          }
        })
        this.dataList = newArr

        if (this.queryText.length === 0) {
          this.dataList = this.originDataList
        }
      })

      this.loadAppList()
    },
    created () {
      this.$nextTick(() => {
      })
    },
    watch: {
      currentPlatform(val) {
        this.dataList = this.originDataList
        if (val === '') {
          if (this.dataList.length === 0) {
            this.showEmpty = true
          } else {
            this.showEmpty = false
          }
          return
        }
        let newArr = []
        this.dataList.forEach((item) => {
          if (item.platform === val) {
            newArr.push(item)
          }
        })
        this.dataList = newArr
        if (this.dataList.length === 0) {
          this.showEmpty = true
        } else {
          this.showEmpty = false
        }
      }
    }
  }
</script>

<style lang="scss">
  @use "../../common/scss/base" as *;

  .applist-wrapper {
    padding-left: 20px;
    padding-right: 20px;
    min-width: 660px;
  }
  .applist-header {
    height: 75px;
    padding-top: 25px;
  }
  .applist-header .uploadWrapper {
    width: 144px;
    float: left;
  }
  .applist-header .uploadWrapper i {
    margin-right: 15px;
  }
  .applist-header-right {
    float: right;
  }
  .applist-header .search-wrapper {
    width: 312px;
    height: 48px;
    border-radius: 24px;
    border: solid 1px $mainColor;
    position: relative;
    display: inline-block;
  }
  .el-icon-search {
    position: absolute;
    left: 15px;
    top: 17px;
    color: $mainColor;
  }

  .applist-header-search {
    position: absolute;
    left: 45px;
    top: 0px;
    width: 235px;
    height: 50px;
    background-color: rgba(0, 0, 0, 0);
    outline: 0;
    color: $mainColor;
  }

  .applist-header-search::-webkit-input-placeholder {
    color: $mainColor;
  }

  .applist-header-search:-moz-placeholder {
    color: $mainColor;
  }

  .applist-header-search:-ms-input-placeholder {
    color: $mainColor;
  }

  .applist-header .platform-wrapper {
    display: inline-block;
    width: 144px;
    height: 48px;
    border-radius: 24px;
    overflow: hidden;
    font-size: 0px;
    border: solid 1px $mainColor;
    margin-right: 22px;
    vertical-align: top;
  }

  .applist-header .platform-wrapper .platform-ios {
    display: inline-block;
    width: 72px;
    height: 100%;
    text-align: center;
    border-right: solid 1px $mainColor;
    box-sizing: border-box;
    vertical-align: top;
  }
  .applist-header .platform-wrapper .platform-android {
    display: inline-block;
    width: 72px;
    height: 100%;
    text-align: center;
  }
  .platformImg {
    line-height: 48px;
    font-size: 26px;
  }

  .platformActive {
    background-color: #e0e4fc;
  }

  .variant-help {
    color: #555;
    font-size: 13px;
    line-height: 1.6;
    margin-bottom: 12px;
  }
  .variant-help ul {
    margin: 4px 0 8px;
    padding-left: 24px;
  }
  .variant-help code {
    background: #f4f4f5;
    padding: 1px 6px;
    border-radius: 3px;
    color: #6477F2;
  }
  .variant-help-rule {
    color: #909399;
  }

  .conflict-summary {
    background: #fff7e6;
    border: 1px solid #ffe7ba;
    padding: 12px 16px;
    border-radius: 6px;
    color: #555;
    font-size: 13px;
    line-height: 1.7;
  }
  .conflict-summary p { margin: 4px 0; }
  .conflict-summary code {
    background: #f4f4f5;
    padding: 1px 6px;
    border-radius: 3px;
    font-size: 12px;
  }

</style>
