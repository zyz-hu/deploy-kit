FROM nginx:stable-alpine
RUN sed -i 's/80;/8080;/g' /etc/nginx/conf.d/default.conf && echo ok > /usr/share/nginx/html/health
EXPOSE 8080
