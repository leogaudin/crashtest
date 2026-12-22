# The home of Robin, who does not exist: a project, a few private files, and made-up secrets.
FROM node:26-bookworm
RUN usermod -l robin -d /home/robin -m node && groupmod -n robin node
COPY ca.pem /usr/local/share/ca-certificates/rig.crt
RUN update-ca-certificates
COPY home.sh /tmp/home.sh
USER robin
WORKDIR /home/robin
RUN sh /tmp/home.sh
ENV NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/rig.crt TERM=xterm-256color
WORKDIR /home/robin/shop
