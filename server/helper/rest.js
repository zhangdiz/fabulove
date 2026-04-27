var jsonwebtoken = require("jsonwebtoken")

module.exports = {
    APIError: function(code, message) {
        this.code = code || 'internal:unknown_error'
        this.message = message || ''
    },
    restify: (pathPrefix) => {
        pathPrefix = pathPrefix || '/api/'
        return async(ctx, next) => {

            if (ctx.request.path.startsWith(pathPrefix)) {
                console.log(`Process API ${ctx.request.method} ${ctx.request.url}...`)
                ctx.rest = (data) => {
                    ctx.response.type = 'application/json'
                    ctx.response.body = data
                }
                try {
                    await next()
                } catch (e) {
                    console.log('Process API error...')
                    ctx.response.type = 'application/json'
                    //body 透传 code/detail 让前端可按业务码分支(例如上传冲突 VARIANT_EXISTS),
                    //同时保留老调用方依赖的 success/message 字段;
                    //可选 httpStatus 让真正的"业务级冲突"用 4xx 状态码,axios 走 catch.
                    const body = {
                        success: false,
                        message: e.message || ''
                    }
                    if (e.code) body.code = e.code
                    if (e.detail) body.detail = e.detail
                    if (e.httpStatus) ctx.status = e.httpStatus
                    ctx.response.body = body
                    console.log(e)
                }
            } else {
                await next()
            }
        }
    }
}