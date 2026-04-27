# syntax=docker/dockerfile:1.4
FROM node:20

RUN apt-get update && apt-get install -y build-essential libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev librsvg2-dev openssh-client git

# 准备 ssh-rsa 兼容的客户端配置（vipkid gitlab 仅支持 ssh-rsa）+ 把 host key 加到 known_hosts
RUN mkdir -p /root/.ssh && chmod 700 /root/.ssh \
 && printf "Host code.vipkid.com.cn\n  Port 3590\n  HostkeyAlgorithms +ssh-rsa\n  PubkeyAcceptedKeyTypes +ssh-rsa\n  StrictHostKeyChecking no\n" > /root/.ssh/config \
 && ssh-keyscan -p 3590 -t rsa code.vipkid.com.cn >> /root/.ssh/known_hosts 2>/dev/null || true

# 安装依赖库
RUN npm install -g babel-cli
# RUN npm install -g npm --registry=https://registry.npmmirror.com
# 设置目录
RUN mkdir -p /opt/data /opt/server /opt/web /opt/logs /opt/docker

# copy docker entrypoint file
WORKDIR /opt/docker
ADD docker/docker-entrypoint.sh /opt/docker

# 增加前端页面显示
WORKDIR /opt/client
ADD client /opt/client
RUN npm install
RUN npm run build
RUN #npm run build:development

# 增加server
WORKDIR /opt/server
ADD server /opt/server
# hobbit-oss-sdk 通过 git+ssh 拉取，需要 BuildKit 的 ssh agent 转发
RUN --mount=type=ssh npm install

# 用宿主架构（amd64/arm64）从源码重编 pngdefry，覆盖仓库里的 x86_64 预编译产物，
# 避免在 ARM64 主机（M 系列 Mac）上跑容器时 qemu binfmt 找不到 x86_64 解释器
RUN cd /opt/server/library/pngdefry && gcc pngdefry.c -o pngfy-linux

EXPOSE 9898

ENTRYPOINT ["/opt/docker/docker-entrypoint.sh"]
