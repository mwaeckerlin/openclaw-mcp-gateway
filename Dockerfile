FROM mwaeckerlin/nodejs-build AS modules
ADD --chown=${BUILD_USER} package.json package.json
ADD --chown=${BUILD_USER} package-lock.json package-lock.json
RUN --mount=type=cache,target=/home/coder/.npm,uid=101,gid=1001 NODE_ENV=production npm install

FROM modules AS build
RUN --mount=type=cache,target=/home/coder/.npm,uid=101,gid=1001 NODE_ENV=development npm install
ADD --chown=${BUILD_USER} . .
RUN NODE_ENV=production npm run build:ts

FROM mwaeckerlin/nodejs AS production
EXPOSE 4000
COPY --from=build /app/package.json /app/package.json
COPY --from=build /app/dist /app/dist
COPY --from=modules /app/node_modules node_modules
COPY --from=build /app/SKILL.md /app/skills/openclaw-mcp-gateway/SKILL.md
# exec form: the image has no shell to run the shell form; the output names
# whether the OpenClaw gateway behind the bridge is reachable, and the address
# comes from the same function as the one the server listens on
HEALTHCHECK --interval=30s --timeout=20s --start-period=20s --retries=60 \
  CMD ["/usr/bin/node", "/app/dist/healthcheck.js"]
CMD ["dist/server.js"]
