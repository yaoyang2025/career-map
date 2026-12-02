# 专业就业地图 · PAYATHON 2026 Vibe Pay 主赛道
# 构建：docker build -t career-map:2.6 .
# 运行（凭据只经 --env-file 注入，绝不 COPY 进镜像）：
#   docker run -d --name career-map -p 127.0.0.1:8080:8080 \
#     --env-file /opt/career-map/.env \
#     -v /opt/career-map/runtime:/app/runtime \
#     -v /opt/career-map/reports:/app/reports \
#     --restart unless-stopped career-map:2.6
FROM node:20-alpine

LABEL org.opencontainers.image.title="career-map-payathon-2026" \
      org.opencontainers.image.description="专业就业地图 · AI 网页应用收款（支付宝）" \
      org.opencontainers.image.version="2.6"

WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080

# 依赖层单独缓存：只有 package*.json 变化才重装
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY data ./data
COPY server ./server
COPY web ./web
COPY scripts ./scripts

# 运行时数据落在挂载卷里；容器内用非 root 用户
RUN mkdir -p runtime reports && chown -R node:node /app
USER node

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# 启动即执行自检，配置不全时只打印缺项、收款通道保持关闭（不会假装可付款）
CMD ["sh", "-c", "node scripts/preflight.js || true; exec node server/server.js"]
