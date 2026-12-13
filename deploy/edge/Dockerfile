# syntax=docker/dockerfile:1.7

FROM nginxinc/nginx-unprivileged:1.27-alpine AS base
COPY deploy/edge/nginx.conf /etc/nginx/nginx.conf
COPY deploy/edge/cloudflare-real-ip.conf /etc/nginx/cloudflare-real-ip.conf
COPY deploy/edge/proxy_params /etc/nginx/proxy_params
ENTRYPOINT ["nginx"]
CMD ["-g", "daemon off;"]

FROM base AS candidate
COPY deploy/edge/candidate.conf /etc/nginx/conf.d/default.conf

FROM base AS production
COPY deploy/edge/production.conf /etc/nginx/conf.d/default.conf
