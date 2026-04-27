import { useRouter } from "vue-router";
import TokenMgr from '../mgr/TokenMgr'
import { ElMessage } from 'element-plus'
import { removeUserInfo } from '@/mgr/userMgr'
import axios from 'axios'

export function getHttp(url, params) {
  return new Promise((resolve, reject) => {
    axios.get(url, { params: params })
      .then(response => {
        if ( response.data.success === false ) {
          ElMessage.error(response.data.message)
          reject(response.data.message)
        }
        setTimeout(() => {
          resolve(response.data)
        }, 300)
      })
      .catch(error => {
        reject(error.message)
      })
  })
}

export function deleteHttp(url) {
  return new Promise((resolve, reject) => {
    axios.delete(url)
      .then(response => {
        setTimeout(() => {
          if ( response.data.success === false ) {
            ElMessage.error(response.data.message)
            reject(response.data.message)
          }
          resolve(response.data)
        }, 300)
      })
      .catch(error => {
        reject(error.message)
      })
  })
}

export function postHttp(url, body, params) {
  return new Promise((resolve, reject) => {
    axios({
      method: 'post',
      url: url,
      params: params,
      data: body
    }).then(response => {
      setTimeout(() => {
        if ( response.data.success === false ) {
          ElMessage.error(response.data.message)
          reject(response.data.message)
        }
        resolve(response.data)
      }, 300)
    }).catch(error => {
      reject(error.message)
    })
  })
}

export function configAxios() {
  let baseUrl = window.location.origin;
  // let baseUrl = import.meta.env.VITE_BASE_URL || window.location.origin;

  if ( !baseUrl.endsWith('/') ) {
    baseUrl += '/'
  }

  axios.defaults.baseURL = baseUrl
  axios.defaults.headers.common['Content-Type'] = 'application/json'
  axios.defaults.timeout = 60000

  axios.interceptors.request.use(
    config => {
      let token = TokenMgr.get(axios.defaults.baseURL)
      if ( token ) {
        config.headers.Authorization = 'Bearer' + ' ' + token
      }
      return config
    }, err => {
      return Promise.reject(err)
    })

  //response 拦截器:
  // - onFulfilled 必须是 function (传 {} 在某些 axios 版本/链路里会被当作非法,这里显式 identity)
  // - onRejected 只对"全局通用错误"做兜底改造 (401 跳登录 / 5xx / 网络层),
  //   业务级 4xx (尤其 409) 必须把后端 body 里的 code/message/detail 原样透出去,
  //   不能再无脑覆盖成"未知错误", 否则上层根本无法区分 DUPLICATE_CONTENT / VARIANT_EXISTS 等业务码
  axios.interceptors.response.use(
    response => response,
    error => {
      if ( !error.response ) {
        error.message = '请检查网络设置'
        return Promise.reject(error)
      }
      const status = error.response.status
      const serverBody = error.response.data || {}
      // 优先用 server 返回的 message, 没有再用 axios/HTTP 状态描述
      const serverMsg = serverBody.message || error.message
      switch (status) {
        case 101:
          break
        case 401:
          error.message = '登录已过期,请重新登录!'
          TokenMgr.clearTokens()
          removeUserInfo()
          setTimeout(() => {
            const router = useRouter()
            router.push('/login')
          }, 500)
          break
        case 403:
          error.message = '禁止访问!'
          break
        case 408:
          error.message = '请求超时!'
          break
        case 500:
          error.message = serverMsg || '服务内部异常!'
          break
        case 503:
          error.message = '服务器升级中!'
          break
        case 504:
          error.message = '网关超时!'
          break
        default:
          // 4xx 业务错误 (400/404/409/...): 透传后端 message, 让上层按 code 分支
          if ( status >= 400 && status < 500 ) {
            error.message = serverMsg
          } else {
            error.message = serverMsg || '未知错误'
          }
          break
      }
      return Promise.reject(error)
    }
  )
}
