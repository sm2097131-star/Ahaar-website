# Runs the Ahaar server. Needs no build step: the server has no dependencies.
#   docker build -t ahaar .
#   docker run -p 8080:8080 -v ahaar-data:/data -e AHAAR_ADMIN_EMAIL=you@example.com -e AHAAR_ADMIN_PASSWORD='choose-a-long-one' ahaar
# Put it behind HTTPS (Caddy, nginx or your host's proxy) and add AHAAR_SECURE_COOKIES=1 AHAAR_TRUST_PROXY=1.
FROM node:24-slim
WORKDIR /app
COPY . .
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 AHAAR_MODE=live AHAAR_DATA_DIR=/data
RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.js"]
