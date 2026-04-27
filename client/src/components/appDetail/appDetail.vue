<template>
  <div>
    <!--头部-->
    <appDetailHeader
      :appInfo="this.appInfo"
      v-show="this.appInfo._id"
    >
    </appDetailHeader>

    <!--variant 维度提示条:展示 App 默认 variant;路由 query.variant 存在时高亮当前过滤维度-->
    <div class="variant-banner" v-if="appInfo._id">
      <span class="variant-banner-label">默认 variant:</span>
      <span class="variant-banner-value">{{ appInfo.defaultVariant || '—' }}</span>
      <span v-if="initialVariant" class="variant-banner-current">
        · 当前过滤: <strong>{{ initialVariant }}</strong>
      </span>
    </div>

    <appVersions
      v-show="!showAppSetting"
      v-if="appInfo._id"
      :appInfo="appInfo"
      :subTitleArr="subTitleArr"
      :initialVariant="initialVariant"
      @updateAppInfoSuccess="updateAppInfoSuccess"
    >
    </appVersions>

    <appSetting
      v-if="showAppSetting"
      :appInfo="appInfo">
    </appSetting>
  </div>
</template>

<script type="text/ecmascript-6">
  import * as AppResourceApi from '../../api/moudle/appResourceApi'
  import { getUserTeam } from '../../mgr/userMgr'
  import AppDetailHeader from './appDetailHeader.vue'
  import AppVersions from './appVersions.vue'
  import AppSetting from './appSetting.vue'

  export default {
    data() {
      return {
        subTitleArr: ['', '', ''],
        userteam: {},
        appInfo: {},
        showAppSetting: false
      }
    },
    computed: {
      // 路由 query 上的 variant 作为详情页"当前过滤维度",
      // 由 appVersions 接收作为 selectedVariant 的初始值
      initialVariant() {
        const v = this.$route && this.$route.query && this.$route.query.variant
        return v ? String(v) : ''
      }
    },
    components: {
      AppDetailHeader, AppVersions, AppSetting
    },
    destroyed() {
      this.bus.off('appSummary')
      this.bus.off('appSetting')
    },
    created() {
      this.$nextTick(() => {
        this.userteam = getUserTeam()
        this.getAppDetailData()
      })
      this.bus.on('appSummary', () => {
        this.showAppSetting = false
      })
      this.bus.on('appSetting', () => {
        this.showAppSetting = true
      })
    },
    methods: {
      getAppDetailData() {
        AppResourceApi.getAppDetail(this.userteam._id, this.$route.params.appId).then((res) => {
          this.appInfo = res.data;
          this.subTitleArr = [];
          this.subTitleArr.push(this.appInfo.bundleId);
          this.subTitleArr.push(this.axios.defaults.baseURL + this.appInfo.shortUrl);
          this.subTitleArr.push(this.appInfo._id);
          this.bus.emit('appdetail', res.data.appName);
        }, reject => {
          this.$message.error(reject);
        })
      },
      updateAppInfoSuccess() {
        this.getAppDetailData()
      }
    }
  }
</script>

<style lang="scss">
  @use "../../common/scss/base" as *;

  .variant-banner {
    background: #f4f6fa;
    border-left: 3px solid $mainColor;
    padding: 8px 16px;
    margin: 8px 0;
    font-size: 13px;
    color: #555;
  }
  .variant-banner-label {
    color: #909399;
    margin-right: 6px;
  }
  .variant-banner-value {
    color: $mainColor;
    font-weight: 500;
  }
  .variant-banner-current {
    color: #555;
    margin-left: 12px;
  }
  .variant-banner-current strong {
    color: #e6a23c;
  }
</style>
