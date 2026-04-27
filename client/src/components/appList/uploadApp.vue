<template>
  <div class="uploadApp-wrapper">
    <!--<el-progress ref="progress" :stroke-width="30" class="uploadProgress" :percentage="progress" status="exception"></el-progress>-->
    <!--<button class="uploadCancelBtn" @click="cancelUpload">取消上传</button>-->
    <div class="uploadContent">
      <img src="../../common/assets/loadding.gif">
      <div style="font-size: 20px;margin-top: 30px;color: #6477F2" v-html="`正在上传中...${progress}%`"></div>
    </div>
  </div>
</template>

<script type="text/ecmascript-6">
  import { ElMessage } from 'element-plus'
  import axios from 'axios'

  // 上传组件: 把"上传中"loading 蒙层 + axios 上传 进行到一起.
  // 业务错误码 (DUPLICATE_CONTENT / VARIANT_EXISTS / MISSING_VARIANT / ...) 由后端透出,
  // 这里只做"分发":能本地 toast 的就 toast,需要弹窗交互的(冲突)上抛给父组件.
  export default {
    emits: ['upload-success', 'upload-failed', 'upload-conflict', 'close-upload'],
    props: {
      appFile: {
        type: FileList
      },
      teamId: {
        type: String
      },
      // 必填 variant: 父组件保证非空(否则后端会直接 400 MISSING_VARIANT)
      variant: {
        type: String,
        required: true
      },
      // 是否覆盖已存在的同 variant: 仅当父组件在冲突弹窗里选了"覆盖"才传 true
      overwrite: {
        type: Boolean,
        default: false
      },
      // 用回调 prop 兜底, 因为这个项目的 vue 编译路径下 @custom-event 监听有时绑不到 vnode 上,
      // emit 触发了但父组件接不到. 直接传 callback 调用最稳, 不依赖 Vue 的事件路由系统.
      // 注意 prop 名不能以 "on" 开头, 否则会被 Vue 3 当成事件 listener 走事件路由,
      // `typeof this.onXxx` 会是 'object' 而不是 'function'.
      cbSuccess: { type: Function, default: null },
      cbFailed: { type: Function, default: null },
      cbConflict: { type: Function, default: null },
      cbClose: { type: Function, default: null }
    },
    data() {
      return {
        progress: 0,
        source: null // 取消上传
      }
    },
    created() {
      this.$nextTick(() => {
        this.beginLoad()
      })
    },
    methods: {
      cancelUpload() {
        if (this.source) {
          this.source.cancel('取消上传')
        }
        this.$emit('close-upload')
        if (typeof this.cbClose === 'function') this.cbClose()
      },
      beginLoad() {
        // 取消上传使用
        let cancelToken = axios.CancelToken
        this.source = cancelToken.source()

        var data = new FormData()
        data.append('file', this.appFile[0])
        data.append('variant', this.variant)
        if (this.overwrite) {
          data.append('overwrite', 'true')
        }

        var config = {
          onUploadProgress: (progressEvent) => {
            var percentCompleted = Math.round((progressEvent.loaded * 100) / progressEvent.total)
            this.$nextTick(() => {
              this.progress = percentCompleted
            })
          },
          cancelToken: this.source.token,
          // 让 4xx (业务冲突 409 等) 也走 then 分支,简化前端"成功/冲突/失败"三路径判断;
          // 真正的网络异常或 5xx 还是会落在 catch
          validateStatus: (s) => s < 500,
          headers: {
            'Content-Type': 'multipart/form-data'  //multipart/form-data
          }
        }

        // 抽出统一的"业务错误分发":同样的 body 不论从 .then 还是 .catch 进来,都走同一个分支
        // 三重保险: emit + 回调 prop + $parent 方法直调, 哪条路通就走哪条.
        const dispatchBody = (body, source) => {
          const parent = this.$parent
          console.log('[uploadApp][diag] dispatchBody from', source,
                      'props=', this.$props,
                      'attrs=', this.$attrs,
                      'cbConflict raw=', this.cbConflict,
                      'parent name=', parent && parent.$options && parent.$options.name,
                      'parent.uploadConflictMethod=', parent && typeof parent.uploadConflictMethod)

          const callOnParent = (methodName, payload) => {
            if (parent && typeof parent[methodName] === 'function') {
              console.log('[uploadApp][diag] -> $parent.' + methodName + '() direct call')
              parent[methodName](payload)
              return true
            }
            return false
          }

          if (body && body.success) {
            ElMessage({ message: '上传成功', type: 'success' })
            this.$emit('upload-success', body.data)
            if (typeof this.cbSuccess === 'function') this.cbSuccess(body.data)
            else callOnParent('uploadSuccessMethod', body.data)
            return
          }
          // 冲突类业务错误: 交给父组件弹窗决定 (覆盖/另存/取消)
          if (body && (body.code === 'VARIANT_EXISTS' || body.code === 'DUPLICATE_CONTENT')) {
            console.log('[uploadApp][diag] dispatch conflict, code=', body.code)
            this.$emit('upload-conflict', body)
            if (typeof this.cbConflict === 'function') {
              console.log('[uploadApp][diag] -> calling cbConflict callback')
              this.cbConflict(body)
            } else {
              callOnParent('uploadConflictMethod', body)
            }
            return
          }
          // 其他业务错误 (MISSING_VARIANT/INVALID_VARIANT_FORMAT/OSS_UPLOAD_FAILED 等)
          console.log('[uploadApp][diag] dispatch failed, body=', body)
          ElMessage.error((body && body.message) || '上传失败')
          const failBody = body || { code: 'UNKNOWN', message: '上传失败' }
          this.$emit('upload-failed', failBody)
          if (typeof this.cbFailed === 'function') this.cbFailed(failBody)
          else callOnParent('uploadFailedMethod', failBody)
        }

        axios.post(`api/apps/${this.teamId}/upload`, data, config)
          .then((res) => {
            console.log('[uploadApp] axios .then, status=', res && res.status, 'data=', res && res.data)
            const body = (res && res.data) || {}
            dispatchBody(body, 'then')
          })
          .catch((err) => {
            console.log('[uploadApp] axios .catch, err=', err, 'response=', err && err.response)
            if (axios.isCancel(err)) {
              this.$emit('close-upload')
              if (typeof this.cbClose === 'function') this.cbClose()
              return
            }
            // axios 走到 catch 通常意味着 status>=500 或网络错;
            // 但如果上层全局 interceptor 把 4xx 转 reject 了, err.response.data 里仍带后端业务 body,
            // 这里要兜住, 不能让一个本质是 409 DUPLICATE_CONTENT 的请求丢成"上传失败"
            const resp = err && err.response
            if (resp && resp.data && (resp.data.code || resp.data.success === false)) {
              dispatchBody(resp.data, 'catch')
              return
            }
            const msg = (err && err.message) || '上传失败'
            ElMessage.error(msg)
            const failBody = { code: 'NETWORK_ERROR', message: msg }
            this.$emit('upload-failed', failBody)
            if (typeof this.cbFailed === 'function') this.cbFailed(failBody)
          })
      }
    }
  }
</script>

<style lang="scss">
  @use "../../common/scss/base" as *;

  .uploadApp-wrapper {
    position: fixed;
    top: 0px;
    left: 0px;
    width: 100%;
    height: 100%;
    background-color: rgba(255, 255, 255, 0.5);
    z-index: 1000;
    text-align: center;
  }
  .uploadApp-wrapper .uploadContent {
    position: absolute;
    width: 240px;
    height: 240px;
    background-color: white;
    box-shadow: 0px 0px 6px 0px rgba(224,231,239,1);
    border-radius: 20px;
    top: calc(50% - 120px);
    left: 50%;
    margin-left: -120px;
  }
  .uploadApp-wrapper .uploadContent img {
    margin-top: 95px;
  }
</style>
